import type { TemplateProps } from '@nodepress/core';
import Single from './single.js';
import NotFound from './404.js';
import Search from './search.js';

/** The last template in every hierarchy: draws whatever has no more specific template. */
export default function Index(page: TemplateProps) {
  if (page.status === 404) return NotFound(page);
  return page.search ? Search(page) : Single(page);
}
