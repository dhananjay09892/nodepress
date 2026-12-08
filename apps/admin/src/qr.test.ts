import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { encodeQr, MAX_QR_BYTES, qrPath } from './qr.js';

// The expected matrices come from an independent encoder (OpenCV 5.0 `QRCodeEncoder`, byte
// mode, level M). The mask is the one OpenCV chose, so the comparison is module for module.
const OTPAUTH =
  'otpauth://totp/NodePress:ada%40example.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=NodePress&algorithm=SHA1&digits=6&period=30';

const HELLO = [
  '1111111011100001101111111',
  '1000001001101110101000001',
  '1011101010001011101011101',
  '1011101001011010001011101',
  '1011101001011111001011101',
  '1000001011001001001000001',
  '1111111010101010101111111',
  '0000000000110011100000000',
  '1010001100001110100100101',
  '0011010001000110001101101',
  '1101101001011001001111101',
  '1001100010000101010101010',
  '0010001110101101001101001',
  '0100100110101001111101101',
  '1111111010101111011001101',
  '0001010111011011000111000',
  '1111101011100111111111010',
  '0000000010000111100011101',
  '1111111011010000101010001',
  '1000001001000101100010011',
  '1011101000111101111111000',
  '1011101001101001010010000',
  '1011101010001110100011111',
  '1000001000111010100011000',
  '1111111011000110110001001',
];

const rows = (matrix: boolean[][]) => matrix.map((r) => r.map((m) => (m ? '1' : '0')).join(''));
const digest = (matrix: boolean[][]) =>
  createHash('sha256').update(rows(matrix).join('\n')).digest('hex');

describe('encodeQr', () => {
  it('matches a known matrix', () => {
    expect(rows(encodeQr('hello nodepress', { mask: 1 }))).toEqual(HELLO);
  });

  // Larger versions cover alignment patterns, version information and block interleaving.
  it.each([
    [OTPAUTH, 4, 49, 'af12e54144761935c41392817eb469b47014fa8b493bd1c3e1cf66e7260550b1'],
    ['np.'.repeat(40), 2, 45, '62588cf79e69d36a6617d1c9cc10b3245c22e593d05570ad7273f483ded9e671'],
    ['np.'.repeat(140), 3, 81, 'b323067e2b9f0b075e76d0f41b9f9dd844238fc19fb091248c27637b6b22d30c'],
    ['np.'.repeat(330), 1, 117, '82beb826c1f100825517848acecba7ee8b3ef610ebf5196141ea90f9395d4749'],
    ['np.'.repeat(770), 0, 177, '1e1378132c39d88975ed702d4a01d407c0c0d9f52e1e3dfc0c3c6497c247df12'],
  ])('matches the reference for %#', (text, mask, size, sha) => {
    const matrix = encodeQr(text, { mask });
    expect(matrix).toHaveLength(size);
    expect(digest(matrix)).toBe(sha);
  });

  it('picks a mask by itself and keeps the finder patterns', () => {
    const matrix = rows(encodeQr(OTPAUTH));
    expect(matrix).toHaveLength(49);
    expect(matrix[0]!.slice(0, 8)).toBe('11111110');
    expect(matrix[0]!.slice(-8)).toBe('01111111');
    expect(matrix[48]!.slice(0, 8)).toBe('11111110');
  });

  it('encodes text as UTF-8 and refuses text that does not fit', () => {
    // 'é' is two bytes: 8 of them need more than version 1 (14 bytes).
    expect(encodeQr('é'.repeat(7))).toHaveLength(21);
    expect(encodeQr('é'.repeat(8))).toHaveLength(25);
    expect(() => encodeQr('x'.repeat(MAX_QR_BYTES + 1))).toThrow(RangeError);
  });
});

describe('qrPath', () => {
  it('draws one square per dark module, shifted by the quiet zone', () => {
    expect(
      qrPath(
        [
          [true, false],
          [false, true],
        ],
        4,
      ),
    ).toBe('M4 4h1v1h-1zM5 5h1v1h-1z');
  });
});
