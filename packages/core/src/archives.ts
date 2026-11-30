import type { Content } from './content.js';

/** One page of a category, tag, custom taxonomy or author archive, as the `archive` template receives it. */
export interface ArchivePageData {
  kind: 'taxonomy' | 'author';
  /** Name of the taxonomy (`category`, `tag`, ...); set for taxonomy archives. */
  taxonomy?: string;
  /** Human-readable name of the taxonomy; set for taxonomy archives. */
  taxonomyLabel?: string;
  /** The term's name, or the author's display name. */
  title: string;
  /** The term's description, when it has one. */
  description?: string;
  /** The term; set for taxonomy archives. */
  term?: { id: number; name: string; slug: string };
  /** The author: id and display name only, never the email. Set for author archives. */
  author?: { id: number; name: string };
  /** How many published items the archive has in all. */
  total: number;
  /** Current page, starting at 1. */
  page: number;
  /** Number of pages (at least 1). */
  pages: number;
  /** The items on this page, newest first, each with its URL. */
  posts: Array<{ content: Content; url: string }>;
  prevUrl?: string;
  nextUrl?: string;
}

/** A link from a post to one of its terms (category, tag, ...). */
export interface TermLink {
  taxonomy: string;
  taxonomyLabel: string;
  name: string;
  slug: string;
  /** Site path of the term's archive, e.g. `/category/news`. */
  url: string;
}

/** The byline of a post: the author's display name and, when author archives are on, the archive link. */
export interface AuthorLink {
  id: number;
  name: string;
  url?: string;
}
