import { AppError } from '../../contracts';
import { requireActiveSession } from './crypto';
import { clearAllTables, db, inDatabaseTransaction, TALKREADY_TABLE_NAMES, type PackRow, type TalkReadyTableName } from './db';

export type BackupTables = Record<TalkReadyTableName, Record<string, unknown>[]>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPackRow(row: Record<string, unknown>): row is PackRow {
  return typeof row.id === 'string'
    && typeof row.kind === 'string'
    && typeof row.version === 'string'
    && typeof row.size === 'number'
    && typeof row.installedAt === 'number';
}

function getIds(rows: Record<string, unknown>[], key: string): Set<string> {
  return new Set(
    rows.filter((row) => typeof row[key] === 'string').map((row) => row[key] as string),
  );
}

function isOwnedRow(
  table: TalkReadyTableName,
  row: Record<string, unknown>,
  userId: string,
): boolean {
  if (table === 'users') return row.id === userId;
  if (table === 'packs') return true;
  return row.userId === userId;
}

function belongsToUser(
  table: TalkReadyTableName,
  row: Record<string, unknown>,
  userId: string,
  owned: Map<TalkReadyTableName, Set<string>>,
): boolean {
  if (isOwnedRow(table, row, userId)) return true;
  if (table === 'chunks') return owned.get('noteSets')?.has(String(row.noteSetId)) ?? false;
  if (table === 'questions') return owned.get('chunks')?.has(String(row.chunkId)) ?? false;
  if (table === 'answers') return owned.get('sessions')?.has(String(row.sessionId)) ?? false;
  if (table === 'chatMessages') return owned.get('chatThreads')?.has(String(row.threadId)) ?? false;
  return false;
}

export class BackupRepo {
  async exportTables(): Promise<BackupTables> {
    const { userId } = requireActiveSession();
    const rows = await this.readAllTables();
    const owned = this.makeOwnershipMap(rows, userId);
    const result = {} as BackupTables;
    for (const table of TALKREADY_TABLE_NAMES) {
      result[table] = rows[table].filter((row) => belongsToUser(table, row, userId, owned));
    }
    result.users = result.users.map((user) => {
      const profile = { ...user };
      delete profile.salt;
      delete profile.iterations;
      delete profile.passwordWrappedDek;
      delete profile.recoveryWrappedDek;
      return profile;
    });
    return result;
  }

  async importTables(input: Record<string, unknown>): Promise<void> {
    const { userId } = requireActiveSession();
    const imported = {} as BackupTables;
    for (const table of TALKREADY_TABLE_NAMES) {
      const rows = input[table];
      if (!Array.isArray(rows) || !rows.every(isRecord)) {
        throw new AppError('VALIDATION', `Invalid backup table: ${table}`);
      }
      imported[table] = rows;
    }
    if (!imported.users.some((user) => user.id === userId)) {
      throw new AppError('VALIDATION', 'Backup does not contain the unlocked profile');
    }
    if (imported.packs.some((pack) => !isPackRow(pack))) {
      throw new AppError('VALIDATION', 'Backup contains invalid pack metadata');
    }
    for (const table of TALKREADY_TABLE_NAMES) {
      if (
        table !== 'packs'
        && imported[table].some((row) => typeof row.userId === 'string' && row.userId !== userId)
      ) {
        throw new AppError('VALIDATION', 'Backup contains data for another profile');
      }
    }

    await this.replaceCurrentUserData(userId, imported);
  }

  async eraseAll(): Promise<void> {
    requireActiveSession();
    await clearAllTables();
  }

  private async readAllTables(): Promise<BackupTables> {
    const pairs = await Promise.all(
      TALKREADY_TABLE_NAMES.map(async (table) => [
        table,
        (await db.table(table).toArray()).filter(isRecord),
      ] as const),
    );
    return Object.fromEntries(pairs) as BackupTables;
  }

  private async replaceCurrentUserData(userId: string, imported: BackupTables): Promise<void> {
    const currentRows = await this.readAllTables();
    const currentOwned = this.makeOwnershipMap(currentRows, userId);
    const importedOwned = this.makeOwnershipMap(imported, userId);
    const currentUser = currentRows.users.find((row) => row.id === userId);
    if (!currentUser) throw new AppError('NOT_FOUND', 'Profile not found');

    await inDatabaseTransaction(async () => {
      for (const tableName of TALKREADY_TABLE_NAMES) {
        if (tableName === 'packs') continue;
        const table = db.table(tableName);
        const keys = currentRows[tableName]
          .filter((row) => belongsToUser(tableName, row, userId, currentOwned))
          .map((row) => tableName === 'progress'
            ? [String(row.userId), String(row.topic)] as [string, string]
            : String(row.id));
        await table.bulkDelete(keys);
        let newRows = imported[tableName]
          .filter((row) => belongsToUser(tableName, row, userId, importedOwned));
        if (tableName === 'users') {
          newRows = newRows.map((row) => ({
            ...row,
            salt: currentUser.salt,
            iterations: currentUser.iterations,
            passwordWrappedDek: currentUser.passwordWrappedDek,
            recoveryWrappedDek: currentUser.recoveryWrappedDek,
          }));
        }
        if (newRows.length) await table.bulkPut(newRows);
      }
      if (imported.packs.length) await db.packs.bulkPut(imported.packs.filter(isPackRow));
    });
  }

  private makeOwnershipMap(
    rows: BackupTables,
    userId: string,
  ): Map<TalkReadyTableName, Set<string>> {
    const owned = new Map<TalkReadyTableName, Set<string>>();
    for (const table of TALKREADY_TABLE_NAMES) {
      owned.set(
        table,
        getIds(rows[table].filter((row) => isOwnedRow(table, row, userId)), 'id'),
      );
    }
    return owned;
  }
}
