import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PREVIEW_TTL_SECONDS,
  signPreviewToken,
  verifyPreviewToken,
  type PreviewSubject,
} from './preview-token.js';

const SECRET = 'a-test-secret-of-sufficient-length';
const subject: PreviewSubject = { type: 'post', id: 7, revision: 1_700_000_000_000 };
const NOW = 1_800_000_000_000;

describe('preview tokens', () => {
  it('accepts a valid token', () => {
    const { token } = signPreviewToken(SECRET, subject, { now: NOW });
    expect(verifyPreviewToken(SECRET, subject, token, NOW + 1000)).toBe(true);
  });

  it('expires after 24 hours by default', () => {
    const { token, expiresAt } = signPreviewToken(SECRET, subject, { now: NOW });
    expect(expiresAt).toBe(Math.floor(NOW / 1000) + DEFAULT_PREVIEW_TTL_SECONDS);
    expect(verifyPreviewToken(SECRET, subject, token, NOW + 24 * 3600 * 1000 - 2000)).toBe(true);
    expect(verifyPreviewToken(SECRET, subject, token, NOW + 24 * 3600 * 1000 + 1000)).toBe(false);
  });

  it('rejects a token for another item, type or revision', () => {
    const { token } = signPreviewToken(SECRET, subject, { now: NOW });
    expect(verifyPreviewToken(SECRET, { ...subject, id: 8 }, token, NOW)).toBe(false);
    expect(verifyPreviewToken(SECRET, { ...subject, type: 'page' }, token, NOW)).toBe(false);
    expect(
      verifyPreviewToken(SECRET, { ...subject, revision: subject.revision + 1 }, token, NOW),
    ).toBe(false);
  });

  it('rejects a spelling of the signature that differs only in the unused trailing bits', () => {
    const { token } = signPreviewToken(SECRET, subject, { now: NOW });
    const [exp, sig] = token.split('.') as [string, string];
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const last = alphabet.indexOf(sig.at(-1)!);
    // Neighbouring characters (index ^ 1) share their top 4 bits, so both decode to the same bytes.
    const alias = `${exp}.${sig.slice(0, -1)}${alphabet[last ^ 1]}`;
    expect(
      Buffer.from(alias.split('.')[1]!, 'base64url').equals(Buffer.from(sig, 'base64url')),
    ).toBe(true);
    expect(verifyPreviewToken(SECRET, subject, token, NOW + 1000)).toBe(true);
    expect(verifyPreviewToken(SECRET, subject, alias, NOW + 1000)).toBe(false);
  });

  it('rejects a tampered signature, a changed expiry and another secret', () => {
    const { token } = signPreviewToken(SECRET, subject, { now: NOW });
    const [exp, sig] = token.split('.') as [string, string];
    const flipped = sig.slice(0, -1) + (sig.endsWith('A') ? 'B' : 'A');
    expect(verifyPreviewToken(SECRET, subject, `${exp}.${flipped}`, NOW)).toBe(false);
    expect(verifyPreviewToken(SECRET, subject, `${Number(exp) + 99999}.${sig}`, NOW)).toBe(false);
    expect(verifyPreviewToken('another-secret-of-sufficient-length', subject, token, NOW)).toBe(
      false,
    );
  });

  it('rejects malformed input', () => {
    const malformed = [
      '',
      'x',
      '1.2',
      `${'9'.repeat(13)}.${'A'.repeat(43)}`,
      `1.${'A'.repeat(500)}`,
    ];
    for (const bad of malformed) {
      expect(verifyPreviewToken(SECRET, subject, bad, NOW)).toBe(false);
    }
  });

  it('clamps the lifetime and refuses a short secret', () => {
    const long = signPreviewToken(SECRET, subject, { now: NOW, ttlSeconds: 10 ** 9 });
    expect(long.expiresAt - Math.floor(NOW / 1000)).toBe(7 * 24 * 3600);
    expect(() => signPreviewToken('short', subject)).toThrow();
    expect(verifyPreviewToken('short', subject, 'a.b', NOW)).toBe(false);
  });
});
