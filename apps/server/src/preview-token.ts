import { createHmac, timingSafeEqual } from 'node:crypto';

/** How long a preview link works unless the caller says otherwise: 24 hours. */
export const DEFAULT_PREVIEW_TTL_SECONDS = 24 * 60 * 60;
/** The shortest and longest lifetime a caller may ask for. */
export const MIN_PREVIEW_TTL_SECONDS = 60;
export const MAX_PREVIEW_TTL_SECONDS = 7 * 24 * 60 * 60;

/** What a token is bound to: the item and its last-saved moment (so saving a change ends old links). */
export interface PreviewSubject {
  type: string;
  id: number;
  /** The item's `updatedAt`, in milliseconds. */
  revision: number;
}

function mac(secret: string, subject: PreviewSubject, expiresAt: number): Buffer {
  return createHmac('sha256', secret)
    .update(`np-preview:v1:${subject.type}:${subject.id}:${subject.revision}:${expiresAt}`)
    .digest();
}

/** A token `<expiry in seconds>.<base64url HMAC>`; never stored, only recomputed. */
export function signPreviewToken(
  secret: string,
  subject: PreviewSubject,
  options: { now?: number; ttlSeconds?: number } = {},
): { token: string; expiresAt: number } {
  if (secret.length < 16) throw new Error('The preview secret must be at least 16 characters.');
  const now = options.now ?? Date.now();
  const ttl = Math.min(
    MAX_PREVIEW_TTL_SECONDS,
    Math.max(MIN_PREVIEW_TTL_SECONDS, options.ttlSeconds ?? DEFAULT_PREVIEW_TTL_SECONDS),
  );
  const expiresAt = Math.floor(now / 1000) + Math.floor(ttl);
  const signature = mac(secret, subject, expiresAt).toString('base64url');
  return { token: `${expiresAt}.${signature}`, expiresAt };
}

/** True only for an unexpired token that was signed for exactly this item and revision. */
export function verifyPreviewToken(
  secret: string,
  subject: PreviewSubject,
  token: string,
  now: number = Date.now(),
): boolean {
  if (secret.length < 16 || token.length > 200) return false;
  const match = /^(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match) return false;
  const expiresAt = Number(match[1]);
  const given = Buffer.from(match[2]!, 'base64url');
  const expected = mac(secret, subject, expiresAt);
  // The last of the 43 characters carries only 4 meaningful bits, so some spellings decode to the
  // same bytes. Accept the canonical spelling only: one token, one valid string.
  const canonical = given.toString('base64url') === match[2];
  // Check the signature before the clock so timing does not tell which part failed.
  const signatureOk =
    canonical && given.length === expected.length && timingSafeEqual(given, expected);
  return signatureOk && Math.floor(now / 1000) < expiresAt;
}
