import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Time-based one-time passwords (RFC 6238 on top of HOTP, RFC 4226), with `node:crypto` only.
 * No dependencies and no I/O, so every function here is a plain unit-testable function.
 */

export type TotpAlgorithm = 'sha1' | 'sha256' | 'sha512';

export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;
/** Bytes of randomness in a new secret (160 bits, the size RFC 4226 recommends). */
export const TOTP_SECRET_BYTES = 20;

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** RFC 4648 base32 without padding, the format authenticator apps expect for the key. */
export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

/** Decode base32; case, spaces, hyphens and `=` padding are ignored. Throws on any other character. */
export function base32Decode(text: string): Buffer {
  const clean = text.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase();
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new RangeError('Not a base32 string');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
      value &= (1 << bits) - 1;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret(): Buffer {
  return randomBytes(TOTP_SECRET_BYTES);
}

export interface TotpOptions {
  digits?: number;
  period?: number;
  algorithm?: TotpAlgorithm;
}

/** HOTP (RFC 4226): the code for one counter value. */
export function hotp(
  secret: Uint8Array,
  counter: number | bigint,
  digits: number = TOTP_DIGITS,
  algorithm: TotpAlgorithm = 'sha1',
): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac(algorithm, secret).update(message).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary =
    ((mac[offset]! & 0x7f) << 24) |
    (mac[offset + 1]! << 16) |
    (mac[offset + 2]! << 8) |
    mac[offset + 3]!;
  return String(binary % 10 ** digits).padStart(digits, '0');
}

/** The time step (counter) that `timeMs` falls in. */
export function totpStep(timeMs: number, period: number = TOTP_PERIOD_SECONDS): number {
  return Math.floor(timeMs / 1000 / period);
}

/** The code an authenticator app shows at `timeMs`. */
export function totpCode(secret: Uint8Array, timeMs: number, options: TotpOptions = {}): string {
  return hotp(
    secret,
    totpStep(timeMs, options.period),
    options.digits ?? TOTP_DIGITS,
    options.algorithm,
  );
}

export interface VerifyTotpOptions extends TotpOptions {
  /** Time to check against, in milliseconds. */
  now: number;
  /** Steps accepted before and after the current one, for clock drift (default 1, about 30 s each way). */
  window?: number;
  /** Refuse steps at or before this one (the last accepted step), so a code works once. */
  minStep?: number | null;
}

/**
 * Check a code. Returns the time step it matched, or `null`. Every step in the window is
 * computed and compared in constant time, so timing does not show which one (if any) matched.
 */
export function verifyTotp(
  secret: Uint8Array,
  code: string,
  options: VerifyTotpOptions,
): number | null {
  const digits = options.digits ?? TOTP_DIGITS;
  const given = code.replace(/\s/g, '');
  const wellFormed = given.length === digits && /^\d+$/.test(given);
  // Compare a fixed-length buffer even for malformed input, so the work does not depend on it.
  const guess = Buffer.from(wellFormed ? given : '0'.repeat(digits));
  const window = options.window ?? 1;
  const current = totpStep(options.now, options.period);
  let matched: number | null = null;
  for (let step = current - window; step <= current + window; step++) {
    if (step < 0) continue;
    const expected = Buffer.from(hotp(secret, step, digits, options.algorithm));
    const equal = timingSafeEqual(guess, expected);
    const fresh =
      options.minStep === undefined || options.minStep === null || step > options.minStep;
    if (equal && fresh && wellFormed) matched = step;
  }
  return matched;
}

/** The `otpauth://` URI authenticator apps read (usually as a QR code). */
export function buildOtpauthUri(input: {
  issuer: string;
  account: string;
  secret: Uint8Array;
}): string {
  const label = `${encodeURIComponent(input.issuer)}:${encodeURIComponent(input.account)}`;
  const params = new URLSearchParams({
    secret: base32Encode(input.secret),
    issuer: input.issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  // URLSearchParams writes spaces as "+", which some apps show literally.
  return `otpauth://totp/${label}?${params.toString().replace(/\+/g, '%20')}`;
}
