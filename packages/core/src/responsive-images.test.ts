import { describe, expect, it } from 'vitest';
import { mediaKeyFromAddress, responsiveImage } from './responsive-images.js';

const stem = 'uploads/2026/12/cat-1a2b3c4d';
const media = {
  path: `${stem}.jpg`,
  mime: 'image/jpeg',
  width: 2000,
  height: 1000,
  variants: {
    thumbnail: `${stem}-thumbnail.jpg`,
    medium: `${stem}-medium.jpg`,
    large: `${stem}-large.jpg`,
    webp: `${stem}.webp`,
  },
};

describe('responsiveImage', () => {
  it('lists widths ascending, uses WebP for the full size and leaves out the cropped thumbnail', () => {
    expect(responsiveImage(media)).toEqual({
      src: `/${stem}.jpg`,
      srcset: `/${stem}-medium.jpg 300w, /${stem}-large.jpg 1024w, /${stem}.webp 2000w`,
      width: 2000,
      height: 1000,
    });
  });

  it('skips variants that do not exist and uses the original when there is no WebP', () => {
    const { thumbnail, medium } = media.variants;
    const variants = { thumbnail, medium };
    expect(responsiveImage({ ...media, variants })?.srcset).toBe(
      `/${stem}-medium.jpg 300w, /${stem}.jpg 2000w`,
    );
  });

  it('includes the thumbnail only when it has the shape of the original', () => {
    expect(responsiveImage({ ...media, height: 2000 })?.srcset).toContain('-thumbnail.jpg 150w, ');
  });

  it('has no srcset when there is only one size', () => {
    const small = { ...media, width: 100, height: 80, variants: {} };
    expect(responsiveImage(small)).toEqual({ src: `/${stem}.jpg`, width: 100, height: 80 });
  });

  it('keeps an animated-capable GIF on its original file', () => {
    expect(responsiveImage({ ...media, mime: 'image/gif' })?.srcset).toBeUndefined();
  });

  it('puts the public storage address in front of every file', () => {
    const result = responsiveImage(media, 'https://cdn.example.com/');
    expect(result?.src).toBe(`https://cdn.example.com/${stem}.jpg`);
    expect(result?.srcset).toContain(`https://cdn.example.com/${stem}-medium.jpg 300w`);
  });

  it('returns nothing for files that are not images', () => {
    expect(responsiveImage({ ...media, mime: 'application/pdf' })).toBeUndefined();
    expect(responsiveImage({ ...media, width: null })).toBeUndefined();
  });
});

describe('mediaKeyFromAddress', () => {
  const bases = ['https://example.com', 'https://cdn.example.com/files/'];

  it('reads the storage key from a local path or one under a known base', () => {
    expect(mediaKeyFromAddress(`/${stem}.jpg`)).toBe(`${stem}.jpg`);
    expect(mediaKeyFromAddress(`https://example.com/${stem}.jpg`, bases)).toBe(`${stem}.jpg`);
    expect(mediaKeyFromAddress(`https://cdn.example.com/files/${stem}.jpg`, bases)).toBe(
      `${stem}.jpg`,
    );
  });

  it('ignores other sites, other paths and addresses with a query', () => {
    for (const address of [
      `https://other.test/${stem}.jpg`,
      `https://example.com.other.test/${stem}.jpg`,
      '/themes/aurora/assets/logo.png',
      `/${stem}.jpg?w=10`,
    ]) {
      expect(mediaKeyFromAddress(address, bases)).toBeUndefined();
    }
  });
});
