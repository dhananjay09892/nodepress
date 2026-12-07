import { describe, expect, it } from 'vitest';
import {
  RECOVERY_CODE_COUNT,
  generateRecoveryCodes,
  hashRecoveryCode,
  normalizeRecoveryCode,
} from './recovery-codes.js';

describe('recovery codes', () => {
  it('generates 10 distinct codes in the XXXXX-XXXXX form', () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(RECOVERY_CODE_COUNT);
    expect(new Set(codes).size).toBe(RECOVERY_CODE_COUNT);
    for (const code of codes) expect(code).toMatch(/^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/);
  });

  it('normalizes what a person types', () => {
    const [code] = generateRecoveryCodes(1);
    const plain = code!.replace('-', '');
    expect(normalizeRecoveryCode(code!)).toBe(code);
    expect(normalizeRecoveryCode(plain.toLowerCase())).toBe(code);
    expect(normalizeRecoveryCode(` ${plain.slice(0, 5)} ${plain.slice(5)} `)).toBe(code);
    for (const bad of ['', 'ABCDE', 'ABCDE-FGHI0', 'ABCDE-FGHIJK', 'ABCDE-FGHI!']) {
      expect(normalizeRecoveryCode(bad)).toBeNull();
    }
  });

  it('hashes with a key: stable, hex, and not the code', () => {
    const key = Buffer.alloc(32, 1);
    const hash = hashRecoveryCode('ABCDE-FGHJK', key);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hashRecoveryCode('ABCDE-FGHJK', key)).toBe(hash);
    expect(hashRecoveryCode('ABCDE-FGHJL', key)).not.toBe(hash);
    expect(hashRecoveryCode('ABCDE-FGHJK', Buffer.alloc(32, 2))).not.toBe(hash);
    expect(hash).not.toContain('ABCDE');
  });
});
