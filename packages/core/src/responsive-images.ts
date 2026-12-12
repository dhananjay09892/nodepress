import { VARIANT_SIZES, type MediaRecord } from './media.js';

/** What a theme or block needs to draw a media image at several widths. */
export interface ResponsiveImage {
  /** Address of the original file. */
  src: string;
  /** `url 300w, url 1024w, …`; unset when there is only one size. */
  srcset?: string;
  /** Size of the original in pixels. */
  width: number;
  height: number;
}

type ImageFile = Pick<MediaRecord, 'path' | 'mime' | 'width' | 'height' | 'variants'>;

/**
 * The `src`, `srcset` and dimensions of a media image, or `undefined` for other files.
 * Variant widths follow from `VARIANT_SIZES`; variants that were never made are left out.
 * The WebP copy (same size as the original) replaces the original in `srcset`. The square
 * thumbnail is only offered for square originals, since `srcset` entries must share one shape.
 * GIFs get no `srcset`: the resized files hold only the first frame.
 */
export function responsiveImage(media: ImageFile, baseUrl = ''): ResponsiveImage | undefined {
  const { width, height, variants } = media;
  if (!media.mime.startsWith('image/') || !width || !height) return undefined;
  const base = baseUrl.replace(/\/+$/, '');
  const url = (key: string) => `${base}/${key}`;
  const image: ResponsiveImage = { src: url(media.path), width, height };
  if (media.mime === 'image/gif') return image;

  const candidates: string[] = [];
  for (const name of ['thumbnail', 'medium', 'large'] as const) {
    const key = variants[name];
    const size = VARIANT_SIZES[name];
    if (!key || size.width >= width) continue;
    if (size.fit === 'cover' && width !== height) continue;
    candidates.push(`${url(key)} ${size.width}w`);
  }
  if (candidates.length === 0) return image;
  candidates.push(`${url(variants.webp ?? media.path)} ${width}w`);
  image.srcset = candidates.join(', ');
  return image;
}

/**
 * The storage key an image address points at, when it is one of ours: `/uploads/…`, or the same
 * under one of `bases` (the site's address, the public storage address). Anything else, including
 * an address with a query or fragment, gives `undefined`.
 */
export function mediaKeyFromAddress(
  address: string,
  bases: readonly string[] = [],
): string | undefined {
  let path = address;
  for (const base of bases) {
    const prefix = `${base.replace(/\/+$/, '')}/`;
    if (prefix !== '/' && address.startsWith(prefix)) {
      path = address.slice(prefix.length - 1);
      break;
    }
  }
  if (!path.startsWith('/uploads/') || /[?#]/.test(path)) return undefined;
  return path.slice(1);
}
