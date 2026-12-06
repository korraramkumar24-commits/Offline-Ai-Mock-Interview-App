import { AppError } from '../../contracts';
import type { WrappedKey } from './db';

const PBKDF2_ITERATIONS = 600_000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

interface ActiveSession {
  userId: string;
  dek: CryptoKey | null;
}

export interface ActiveSessionIdentity {
  userId: string;
}

let activeSession: ActiveSession | null = null;

function cryptoApi(): Crypto {
  if (!globalThis.crypto?.subtle) {
    throw new AppError('INTERNAL', 'Web Crypto is unavailable');
  }
  return globalThis.crypto;
}

function randomBytes(length: number): Uint8Array {
  return cryptoApi().getRandomValues(new Uint8Array(length));
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}

export function activateSession(userId: string, dek: CryptoKey | null): void {
  activeSession = { userId, dek };
}

export function clearActiveSession(): void {
  activeSession = null;
}

export function requireActiveSession(): ActiveSessionIdentity {
  if (!activeSession) throw new AppError('NOT_UNLOCKED', 'Unlock your profile to continue');
  return { userId: activeSession.userId };
}

function requireActiveDek(): CryptoKey {
  if (!activeSession) throw new AppError('NOT_UNLOCKED', 'Unlock your profile to continue');
  if (!activeSession.dek) {
    throw new AppError('NOT_UNLOCKED', 'Encrypted data is unavailable for this profile');
  }
  return activeSession.dek;
}

export function deriveKEK(
  passphrase: string,
  salt: Uint8Array | string,
  iterations = PBKDF2_ITERATIONS,
): Promise<CryptoKey> {
  const saltBytes = typeof salt === 'string' ? fromBase64(salt) : salt;
  return cryptoApi().subtle
    .importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, ['deriveKey'])
    .then((material) =>
      cryptoApi().subtle.deriveKey(
        { name: 'PBKDF2', hash: 'SHA-256', salt: toArrayBuffer(saltBytes), iterations },
        material,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt'],
      ),
    );
}

export async function generateDEK(): Promise<CryptoKey> {
  return cryptoApi().subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );
}

async function encryptRawDEK(raw: Uint8Array, kek: CryptoKey): Promise<WrappedKey> {
  const iv = randomBytes(12);
  const ciphertext = await cryptoApi().subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    kek,
    toArrayBuffer(raw),
  );
  return { iv: toBase64(iv), ct: toBase64(new Uint8Array(ciphertext)) };
}

export async function wrapDEK(dek: CryptoKey, kek: CryptoKey): Promise<WrappedKey> {
  const raw = new Uint8Array(await cryptoApi().subtle.exportKey('raw', dek));
  try {
    return await encryptRawDEK(raw, kek);
  } finally {
    raw.fill(0);
  }
}

export async function unwrapDEK(wrapped: WrappedKey, kek: CryptoKey): Promise<CryptoKey> {
  const raw = new Uint8Array(
    await cryptoApi().subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(fromBase64(wrapped.iv)) },
      kek,
      toArrayBuffer(fromBase64(wrapped.ct)),
    ),
  );
  try {
    return await cryptoApi().subtle.importKey(
      'raw',
      raw,
      { name: 'AES-GCM' },
      false,
      ['encrypt', 'decrypt'],
    );
  } finally {
    raw.fill(0);
  }
}

export async function rewrapDEK(
  wrapped: WrappedKey,
  oldKek: CryptoKey,
  newKek: CryptoKey,
): Promise<WrappedKey> {
  const raw = new Uint8Array(
    await cryptoApi().subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(fromBase64(wrapped.iv)) },
      oldKek,
      toArrayBuffer(fromBase64(wrapped.ct)),
    ),
  );
  try {
    return await encryptRawDEK(raw, newKek);
  } finally {
    raw.fill(0);
  }
}

export async function encryptField(
  dek: CryptoKey,
  value: unknown,
): Promise<WrappedKey> {
  const iv = randomBytes(12);
  const plaintext = encoder.encode(JSON.stringify(value));
  try {
    const ciphertext = await cryptoApi().subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv) },
      dek,
      plaintext,
    );
    return { iv: toBase64(iv), ct: toBase64(new Uint8Array(ciphertext)) };
  } finally {
    plaintext.fill(0);
  }
}

export async function decryptField<T>(
  dek: CryptoKey,
  encrypted: WrappedKey,
): Promise<T> {
  try {
    const plaintext = new Uint8Array(await cryptoApi().subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(fromBase64(encrypted.iv)) },
      dek,
      toArrayBuffer(fromBase64(encrypted.ct)),
    ));
    try {
      return JSON.parse(decoder.decode(plaintext)) as T;
    } finally {
      plaintext.fill(0);
    }
  } catch {
    throw new AppError('INTERNAL', 'Encrypted data could not be read');
  }
}

export async function sha256Hex(value: string | BufferSource): Promise<string> {
  const input = typeof value === 'string' ? encoder.encode(value) : value;
  const hash = new Uint8Array(await cryptoApi().subtle.digest('SHA-256', input));
  return [...hash].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export type EncryptedRecord<
  T extends Record<string, unknown>,
  K extends keyof T & string,
> = Omit<T, K> & { [P in K]: WrappedKey };

export async function putEncrypted<
  T extends Record<string, unknown>,
  K extends keyof T & string,
>(
  record: T,
  fields: readonly K[],
  dek = requireActiveDek(),
): Promise<EncryptedRecord<T, K>> {
  const encrypted: Record<string, unknown> = { ...record };
  for (const field of fields) {
    if (encrypted[field] !== undefined) {
      encrypted[field] = await encryptField(dek, encrypted[field]);
    }
  }
  return encrypted as EncryptedRecord<T, K>;
}

export async function getDecrypted<
  T extends Record<string, unknown>,
  K extends keyof T & string,
>(
  record: EncryptedRecord<T, K>,
  fields: readonly K[],
  dek = requireActiveDek(),
): Promise<T> {
  const decrypted: Record<string, unknown> = { ...record };
  for (const field of fields) {
    const value = decrypted[field];
    if (value !== undefined) {
      decrypted[field] = await decryptField(dek, value as WrappedKey);
    }
  }
  return decrypted as T;
}

export function encodeBase64(value: Uint8Array): string {
  return toBase64(value);
}

export function decodeBase64(value: string): Uint8Array {
  return fromBase64(value);
}
