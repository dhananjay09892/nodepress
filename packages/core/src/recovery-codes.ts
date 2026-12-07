import { createHmac, randomBytes } from 'node:crypto';

/** Recovery codes for two-factor authentication. Dependency-free apart from `node:crypto`. */

export const RECOVERY_CODE_COUNT = 10;
/** 32 symbols without 0, 1, I and O, which are easy to misread; 5 bits each, so no modulo bias. */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const HALF = 5;
const PATTERN = new RegExp(`^[${ALPHABET}]{${HALF * 2}}$`);

function randomCode(): string {
  const bytes = randomBytes(HALF * 2);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    if (i === HALF) out += '-';
    out += ALPHABET[bytes[i]! & 31];
  }
  return out;
}

/** New codes like `K7M2P-9XQ4T` (50 bits each), all different. */
export function generateRecoveryCodes(count: number = RECOVERY_CODE_COUNT): string[] {
  const codes = new Set<string>();
  while (codes.size < count) codes.add(randomCode());
  return [...codes];
}

/** The canonical `XXXXX-XXXXX` form of what a person typed (case, spaces and hyphens ignored), or `null`. */
export function normalizeRecoveryCode(input: string): string | null {
  const plain = input.replace(/[\s-]/g, '').toUpperCase();
  return PATTERN.test(plain) ? `${plain.slice(0, HALF)}-${plain.slice(HALF)}` : null;
}

/**
 * Keyed hash (HMAC-SHA-256) for storage. The key comes from the server secret, so a copy of
 * the database alone does not allow guessing codes offline.
 */
export function hashRecoveryCode(code: string, key: Uint8Array): string {
  return createHmac('sha256', key).update(code).digest('hex');
}
