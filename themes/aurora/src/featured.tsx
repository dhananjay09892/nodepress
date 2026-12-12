import type { TemplateProps } from '@nodepress/core';

/** The featured image above the body: the first image of the page, so it is not lazy-loaded. */
export function FeaturedImage({ image }: { image: TemplateProps['featuredImage'] }) {
  if (!image) return null;
  return (
    <img
      class="np-aurora-featured"
      src={image.src}
      {...(image.srcset ? { srcset: image.srcset, sizes: '(max-width: 46rem) 100vw, 46rem' } : {})}
      width={image.width}
      height={image.height}
      alt={image.alt}
    />
  );
}
