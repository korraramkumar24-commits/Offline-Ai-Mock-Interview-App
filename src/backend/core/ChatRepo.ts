import { AppError, type ID } from '../../contracts';
import {
  getDecrypted,
  putEncrypted,
  requireActiveSession,
  type EncryptedRecord,
} from './crypto';
import { db, type TalkReadyDatabase, type OwnedRow } from './db';

interface ChatMessageRow extends OwnedRow {
  threadId: ID;
  role: 'user' | 'assistant';
  content: string;
  sources?: string[];
  createdAt: number;
}

export interface DecryptedChatMessage {
  id: ID;
  userId: ID;
  threadId: ID;
  role: 'user' | 'assistant';
  content: string;
  sources?: string[];
  createdAt: number;
}

export class ChatRepo {
  private readonly database: TalkReadyDatabase;

  constructor(database = db) {
    this.database = database;
  }

  async newThread(): Promise<ID> {
    const { userId } = requireActiveSession();
    const id = crypto.randomUUID();
    await this.database.chatThreads.add({
      id,
      userId,
      createdAt: Date.now(),
    });
    return id;
  }

  async addMessage(
    threadId: ID,
    role: ChatMessageRow['role'],
    content: string,
    sources: string[] = [],
  ): Promise<ID> {
    const { userId } = requireActiveSession();
    const thread = await this.database.chatThreads.get(threadId);
    if (!thread || thread.userId !== userId) {
      throw new AppError('NOT_FOUND', 'Chat thread was not found');
    }
    const owner = await this.database.users.get(userId);
    if (!owner) throw new AppError('NOT_FOUND', 'Profile not found');
    const id = crypto.randomUUID();
    const row: ChatMessageRow = {
      id,
      userId,
      threadId,
      role,
      content,
      sources,
      createdAt: Date.now(),
    };
    const stored = owner.isGuest
      ? row
      : await putEncrypted<ChatMessageRow, 'content'>(row, ['content']);
    await this.database.chatMessages.add(stored as unknown as OwnedRow);
    return id;
  }

  async history(threadId: ID): Promise<DecryptedChatMessage[]> {
    const { userId } = requireActiveSession();
    const thread = await this.database.chatThreads.get(threadId);
    if (!thread || thread.userId !== userId) {
      throw new AppError('NOT_FOUND', 'Chat thread was not found');
    }
    const owner = await this.database.users.get(userId);
    if (!owner) throw new AppError('NOT_FOUND', 'Profile not found');
    const rows = await this.database.chatMessages
      .where('threadId')
      .equals(threadId)
      .sortBy('createdAt');
    if (owner.isGuest) return rows as unknown as DecryptedChatMessage[];
    return Promise.all(rows.map((row) => getDecrypted<ChatMessageRow, 'content'>(
      row as unknown as EncryptedRecord<ChatMessageRow, 'content'>,
      ['content'],
    )));
  }

  async deleteThread(threadId: ID): Promise<void> {
    const { userId } = requireActiveSession();
    const thread = await this.database.chatThreads.get(threadId);
    if (!thread || thread.userId !== userId) {
      throw new AppError('NOT_FOUND', 'Chat thread was not found');
    }
    const messages = await this.database.chatMessages
      .where('threadId')
      .equals(threadId)
      .toArray();
    await this.database.transaction('rw', this.database.chatThreads, this.database.chatMessages, async () => {
      await this.database.chatMessages.bulkDelete(messages.map((message) => message.id));
      await this.database.chatThreads.delete(threadId);
    });
  }
}
