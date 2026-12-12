import { describe, expect, it } from 'vitest';
import { createBlockRegistry, renderBlocks, type Block, type ImageSources } from './index.js';

const registry = createBlockRegistry();
const sources: ImageSources = {
  src: '/uploads/a.jpg',
  srcset: '/uploads/a-medium.jpg 300w, /uploads/a-large.jpg 1024w, /uploads/a.webp 2000w',
  width: 2000,
  height: 1000,
};
const resolveImage = (ref: { src?: string; mediaId?: string }) =>
  ref.src === '/uploads/a.jpg' || ref.mediaId === '7' ? sources : undefined;
const image = (attrs: Record<string, unknown>): Block => ({
  type: 'core/image',
  attrs: { alt: 'A', ...attrs },
});

describe('responsive image blocks', () => {
  it('draws srcset in order, sizes and dimensions for a media image', () => {
    expect(renderBlocks([image({ src: '/uploads/a.jpg' })], registry, { resolveImage })).toBe(
      '<figure><img src="/uploads/a.jpg"' +
        ' srcset="/uploads/a-medium.jpg 300w, /uploads/a-large.jpg 1024w, /uploads/a.webp 2000w"' +
        ' sizes="(max-width: 46rem) 100vw, 46rem"' +
        ' alt="A" loading="lazy" width="2000" height="1000"></figure>',
    );
  });

  it('finds a media image by id and keeps the shape when the block sets a width', () => {
    const html = renderBlocks([image({ mediaId: '7', width: 400 })], registry, { resolveImage });
    expect(html).toContain('sizes="(max-width: 400px) 100vw, 400px"');
    expect(html).toContain('width="400" height="200"');
  });

  it('leaves an external image as it is', () => {
    expect(
      renderBlocks([image({ src: 'https://other.test/x.png' })], registry, { resolveImage }),
    ).toBe('<figure><img src="https://other.test/x.png" alt="A" loading="lazy"></figure>');
  });

  it('loads only the first image on the page eagerly, also inside containers', () => {
    const blocks: Block[] = [
      {
        type: 'core/columns',
        children: [{ type: 'core/column', children: [image({ src: '/one.png' })] }],
      },
      image({ src: '/two.png' }),
    ];
    const html = renderBlocks(blocks, registry, { eagerFirstImage: true });
    expect(html).toContain('<img src="/one.png" alt="A">');
    expect(html).toContain('<img src="/two.png" alt="A" loading="lazy">');
  });

  it('escapes resolved addresses', () => {
    const html = renderBlocks([image({ src: '/x' })], registry, {
      resolveImage: () => ({ src: '/a"<b', srcset: '/a"<b 1w, /c 2w', width: 2, height: 2 }),
    });
    expect(html).not.toContain('"<b');
    expect(html).toContain('src="/a&quot;&lt;b"');
  });

  it('falls back to the block address when resolving throws or gives an unsafe one', () => {
    for (const bad of [
      () => {
        throw new Error('boom');
      },
      () => ({ src: 'javascript:alert(1)', width: 1, height: 1 }),
    ]) {
      expect(renderBlocks([image({ src: '/x.png' })], registry, { resolveImage: bad })).toBe(
        '<figure><img src="/x.png" alt="A" loading="lazy"></figure>',
      );
    }
  });
});
