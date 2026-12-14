/**
 * The plain text front-end search looks in (`content.search_text`). Only the words a reader sees:
 * the `text` of blocks and of their inline nodes and a few visible attributes, never block types,
 * other attributes or JSON syntax.
 */

const MAX_DEPTH = 50;
/** Attributes the core blocks show as text (image caption, quote citation, button label). */
const VISIBLE_ATTRS = ['caption', 'citation', 'text'];

function blockTexts(blocks: unknown, out: string[], depth: number): void {
  if (depth > MAX_DEPTH || !Array.isArray(blocks)) return;
  for (const block of blocks as unknown[]) {
    if (typeof block !== 'object' || block === null) continue;
    const { text, content, children, attrs } = block as Record<string, unknown>;
    if (typeof text === 'string') out.push(text);
    if (Array.isArray(content)) {
      // Inline nodes are split only by their formatting, so they join without a space.
      out.push(
        content
          .map((node) => (node as { text?: unknown } | null)?.text)
          .filter((value) => typeof value === 'string')
          .join(''),
      );
    }
    blockTexts(children, out, depth + 1);
    for (const name of VISIBLE_ATTRS) {
      const value = (attrs as Record<string, unknown> | undefined | null)?.[name];
      if (typeof value === 'string') out.push(value);
    }
  }
}

/**
 * Title, excerpt and body text, one per line, lower-cased here so matching also ignores case for
 * non-ASCII letters (SQLite's `lower()` only knows ASCII). The title comes first and unchanged in
 * length, which is how ranking tells a title match from the rest.
 */
export function buildSearchText(row: {
  title: string;
  excerpt: string | null;
  body: unknown;
}): string {
  const body: string[] = [];
  blockTexts(row.body, body, 0);
  const flat = (value: string) => value.replace(/\s+/g, ' ').trim();
  return [row.title, flat(row.excerpt ?? ''), flat(body.join(' '))].join('\n').toLowerCase();
}
