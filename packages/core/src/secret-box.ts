import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Encryption of small secrets at rest (AES-256-GCM) with keys derived from the server secret.
 * Dependency-free apart from `node:crypto`.
 */

export const MIN_SERVER_SECRET_LENGTH = 32;
const VERSION = 'v1';

/**
 * Derive a 32-byte key for one purpose from the server secret (HKDF-SHA-256). Different
 * `purpose` strings give unrelated keys, so one leaked key does not open another use.
 */
export function deriveKey(serverSecret: string, purpose: string): Buffer {
  if (serverSecret.length < MIN_SERVER_SECRET_LENGTH) {
    throw new RangeError(
      `The server secret must be at least ${MIN_SERVER_SECRET_LENGTH} characters`,
    );
  }
  return Buffer.from(hkdfSync('sha256', serverSecret, 'nodepress', purpose, 32));
}

/**
 * Encrypt `plain`. `aad` (for example `user:7`) is authenticated but not stored, so a value
 * copied to another row does not decrypt. Output: `v1.<iv>.<tag>.<ciphertext>` (base64url).
 */
export function sealSecret(plain: Uint8Array, key: Uint8Array, aad: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return [VERSION, iv, cipher.getAuthTag(), body]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
    .join('.');
}

/** Decrypt a value made by `sealSecret`; `null` for a wrong key, other `aad`, or any damage. */
export function openSecret(box: string, key: Uint8Array, aad: string): Buffer | null {
  const parts = box.split('.');
  if (parts.length !== 4 || parts[0] !== VERSION) return null;
  try {
    const iv = Buffer.from(parts[1]!, 'base64url');
    const tag = Buffer.from(parts[2]!, 'base64url');
    if (iv.length !== 12 || tag.length !== 16) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(parts[3]!, 'base64url')), decipher.final()]);
  } catch {
    return null;
  }
}
