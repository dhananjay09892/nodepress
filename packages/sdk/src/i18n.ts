/**
 * A tiny message catalog, with no dependencies. Catalogs are flat JSON objects (`key` ->
 * message). A message may use `{name}` and ICU-style plurals:
 * `{count, plural, =0 {No posts} one {# post} other {# posts}}` (`#` is the number, formatted
 * for the locale; the categories come from `Intl.PluralRules`). The characters `{` and `}`
 * are reserved for placeholders. Output is plain text: escape it where it is drawn (React and
 * JSX do).
 */

/** One locale's messages. */
export type Catalog = Readonly<Record<string, string>>;
export type MessageParams = Readonly<Record<string, string | number>>;

type Node =
  | { kind: 'text'; text: string }
  | { kind: 'arg'; name: string }
  | { kind: 'plural'; name: string; branches: Map<string, Node[]> };

class ParseError extends Error {}

function findClose(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return i;
  }
  throw new ParseError('missing }');
}

function parseNodes(src: string, start: number, nested: boolean): { nodes: Node[]; end: number } {
  const nodes: Node[] = [];
  let text = '';
  let i = start;
  const flush = () => {
    if (text) nodes.push({ kind: 'text', text });
    text = '';
  };
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === '}') {
      if (!nested) throw new ParseError('unmatched }');
      flush();
      return { nodes, end: i };
    }
    if (ch !== '{') {
      text += ch;
      i++;
      continue;
    }
    flush();
    const close = findClose(src, i);
    const inner = src.slice(i + 1, close);
    const comma = inner.indexOf(',');
    if (comma === -1) {
      const name = inner.trim();
      if (!/^\w+$/.test(name)) throw new ParseError(`bad placeholder {${inner}}`);
      nodes.push({ kind: 'arg', name });
    } else {
      const name = inner.slice(0, comma).trim();
      const rest = inner.slice(comma + 1);
      const m = /^\s*plural\s*,/.exec(rest);
      if (!/^\w+$/.test(name) || !m) throw new ParseError(`unsupported placeholder {${inner}}`);
      nodes.push({ kind: 'plural', name, branches: parseBranches(rest.slice(m[0].length)) });
    }
    i = close + 1;
  }
  if (nested) throw new ParseError('missing }');
  flush();
  return { nodes, end: i };
}

function parseBranches(src: string): Map<string, Node[]> {
  const branches = new Map<string, Node[]>();
  let i = 0;
  for (;;) {
    while (i < src.length && /\s/.test(src[i]!)) i++;
    if (i >= src.length) break;
    const selector = /^(=\d+|[a-z]+)\s*\{/.exec(src.slice(i));
    if (!selector) throw new ParseError('bad plural branch');
    const { nodes, end } = parseNodes(src, i + selector[0].length, true);
    branches.set(selector[1]!, nodes);
    i = end + 1;
  }
  if (!branches.has('other')) throw new ParseError('plural needs an "other" branch');
  return branches;
}

const parsed = new Map<string, Node[] | null>();

function parse(message: string): Node[] | null {
  let nodes = parsed.get(message);
  if (nodes === undefined) {
    try {
      nodes = parseNodes(message, 0, false).nodes;
    } catch {
      nodes = null;
    }
    if (parsed.size > 5000) parsed.clear();
    parsed.set(message, nodes);
  }
  return nodes;
}

function render(nodes: Node[], params: MessageParams, locale: string, hash?: string): string {
  let out = '';
  for (const node of nodes) {
    if (node.kind === 'text') {
      out += hash === undefined ? node.text : node.text.replaceAll('#', hash);
    } else if (node.kind === 'arg') {
      const value = params[node.name];
      out += value === undefined ? `{${node.name}}` : String(value);
    } else {
      const value = params[node.name];
      const n = typeof value === 'number' ? value : Number(value);
      if (value === undefined || !Number.isFinite(n)) {
        out += `{${node.name}}`;
        continue;
      }
      const category = new Intl.PluralRules(locale).select(n);
      const branch =
        node.branches.get(`=${n}`) ?? node.branches.get(category) ?? node.branches.get('other')!;
      out += render(branch, params, locale, new Intl.NumberFormat(locale).format(n));
    }
  }
  return out;
}

/** Fill a message's placeholders and plurals for `locale`. A malformed message is returned as it is. */
export function formatMessage(message: string, params: MessageParams = {}, locale = 'en'): string {
  const nodes = parse(message);
  if (!nodes) return message;
  try {
    return render(nodes, params, locale);
  } catch {
    return message;
  }
}

function collect(nodes: Node[], into: Set<string>): void {
  for (const node of nodes) {
    if (node.kind === 'arg') into.add(node.name);
    else if (node.kind === 'plural') {
      into.add(node.name);
      for (const branch of node.branches.values()) collect(branch, into);
    }
  }
}

/** The placeholder names a message uses, sorted. Throws for a malformed message. */
export function placeholders(message: string): string[] {
  const names = new Set<string>();
  collect(parseNodes(message, 0, false).nodes, names);
  return [...names].sort();
}

/**
 * Problems of `catalog` compared with the `base` (English) catalog: keys the base lacks and
 * placeholders that differ. Keys missing from `catalog` are not a problem (they fall back).
 */
export function checkCatalog(base: Catalog, catalog: Catalog): string[] {
  const problems: string[] = [];
  for (const [key, message] of Object.entries(catalog)) {
    const original = base[key];
    if (original === undefined) {
      problems.push(`${key}: key is not in the base catalog`);
      continue;
    }
    try {
      const a = placeholders(original).join(',');
      const b = placeholders(message).join(',');
      if (a !== b) problems.push(`${key}: placeholders {${b}} differ from the base {${a}}`);
    } catch {
      problems.push(`${key}: malformed message`);
    }
  }
  return problems;
}

const RTL_LANGUAGES = new Set(['ar', 'he', 'fa', 'ur', 'ps', 'sd', 'ug', 'yi', 'dv', 'ckb']);

/** A canonical tag (`de_at` -> `de-AT`), or `undefined` if the input is not a valid language tag. */
export function normalizeLocale(input: unknown): string | undefined {
  if (typeof input !== 'string' || input.length === 0 || input.length > 35) return undefined;
  try {
    return Intl.getCanonicalLocales(input.replace(/_/g, '-'))[0];
  } catch {
    return undefined;
  }
}

/** Text direction for `<html dir>`. */
export function localeDirection(locale: string): 'ltr' | 'rtl' {
  try {
    const language = new Intl.Locale(locale).language;
    return RTL_LANGUAGES.has(language) ? 'rtl' : 'ltr';
  } catch {
    return 'ltr';
  }
}

export interface Translator {
  readonly locale: string;
  readonly dir: 'ltr' | 'rtl';
  /** The message for `key`; falls back to the language, then to `en`, then to the key itself. */
  t(key: string, params?: MessageParams): string;
}

export interface TranslatorOptions {
  locale: string;
  /** Catalogs by locale tag. */
  catalogs: Readonly<Record<string, Catalog>>;
  /** Locale used for keys the chosen locale lacks (default `en`). */
  fallback?: string;
}

export function createTranslator(options: TranslatorOptions): Translator {
  const fallback = options.fallback ?? 'en';
  const locale = normalizeLocale(options.locale) ?? fallback;
  const chain = [...new Set([locale, locale.split('-')[0]!, fallback])];
  return {
    locale,
    dir: localeDirection(locale),
    t(key, params) {
      for (const tag of chain) {
        const catalog = options.catalogs[tag];
        if (catalog && Object.hasOwn(catalog, key)) {
          return formatMessage(catalog[key]!, params, tag);
        }
      }
      return key;
    },
  };
}
