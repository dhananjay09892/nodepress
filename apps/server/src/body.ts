import {
  createBlockRegistry,
  renderBlocks,
  type Block,
  type ImageRef,
  type ImageSources,
  type TextNode,
} from '@nodepress/editor';
import {
  mediaKeyFromAddress,
  responsiveImage,
  type Content,
  type ContentBlock,
  type HookRegistry,
  type Logger,
  type Media,
  type MediaService,
} from '@nodepress/core';

const MAX_DEPTH = 8;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toTextNodes(block: Record<string, unknown>): TextNode[] | undefined {
  // The admin editor stores `content` text nodes; the generic stored shape uses a plain `text`.
  if (Array.isArray(block['content'])) {
    const nodes = block['content'].filter(
      (node): node is TextNode => isRecord(node) && typeof node['text'] === 'string',
    );
    return nodes.length > 0 ? nodes : undefined;
  }
  const text = block['text'];
  return typeof text === 'string' && text !== '' ? [{ text }] : undefined;
}

/**
 * Convert one stored block (`ContentBlock` with `text`, or the editor's `Block` with `content`
 * text nodes) to the editor shape the renderer takes. Anything that is not a block is dropped.
 * A bare type such as `paragraph` is read as `core/paragraph`.
 */
export function toEditorBlock(input: ContentBlock | unknown, depth = 0): Block | undefined {
  if (depth > MAX_DEPTH || !isRecord(input)) return undefined;
  const type = input['type'];
  if (typeof type !== 'string' || type === '') return undefined;
  const block: Block = { type: type.includes('/') ? type : `core/${type}` };
  if (isRecord(input['attrs'])) block.attrs = input['attrs'];
  const content = toTextNodes(input);
  if (content) block.content = content;
  if (Array.isArray(input['children'])) {
    const children = input['children']
      .map((child) => toEditorBlock(child, depth + 1))
      .filter((child): child is Block => child !== undefined);
    if (children.length > 0) block.children = children;
  }
  return block;
}

export function toEditorBlocks(body: unknown): Block[] {
  if (!Array.isArray(body)) return [];
  return body.map((b) => toEditorBlock(b)).filter((b): b is Block => b !== undefined);
}

/** Where body images are looked up, so they can be drawn with `srcset`. */
export interface BodyMediaOptions {
  service: Pick<MediaService, 'get' | 'findByPath'>;
  /** `S3_PUBLIC_URL`, when files are served from there. */
  publicUrl?: string | undefined;
  /** `SITE_URL`: absolute addresses under it are ours too. */
  siteUrl?: string | undefined;
}

function imageRefs(blocks: readonly Block[]): ImageRef[] {
  return blocks.flatMap((block) => {
    const { mediaId, src } = block.attrs ?? {};
    const own: ImageRef[] =
      block.type === 'core/image'
        ? [
            {
              ...(typeof mediaId === 'string' ? { mediaId } : {}),
              ...(typeof src === 'string' ? { src } : {}),
            },
          ]
        : [];
    return [...own, ...imageRefs(block.children ?? [])];
  });
}

const refKey = (ref: ImageRef) => JSON.stringify([ref.mediaId ?? null, ref.src ?? null]);

/** Look every image up before rendering, which is synchronous. */
async function resolveImages(
  blocks: readonly Block[],
  media: BodyMediaOptions,
  logger: Logger,
): Promise<(ref: ImageRef) => ImageSources | undefined> {
  const bases = [media.publicUrl, media.siteUrl].filter((b): b is string => Boolean(b));
  const found = new Map<string, ImageSources>();
  for (const ref of imageRefs(blocks)) {
    if (found.has(refKey(ref))) continue;
    try {
      let item: Media | undefined;
      const id = Number(ref.mediaId);
      if (Number.isSafeInteger(id) && id > 0) item = await media.service.get(id);
      const key = ref.src ? mediaKeyFromAddress(ref.src, bases) : undefined;
      if (!item && key) item = await media.service.findByPath(key);
      const image = item && responsiveImage(item, media.publicUrl);
      if (image) found.set(refKey(ref), image);
    } catch (error) {
      logger.warn(`Image could not be looked up: ${String(error)}`);
    }
  }
  return (ref) => found.get(refKey(ref));
}

export interface BodyRendererOptions {
  media?: BodyMediaOptions | undefined;
  hooks: HookRegistry;
  logger: Logger;
  /** Resolve a media id to a public URL. */
  resolveMediaUrl?: (mediaId: string) => string | undefined;
}

/**
 * Build the `renderBody` the theme system calls: blocks to HTML with the core block registry, then
 * the `post:content` filter. Unknown or failing blocks are skipped and logged; the page still renders.
 */
export function createBodyRenderer(options: BodyRendererOptions) {
  const registry = createBlockRegistry();
  return async (content: Content, page?: { hasFeaturedImage?: boolean }): Promise<string> => {
    const blocks = toEditorBlocks(content.body);
    const resolveImage = options.media
      ? await resolveImages(blocks, options.media, options.logger)
      : undefined;
    const html = renderBlocks(blocks, registry, {
      ...(resolveImage ? { resolveImage } : {}),
      // A featured image above the body is the page's first image.
      eagerFirstImage: !page?.hasFeaturedImage,
      ...(options.resolveMediaUrl ? { resolveMediaUrl: options.resolveMediaUrl } : {}),
      onError: (error, block) =>
        options.logger.warn(`Skipped block "${block.type}" in #${content.id}: ${error.message}`),
    });
    return String(await options.hooks.applyFilters('post:content', html));
  };
}
