import { describe, expect, it } from 'vitest';
import { deriveKey, openSecret, sealSecret } from './secret-box.js';

const SERVER_SECRET = 'a server secret that is long enough to use';

describe('deriveKey', () => {
  it('is stable, 32 bytes, and different per purpose and per secret', () => {
    const key = deriveKey(SERVER_SECRET, 'two-factor');
    expect(key).toHaveLength(32);
    expect(deriveKey(SERVER_SECRET, 'two-factor').equals(key)).toBe(true);
    expect(deriveKey(SERVER_SECRET, 'other').equals(key)).toBe(false);
    expect(deriveKey(`${SERVER_SECRET}!`, 'two-factor').equals(key)).toBe(false);
  });

  it('refuses a short secret', () => {
    expect(() => deriveKey('short', 'x')).toThrow(RangeError);
  });
});

describe('sealSecret / openSecret', () => {
  const key = deriveKey(SERVER_SECRET, 'test');
  const plain = Buffer.from('12345678901234567890');

  it('round-trips and never stores the plain text', () => {
    const box = sealSecret(plain, key, 'user:1');
    expect(box.startsWith('v1.')).toBe(true);
    expect(box).not.toContain(plain.toString('base64url'));
    expect(openSecret(box, key, 'user:1')?.equals(plain)).toBe(true);
  });

  it('uses a fresh nonce each time', () => {
    expect(sealSecret(plain, key, 'user:1')).not.toBe(sealSecret(plain, key, 'user:1'));
  });

  it('fails for another key, another row, or a damaged value', () => {
    const box = sealSecret(plain, key, 'user:1');
    expect(openSecret(box, deriveKey(SERVER_SECRET, 'other'), 'user:1')).toBeNull();
    expect(openSecret(box, key, 'user:2')).toBeNull();
    const parts = box.split('.');
    parts[3] = Buffer.from('tampered tampered 1234').toString('base64url');
    expect(openSecret(parts.join('.'), key, 'user:1')).toBeNull();
    expect(openSecret('v1.a.b', key, 'user:1')).toBeNull();
    expect(openSecret('garbage', key, 'user:1')).toBeNull();
    expect(openSecret('v2.a.b.c', key, 'user:1')).toBeNull();
  });
});
