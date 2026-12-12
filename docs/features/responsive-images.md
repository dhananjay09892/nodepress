# Responsive images

Front-end pages draw media library images with `srcset`, `sizes`, `width` and `height`, so a
phone downloads a small file and the page does not jump while images load.

- **Image blocks** (`core/image`) are matched by `mediaId`, or by their address: `/uploads/…`,
  or the same under `SITE_URL` or `S3_PUBLIC_URL`. Any other address is drawn as written. If a
  block sets only a width (or only a height), the other side keeps the image's shape.
- **Featured image**: Aurora shows it above the body of posts and pages. Other themes get it as
  the `featuredImage` template prop (`src`, `srcset`, `width`, `height`, `alt`).
- **Sizes used**: `medium` (300px), `large` (1024px) and the full size, as WebP when that copy
  exists. The square `thumbnail` is only offered for square originals. GIFs keep their original
  file, so animations still play.
- **Loading**: the first image of a page loads at once, the rest with `loading="lazy"`.

The `sizes` value assumes Aurora's 46rem text column.

Not covered: an image block whose address is a variant file (for example `…-medium.jpg`) is
drawn as written.
