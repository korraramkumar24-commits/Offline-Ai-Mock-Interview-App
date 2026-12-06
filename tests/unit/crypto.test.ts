import { describe, expect, it } from 'vitest';
import {
  deriveKEK,
  decryptField,
  encryptField,
  generateDEK,
  sha256Hex,
  unwrapDEK,
  wrapDEK,
} from '../../src/backend/core/crypto';

describe('Web Crypto helpers', () => {
  it('derives and wraps a DEK, then unwraps it as non-extractable', async () => {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const kek = await deriveKEK('test-passphrase', salt, 1_000);
    const original = await generateDEK();
    const wrapped = await wrapDEK(original, kek);
    const unwrapped = await unwrapDEK(wrapped, kek);

    expect(wrapped.iv).not.toBe('');
    expect(wrapped.ct).not.toBe('');
    expect(unwrapped.extractable).toBe(false);
  });

  it('encrypts and decrypts individual fields and hashes with SHA-256', async () => {
    const dek = await generateDEK();
    const encrypted = await encryptField(dek, 'private field');
    expect(encrypted.ct).not.toContain('private field');
    await expect(decryptField<string>(dek, encrypted)).resolves.toBe('private field');
    await expect(sha256Hex('abc')).resolves.toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
