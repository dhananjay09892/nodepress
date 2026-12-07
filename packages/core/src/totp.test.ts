import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  buildOtpauthUri,
  generateTotpSecret,
  hotp,
  totpCode,
  totpStep,
  verifyTotp,
} from './totp.js';

const ascii = (text: string) => Buffer.from(text, 'ascii');
const SHA1_KEY = ascii('12345678901234567890');
const SHA256_KEY = ascii('12345678901234567890123456789012');
const SHA512_KEY = ascii('1234567890123456789012345678901234567890123456789012345678901234');

describe('HOTP (RFC 4226 Appendix D)', () => {
  it('matches the test values for counters 0 to 9', () => {
    const expected = [
      '755224',
      '287082',
      '359152',
      '969429',
      '338314',
      '254676',
      '287922',
      '162583',
      '399871',
      '520489',
    ];
    expected.forEach((code, counter) => expect(hotp(SHA1_KEY, counter)).toBe(code));
  });
});

describe('TOTP (RFC 6238 Appendix B)', () => {
  // [time in seconds, SHA-1, SHA-256, SHA-512], 8 digits, 30 second steps.
  const vectors: [number, string, string, string][] = [
    [59, '94287082', '46119246', '90693936'],
    [1111111109, '07081804', '68084774', '25091201'],
    [1111111111, '14050471', '67062674', '99943326'],
    [1234567890, '89005924', '91819424', '93441116'],
    [2000000000, '69279037', '90698825', '38618901'],
    [20000000000, '65353130', '77737706', '47863826'],
  ];

  it.each(vectors)('time %i gives the published codes', (seconds, sha1, sha256, sha512) => {
    const ms = seconds * 1000;
    expect(totpCode(SHA1_KEY, ms, { digits: 8, algorithm: 'sha1' })).toBe(sha1);
    expect(totpCode(SHA256_KEY, ms, { digits: 8, algorithm: 'sha256' })).toBe(sha256);
    expect(totpCode(SHA512_KEY, ms, { digits: 8, algorithm: 'sha512' })).toBe(sha512);
  });

  it('uses 6 digits and 30 seconds by default', () => {
    expect(totpCode(SHA1_KEY, 59_000)).toBe('287082');
    expect(totpStep(59_000)).toBe(1);
    expect(totpStep(60_000)).toBe(2);
  });
});

describe('base32', () => {
  it('matches the RFC 4648 vectors', () => {
    const cases: [string, string][] = [
      ['', ''],
      ['f', 'MY'],
      ['fo', 'MZXQ'],
      ['foo', 'MZXW6'],
      ['foob', 'MZXW6YQ'],
      ['fooba', 'MZXW6YTB'],
      ['foobar', 'MZXW6YTBOI'],
    ];
    for (const [plain, encoded] of cases) {
      expect(base32Encode(ascii(plain))).toBe(encoded);
      expect(base32Decode(encoded).toString('ascii')).toBe(plain);
    }
  });

  it('decodes lower case, spaces, hyphens and padding, and rejects other characters', () => {
    expect(base32Decode('mzxw 6ytb-oi======').toString('ascii')).toBe('foobar');
    expect(() => base32Decode('MZXW1')).toThrow(RangeError);
  });

  it('round-trips random secrets', () => {
    for (let i = 0; i < 20; i++) {
      const secret = generateTotpSecret();
      expect(secret).toHaveLength(20);
      expect(base32Decode(base32Encode(secret)).equals(secret)).toBe(true);
    }
  });
});

describe('verifyTotp', () => {
  const now = 1_700_000_010_000;
  const step = totpStep(now);
  const at = (offset: number) => totpCode(SHA1_KEY, (step + offset) * 30_000);

  it('accepts the current code and returns its step', () => {
    expect(verifyTotp(SHA1_KEY, at(0), { now })).toBe(step);
  });

  it('accepts the previous and the next step for clock drift, but no more', () => {
    expect(verifyTotp(SHA1_KEY, at(-1), { now })).toBe(step - 1);
    expect(verifyTotp(SHA1_KEY, at(1), { now })).toBe(step + 1);
    expect(verifyTotp(SHA1_KEY, at(-2), { now })).toBeNull();
    expect(verifyTotp(SHA1_KEY, at(2), { now })).toBeNull();
    expect(verifyTotp(SHA1_KEY, at(2), { now, window: 2 })).toBe(step + 2);
  });

  it('refuses steps at or before minStep, so a code works once', () => {
    expect(verifyTotp(SHA1_KEY, at(0), { now, minStep: step })).toBeNull();
    expect(verifyTotp(SHA1_KEY, at(-1), { now, minStep: step })).toBeNull();
    expect(verifyTotp(SHA1_KEY, at(1), { now, minStep: step })).toBe(step + 1);
    expect(verifyTotp(SHA1_KEY, at(0), { now, minStep: null })).toBe(step);
  });

  it('ignores spaces and rejects malformed or wrong codes', () => {
    const code = at(0);
    expect(verifyTotp(SHA1_KEY, `${code.slice(0, 3)} ${code.slice(3)}`, { now })).toBe(step);
    for (const bad of ['', '12345', '1234567', 'abcdef', '12 34', `${code}0`]) {
      expect(verifyTotp(SHA1_KEY, bad, { now })).toBeNull();
    }
    const wrong = code === '000000' ? '000001' : '000000';
    expect(verifyTotp(SHA1_KEY, wrong, { now })).toBeNull();
  });

  it('does not accept a code made with another secret', () => {
    const other = generateTotpSecret();
    expect(verifyTotp(other, at(0), { now })).toBeNull();
  });
});

describe('buildOtpauthUri', () => {
  it('builds a URI authenticator apps accept', () => {
    const uri = buildOtpauthUri({
      issuer: 'My Site',
      account: 'ada@example.com',
      secret: SHA1_KEY,
    });
    expect(uri.startsWith('otpauth://totp/My%20Site:ada%40example.com?')).toBe(true);
    const params = new URL(uri).searchParams;
    expect(params.get('secret')).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(params.get('issuer')).toBe('My Site');
    expect(params.get('digits')).toBe('6');
    expect(params.get('period')).toBe('30');
    expect(uri).not.toContain('+');
  });
});
