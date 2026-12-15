import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ArchivePageData, AuthorLink, TermLink } from './archives.js';
import type { Content } from './content.js';
import type { ResponsiveImage } from './responsive-images.js';
import type { MenuItem } from './menus.js';
import type { HookRegistry } from './hooks.js';
import { silentLogger, type Logger } from './logger.js';

declare module './hooks.js' {
  interface FilterMap {
    /**
     * The template names to try for a page, most specific first (for example
     * `['single-product', 'single', 'index']`). Plugins can add, remove or reorder names.
     * Names the active theme does not have are skipped.
     */
    'template:resolve': { value: string[]; context: { target: TemplateTarget } };
  }
}

// ---------------------------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------------------------

/** Theme and template names: lowercase words joined by single dashes. */
export const THEME_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const SUB_DIR_PATTERN = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;
/** A `theme.json` larger than this is rejected. */
export const MAX_MANIFEST_BYTES = 64 * 1024;

/** A validated `theme.json`. */
export interface ThemeManifest {
  /** Unique id; must equal the theme's folder name. */
  name: string;
  version: string;
  /** Human-readable name (defaults to `name`). */
  title: string;
  description?: string;
  /** For a child theme: the name of the theme it builds on. */
  parent?: string;
  /** Features the theme supports, e.g. `dark-mode` or `menus`. */
  supports: string[];
  /** Settings schema for the customizer (edited in the admin); kept as given. */
  settings: Record<string, unknown>;
  /** Menu locations the theme draws, `name` → label (for example `primary` → "Primary menu"). */
  menus: Record<string, string>;
  /** Widget areas the theme draws, `name` → label (for example `sidebar` → "Sidebar"). */
  widgetAreas: Record<string, string>;
  /** Folder of templates, relative to the theme (default `templates`). */
  templates: string;
  /** Folder of static assets, relative to the theme (default `assets`). */
  assets: string;
}

export class ThemeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ThemeError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readSubDir(raw: Record<string, unknown>, key: 'templates' | 'assets'): string {
  const value = raw[key] ?? key;
  if (typeof value !== 'string' || !SUB_DIR_PATTERN.test(value)) {
    throw new ThemeError(`"${key}" must be a relative folder such as "${key}"`);
  }
  return value;
}

const MAX_SLOTS = 20;

/** Read `menus` or `widgetAreas`: an object of slot name → label. */
function readSlots(
  raw: Record<string, unknown>,
  key: 'menus' | 'widgetAreas',
): Record<string, string> {
  const value = raw[key] ?? {};
  if (!isRecord(value) || Object.keys(value).length > MAX_SLOTS) {
    throw new ThemeError(`"${key}" must be an object of name to label (max ${MAX_SLOTS})`);
  }
  const slots: Record<string, string> = {};
  for (const [name, label] of Object.entries(value)) {
    if (!THEME_NAME_PATTERN.test(name) || name.length > 64) {
      throw new ThemeError(`"${key}" name "${name}" must be lowercase letters, digits and dashes`);
    }
    if (typeof label !== 'string' || label.trim() === '' || label.length > 100) {
      throw new ThemeError(`"${key}.${name}" must be a non-empty label (max 100)`);
    }
    slots[name] = label.trim();
  }
  return slots;
}

/** Validate the parsed contents of a `theme.json`. Throws `ThemeError` with a readable message. */
export function parseThemeManifest(raw: unknown): ThemeManifest {
  if (!isRecord(raw)) throw new ThemeError('theme.json must be an object');
  const { name, version } = raw;
  if (typeof name !== 'string' || !THEME_NAME_PATTERN.test(name) || name.length > 64) {
    throw new ThemeError('"name" must be lowercase letters, digits and dashes (max 64)');
  }
  if (typeof version !== 'string' || !VERSION_PATTERN.test(version)) {
    throw new ThemeError('"version" must look like 1.2.3');
  }
  const title = raw.title ?? name;
  if (typeof title !== 'string' || title.trim() === '' || title.length > 100) {
    throw new ThemeError('"title" must be a non-empty string (max 100)');
  }
  if (
    raw.description !== undefined &&
    (typeof raw.description !== 'string' || raw.description.length > 500)
  ) {
    throw new ThemeError('"description" must be a string (max 500)');
  }
  const supports = raw.supports ?? [];
  if (
    !Array.isArray(supports) ||
    supports.length > 50 ||
    !supports.every((s) => typeof s === 'string' && THEME_NAME_PATTERN.test(s))
  ) {
    throw new ThemeError('"supports" must be a list of feature names such as "dark-mode"');
  }
  const { parent } = raw;
  if (
    parent !== undefined &&
    (typeof parent !== 'string' || !THEME_NAME_PATTERN.test(parent) || parent.length > 64)
  ) {
    throw new ThemeError('"parent" must be the folder name of another theme');
  }
  const settings = raw.settings ?? {};
  if (!isRecord(settings)) throw new ThemeError('"settings" must be an object');
  return {
    name,
    version,
    title: title.trim(),
    ...(typeof raw.description === 'string' ? { description: raw.description } : {}),
    ...(parent !== undefined ? { parent } : {}),
    supports: [...new Set(supports as string[])],
    settings,
    menus: readSlots(raw, 'menus'),
    widgetAreas: readSlots(raw, 'widgetAreas'),
    templates: readSubDir(raw, 'templates'),
    assets: readSubDir(raw, 'assets'),
  };
}

// ---------------------------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------------------------

/** An installed theme. */
export interface Theme {
  manifest: ThemeManifest;
  /** Absolute folder of the theme. */
  dir: string;
  /** Absolute folder of its static assets (may not exist). */
  assetsDir: string;
  /** Template name (`single-product`) → absolute file path. Only this theme's own templates. */
  templates: Record<string, string>;
  /**
   * The parent of a child theme (set by `discoverThemes`). Templates and assets the child does
   * not have come from here, and `manifest` already includes what the parent declares.
   */
  parent?: Theme;
}

export interface ThemeLoadError {
  /** Folder name of the theme that could not be loaded. */
  dir: string;
  message: string;
}

export interface ThemeDiscovery {
  themes: Theme[];
  errors: ThemeLoadError[];
}

/** File types a template can have. A compiled `.js` is preferred over `.mjs`, then `.tsx`. */
export const TEMPLATE_EXTENSIONS = ['.js', '.mjs', '.tsx'] as const;
const TEMPLATE_FILE = /^([a-z0-9]+(?:-[a-z0-9]+)*)\.(js|mjs|tsx)$/;

async function listTemplates(dir: string): Promise<Record<string, string>> {
  let files: string[];
  try {
    files = await readdir(dir);
  } catch {
    return {};
  }
  const found: Record<string, string> = {};
  const rank = (file: string) => TEMPLATE_EXTENSIONS.findIndex((ext) => file.endsWith(ext));
  for (const file of files.sort()) {
    const match = TEMPLATE_FILE.exec(file);
    if (!match) continue;
    const name = match[1]!;
    const current = found[name];
    if (current === undefined || rank(file) < rank(current)) found[name] = file;
  }
  return Object.fromEntries(Object.entries(found).map(([name, file]) => [name, join(dir, file)]));
}

/** The theme followed by its parents, nearest first. */
export function themeChain(theme: Theme): Theme[] {
  const chain: Theme[] = [];
  for (let current: Theme | undefined = theme; current; current = current.parent) {
    chain.push(current);
  }
  return chain;
}

/** What a child theme declares on top of its parent; the child wins. */
function inheritManifest(parent: ThemeManifest, child: ThemeManifest): ThemeManifest {
  // Settings merge one level deep, so a child can change only the `default` of a setting.
  const settings: Record<string, unknown> = { ...parent.settings };
  for (const [key, spec] of Object.entries(child.settings)) {
    const inherited = Object.hasOwn(settings, key) ? settings[key] : undefined;
    settings[key] = isRecord(inherited) && isRecord(spec) ? { ...inherited, ...spec } : spec;
  }
  return {
    ...child,
    supports: [...new Set([...parent.supports, ...child.supports])],
    settings,
    menus: { ...parent.menus, ...child.menus },
    widgetAreas: { ...parent.widgetAreas, ...child.widgetAreas },
  };
}

/** Why the parents of `theme` cannot be followed to the end, or `undefined` when they can. */
function parentProblem(theme: Theme, byName: Map<string, Theme>): string | undefined {
  const seen = [theme.manifest.name];
  for (let name = theme.manifest.parent; name !== undefined;) {
    if (seen.includes(name)) {
      return `parent themes form a loop: ${[...seen, name].join(' → ')}`;
    }
    const parent = byName.get(name);
    if (!parent) return `parent theme "${name}" is not installed or could not be loaded`;
    seen.push(name);
    name = parent.manifest.parent;
  }
  return undefined;
}

/** Connect child themes to their parents. A theme whose parents are missing or loop is refused. */
function linkParents(themes: Theme[]): ThemeDiscovery {
  const byName = new Map(themes.map((theme) => [theme.manifest.name, theme]));
  const linked = new Map<string, Theme>();
  const link = (theme: Theme): Theme => {
    const done = linked.get(theme.manifest.name);
    if (done) return done;
    let result = theme;
    if (theme.manifest.parent !== undefined) {
      const parent = link(byName.get(theme.manifest.parent)!);
      result = { ...theme, parent, manifest: inheritManifest(parent.manifest, theme.manifest) };
    }
    linked.set(theme.manifest.name, result);
    return result;
  };
  const result: ThemeDiscovery = { themes: [], errors: [] };
  for (const theme of themes) {
    const problem = parentProblem(theme, byName);
    if (problem) result.errors.push({ dir: theme.manifest.name, message: problem });
    else result.themes.push(link(theme));
  }
  return result;
}

/**
 * Find themes: every sub-folder of `root` with a `theme.json`. A broken theme (bad manifest,
 * folder name different from `name`) is reported in `errors` and skipped; it never throws.
 */
export async function discoverThemes(root: string): Promise<ThemeDiscovery> {
  const result: ThemeDiscovery = { themes: [], errors: [] };
  let entries: import('node:fs').Dirent[];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return result; // no themes folder: nothing to load
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const dir = join(root, entry.name);
    let text: string;
    try {
      text = await readFile(join(dir, 'theme.json'), 'utf8');
    } catch {
      continue; // not a theme
    }
    try {
      if (text.length > MAX_MANIFEST_BYTES) throw new ThemeError('theme.json is too large');
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        throw new ThemeError('theme.json is not valid JSON');
      }
      const manifest = parseThemeManifest(json);
      if (manifest.name !== entry.name) {
        throw new ThemeError(`"name" is "${manifest.name}" but the folder is "${entry.name}"`);
      }
      result.themes.push({
        manifest,
        dir,
        assetsDir: join(dir, manifest.assets),
        templates: await listTemplates(join(dir, manifest.templates)),
      });
    } catch (error) {
      result.errors.push({
        dir: entry.name,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const linked = linkParents(result.themes);
  return {
    themes: linked.themes,
    errors: [...result.errors, ...linked.errors].sort((a, b) => a.dir.localeCompare(b.dir)),
  };
}

// ---------------------------------------------------------------------------------------------
// Template hierarchy
// ---------------------------------------------------------------------------------------------

/** What is being shown, used to pick a template. */
export type TemplateTarget =
  | { kind: 'single'; type: string; slug: string }
  | { kind: 'archive'; type: string }
  | {
      kind: 'taxonomy';
      taxonomy: string;
      /** Term slug: adds the `taxonomy-{name}-{slug}` step. */ slug?: string;
    }
  | { kind: 'author' }
  | { kind: 'front' }
  | { kind: 'search' }
  | { kind: 'not_found' };

/**
 * Template names to try, most specific first, ending in `index`:
 *
 * - a `page`: `page-{slug}` → `page` → `single` → `index`
 * - other content: `single-{type}` → `single` → `index` (`single-product` → `single` → `index`)
 * - archive of a type: `archive-{type}` → `archive` → `index`
 * - term archive: `taxonomy-{name}-{slug}` → `taxonomy-{name}` → `taxonomy` → `archive` → `index`
 * - author archive: `author` → `archive` → `index`
 * - front page: `front` → `index`; not found: `404` → `index`; search results: `search` → `index`
 *
 * Names that are not valid template names (odd characters in a type or slug) are left out.
 */
export function templateHierarchy(target: TemplateTarget): string[] {
  let names: string[];
  switch (target.kind) {
    case 'single':
      names =
        target.type === 'page'
          ? [`page-${target.slug}`, 'page', 'single', 'index']
          : [`single-${target.type}`, 'single', 'index'];
      break;
    case 'archive':
      names = [`archive-${target.type}`, 'archive', 'index'];
      break;
    case 'taxonomy':
      names = [
        ...(target.slug ? [`taxonomy-${target.taxonomy}-${target.slug}`] : []),
        `taxonomy-${target.taxonomy}`,
        'taxonomy',
        'archive',
        'index',
      ];
      break;
    case 'author':
      names = ['author', 'archive', 'index'];
      break;
    case 'front':
      names = ['front', 'index'];
      break;
    case 'search':
      names = ['search', 'index'];
      break;
    case 'not_found':
      names = ['404', 'index'];
      break;
  }
  return names.filter((name) => THEME_NAME_PATTERN.test(name));
}

// ---------------------------------------------------------------------------------------------
// Rendering contract
// ---------------------------------------------------------------------------------------------

/** The SEO tags a theme draws in `<head>`. Built by the server; plugins change it with the `meta:tags` filter. */
export interface MetaTags {
  /** Replaces the page's `<title>` when set (for example by an SEO plugin). */
  title?: string;
  /** Value for `<meta name="robots">` (for example `noindex, follow`). Nothing is drawn when unset. */
  robots?: string;
  /** schema.org JSON-LD objects, each drawn as its own `<script type="application/ld+json">`. */
  jsonLd?: Array<Record<string, unknown>>;
  /** Text for `<meta name="description">`: the excerpt, else the tagline, else the site name. */
  description: string;
  /** Absolute URL of the page. Not set on the 404 page. */
  canonical?: string;
  /** Absolute URL of the RSS feed, when the site serves one. */
  feedUrl?: string;
  /** Open Graph properties (`og:title` and so on). */
  og: {
    title: string;
    description: string;
    type: 'article' | 'website';
    /** Not set on the 404 page. */
    url?: string;
    siteName: string;
    /** Absolute URL of the featured image, when the item has one. */
    image?: string;
  };
}

/** What the `meta:tags` filter is told about the page. */
export interface MetaTagsContext {
  path: string;
  status: 200 | 404;
  /** The item being shown (not set on the front page or the 404 page). */
  content?: Content;
  /** The item's custom field values (what the content API returns as `meta`), when it has any. */
  fields?: Record<string, unknown>;
}

declare module './hooks.js' {
  interface FilterMap {
    /** Change the SEO tags of a themed page. A result that is not valid meta tags is ignored. */
    'meta:tags': { value: MetaTags; context: MetaTagsContext };
  }
}

/** What the `search` template shows: the visitor's query and one page of matching items. */
export interface SearchPageData {
  /** The cleaned-up query as typed (empty when the visitor has not searched yet). */
  query: string;
  /** How many items matched in all. */
  total: number;
  /** Current page, starting at 1. */
  page: number;
  /** Number of pages (0 when nothing matched). */
  pages: number;
  /** Matching items on this page, newest first, each with its URL and a short plain-text snippet. */
  results: Array<{ content: Content; url: string; snippet: string }>;
  /** Link to the previous or next page of results, when there is one. */
  prevUrl?: string;
  nextUrl?: string;
}

/** The featured image of the item being shown, ready to draw. */
export interface FeaturedImage extends ResponsiveImage {
  alt: string;
}

/** What every template receives as props. */
export interface TemplateProps {
  siteName: string;
  /** The site's language tag (the `locale` setting), for `<html lang>` and for translated texts. Default `en`. */
  locale?: string;
  /** Text direction of `locale`, for `<html dir>`. */
  dir?: 'ltr' | 'rtl';
  /** Request path. */
  path: string;
  status: 200 | 404;
  /** The content being shown (not set on the 404 page). */
  content?: Content;
  /** The featured image of `content`, when it has one that is in the media library. */
  featuredImage?: FeaturedImage;
  /** Body of `content` as HTML, when the server could render it. */
  html?: string;
  /** The site tagline (empty when not set). */
  tagline?: string;
  /** SEO tags for `<head>` (description, canonical URL, Open Graph, feed link). */
  meta?: MetaTags;
  /** The search results; set on the search page. */
  search?: SearchPageData;
  /** Latest published posts with their URLs; set on the front page. */
  posts?: Array<{ content: Content; url: string }>;
  /** The items of a category, tag, custom taxonomy or author archive; set on those pages. */
  archive?: ArchivePageData;
  /** The terms (categories, tags, ...) of the content being shown, with links to their archives. */
  terms?: TermLink[];
  /** The author of the content being shown (display name only); `url` is set when author archives are on. */
  author?: AuthorLink;
  /**
   * The menu assigned to each of the theme's menu locations (`theme.json` `menus`), as a tree.
   * Locations with no menu assigned are left out.
   */
  menus?: Record<string, MenuItem[]>;
  /**
   * The widgets in each of the theme's widget areas (`theme.json` `widgetAreas`), in order and
   * already rendered to HTML. Areas with no widgets are left out.
   */
  widgets?: Record<string, Array<{ id: string; type: string; title?: string; html: string }>>;
  /** The theme's settings: defaults from `theme.json` `settings`, with any overrides applied. */
  settings?: Record<string, unknown>;
  /**
   * Address of the stylesheet the theme's `style` template made from `settings`, or unset when
   * that template does not exist or made no CSS. Link it from `<head>`: the default
   * Content-Security-Policy blocks inline `<style>` and `style=` attributes.
   */
  settingsCssUrl?: string;
  theme: {
    name: string;
    version: string;
    /** URL prefix of the theme's assets, e.g. `/themes/starter/assets`. */
    assetsUrl: string;
  };
}

/** A template: a component (function) that returns markup. Servers render it to HTML. */
export type TemplateComponent = (props: TemplateProps) => unknown;

/** Turns a template file path into its module. Defaults to a dynamic `import()`. */
export type TemplateImporter = (file: string) => Promise<unknown>;

const defaultImporter: TemplateImporter = (file) => import(pathToFileURL(file).href);

export interface ThemeServiceOptions {
  hooks: HookRegistry;
  logger?: Logger;
  /** Replace `import()` (for tests). */
  importer?: TemplateImporter;
}

export interface ResolvedTemplate {
  name: string;
  component: TemplateComponent;
}

/**
 * Holds the installed themes and the active one, and finds templates for pages.
 *
 * A theme that is missing or whose template cannot be loaded never breaks the site:
 * `resolve()` returns `undefined` and the caller shows its built-in page.
 */
export class ThemeService {
  readonly #hooks: HookRegistry;
  readonly #logger: Logger;
  readonly #importer: TemplateImporter;
  readonly #themes = new Map<string, Theme>();
  readonly #loaded = new Map<string, Promise<TemplateComponent | undefined>>();
  #active: string | undefined;

  constructor(options: ThemeServiceOptions) {
    this.#hooks = options.hooks;
    this.#logger = options.logger ?? silentLogger;
    this.#importer = options.importer ?? defaultImporter;
  }

  /** Make themes known (replaces any theme with the same name). */
  register(themes: Theme[]): void {
    for (const theme of themes) {
      this.#themes.set(theme.manifest.name, theme);
      for (const key of this.#loaded.keys()) {
        if (key.startsWith(`${theme.manifest.name}\0`)) this.#loaded.delete(key);
      }
    }
  }

  list(): Theme[] {
    return [...this.#themes.values()];
  }

  get(name: string): Theme | undefined {
    return this.#themes.get(name);
  }

  /** Choose the active theme. Returns false (and keeps the old one) if it is not installed. */
  activate(name: string): boolean {
    if (!this.#themes.has(name)) return false;
    this.#active = name;
    return true;
  }

  get active(): Theme | undefined {
    return this.#active === undefined ? undefined : this.#themes.get(this.#active);
  }

  /** Candidate names for a page after the `template:resolve` filter. */
  async candidates(target: TemplateTarget): Promise<string[]> {
    const builtIn = templateHierarchy(target);
    const filtered = await this.#hooks.applyFilters('template:resolve', builtIn, { target });
    if (!Array.isArray(filtered)) return builtIn;
    return filtered.filter((n): n is string => typeof n === 'string' && THEME_NAME_PATTERN.test(n));
  }

  /**
   * The first template of the active theme (or its parents) that exists and loads, for this page.
   * Each name is tried in the child before the parent. Templates that fail to load are logged and
   * skipped, so the parent's or a less specific one can still be used.
   */
  async resolve(target: TemplateTarget): Promise<ResolvedTemplate | undefined> {
    const theme = this.active;
    if (!theme) return undefined;
    for (const name of await this.candidates(target)) {
      const component = await this.#find(theme, name);
      if (component) return { name, component };
    }
    return undefined;
  }

  /**
   * The template of the active theme with exactly this name, or `undefined` when there is none or
   * it fails to load. Used for templates that are not pages, such as `style`.
   */
  async named(name: string): Promise<TemplateComponent | undefined> {
    const theme = this.active;
    return theme ? this.#find(theme, name) : undefined;
  }

  async #find(theme: Theme, name: string): Promise<TemplateComponent | undefined> {
    for (const owner of themeChain(theme)) {
      if (!Object.hasOwn(owner.templates, name)) continue;
      const component = await this.#load(owner, name);
      if (component) return component;
    }
    return undefined;
  }

  #load(theme: Theme, name: string): Promise<TemplateComponent | undefined> {
    const key = `${theme.manifest.name}\0${name}`;
    let pending = this.#loaded.get(key);
    if (!pending) {
      pending = this.#importer(theme.templates[name]!).then(
        (module) => {
          const component = isRecord(module) ? module.default : undefined;
          if (typeof component === 'function') return component as TemplateComponent;
          this.#logger.warn(
            `Theme "${theme.manifest.name}": template "${name}" has no default export function`,
          );
          return undefined;
        },
        (error: unknown) => {
          this.#logger.warn(
            `Theme "${theme.manifest.name}": template "${name}" could not be loaded: ${String(error)}`,
          );
          return undefined;
        },
      );
      this.#loaded.set(key, pending);
    }
    return pending;
  }
}

/** The theme used when the chosen one is refused. */
export const DEFAULT_THEME = 'aurora';

/**
 * Activate `requested`. When discovery refused it (a broken `theme.json`, a missing parent or a
 * loop), the default theme is activated instead. Returns the name of the theme now active, or
 * `undefined` when none could be activated.
 */
export function activateTheme(
  service: ThemeService,
  requested: string,
  errors: ThemeLoadError[],
): string | undefined {
  if (service.activate(requested)) return requested;
  const refused = errors.some((error) => error.dir === requested);
  return refused && service.activate(DEFAULT_THEME) ? DEFAULT_THEME : undefined;
}

export function createThemeService(options: ThemeServiceOptions): ThemeService {
  return new ThemeService(options);
}
