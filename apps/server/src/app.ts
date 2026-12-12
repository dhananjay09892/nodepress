import { createHash } from 'node:crypto';
import type {
  ArchivePageData,
  Capabilities,
  Content,
  ContentService,
  FeaturedImage,
  ContentTypeRegistry,
  MediaService,
  MenuService,
  MetaTags,
  WidgetService,
  PageCache,
  NodePress,
  OptionsService,
  PermalinkService,
  SearchPageData,
  SettingsService,
  StorageAdapter,
  TaxonomyService,
  TemplateTarget,
  Theme,
  ThemeService,
  UsersService,
  WebhookService,
} from '@nodepress/core';
import { RateLimiter } from '@nodepress/core';
import type { ContentMetaTableStore, DatabaseHandle } from '@nodepress/db';
import { Hono, type Context } from 'hono';
import { createAdminExtensionsRoutes } from './admin-extensions-api.js';
import { createAdminHandler, htmlLanguage } from './admin.js';
import { createAuth, type AuthEnv, type AuthOptions } from './auth.js';
import { createBackupRoutes, type BackupRoutesOptions } from './backup-api.js';
import { createContactRoutes, type ContactRoutesOptions } from './contact-api.js';
import { CONTACT_FORM_SCRIPT } from './contact-form-script.js';
import { createContentRoutes } from './content-api.js';
import { createTaxonomyRoutes } from './taxonomy-api.js';
import { createMediaRoutes, createUploadsHandler } from './media.js';
import { createMenuLocationsRoutes, createMenusRoutes } from './menus-api.js';
import { createImportRoutes, type ImportRoutesOptions } from './import-api.js';
import { createPrivacyRoutes, type PrivacyRoutesOptions } from './privacy-api.js';
import { createHealthRoutes, type HealthRoutesOptions } from './health-api.js';
import { createRedirectsRoutes, type RedirectsRoutesOptions } from './redirects-api.js';
import { createPluginRouteDispatcher, type PluginRoutesApiOptions } from './plugin-routes-api.js';
import { createPluginRoutes, type PluginRoutesOptions } from './plugins-api.js';
import { createWidgetsRoutes } from './widgets-api.js';
import {
  archiveMeta,
  builtinArchivePage,
  createArchives,
  type ArchivesOptions,
} from './archives.js';
import { buildMeta, filterMeta } from './meta.js';
import {
  builtinSearchPage,
  cleanQuery,
  runSearch,
  searchClientKey,
  type SearchableContent,
} from './search.js';
import { cleanSiteUrl, createFeedRoutes, type FeedRoutesOptions } from './feeds.js';
import type { Installer } from './installer.js';
import { securityHeaders, type SecurityHeadersOptions } from './security-headers.js';
import { createPageCacheMiddleware } from './page-cache.js';
import {
  applyPreviewHeaders,
  createPreviewLinkRoutes,
  resolvePreview,
  type DraftPreviewOptions,
} from './draft-preview.js';
import {
  backupThemeSettings,
  createThemeSettingsRoutes,
  type ThemeSettingsService,
} from './theme-settings.js';
import { createSettingsRoutes } from './settings-api.js';
import {
  createThemeAssetsHandler,
  renderTemplate,
  resolveThemeSettings,
  themeAssetsUrl,
} from './themes.js';
import { createUserRoutes } from './users-api.js';
import { createWebhookRoutes } from './webhooks.js';

declare module '@nodepress/core' {
  interface FilterMap {
    /** Final HTML of a front-end page, just before it is sent. */
    'render:html': { value: string; context: { path: string } };
  }
}

/** Build the HTTP app. Kept separate from `main.ts` so it can be tested without a port. */
/** Largest stylesheet a theme's `style` template may make; anything bigger is dropped. */
const MAX_THEME_CSS_BYTES = 64 * 1024;

export interface AppOptions {
  /** Enables `/api/v1/auth/*` (login, logout, me) and, with `apiTokens`, `/api/v1/tokens`. */
  auth?: AuthOptions;
  /**
   * Enables the front-end resolver: any other GET path is looked up as content (200),
   * redirected (301, e.g. after a slug change) or answered with a 404 page.
   */
  permalinks?: PermalinkService;
  /**
   * Enables `GET /search?q=`: visitors search published posts and pages (title, excerpt and body
   * text), drawn by the active theme's `search` template (then `index`). Results are paged, never
   * cached, marked `noindex`, and the query is capped at 100 characters. `/search` wins over a
   * content item with the same path.
   */
  search?: {
    content: SearchableContent;
    /** Results per page (default 10, at most 50). */
    perPage?: number;
    /** Content types searched (default `post` and `page`). */
    types?: string[];
    /** Searches allowed per client in the limiter's window (default: 30 a minute). */
    limiter?: RateLimiter;
    /** Trust `X-Forwarded-For` when naming the client (set behind a reverse proxy). */
    trustProxy?: boolean;
  };
  /**
   * Enables media uploads: `/api/v1/media` (needs `auth`) and public files at `/uploads/*`.
   */
  media?: {
    service: MediaService;
    storage: StorageAdapter;
    capabilities: Capabilities;
    /** Where files are served from when not `/uploads` (the `S3_PUBLIC_URL` setting). */
    publicUrl?: string;
  };
  /**
   * Enables the content REST API (needs `auth`): `/api/v1/content/:type`,
   * `/api/v1/content-types` and the OpenAPI document at `/api/v1/openapi.json`.
   *
   * Optional parts: `meta` stores and returns custom field values, `taxonomies` assigns and
   * returns terms, and `options` lets the `api_public_read` setting open published reads to
   * anonymous visitors.
   */
  content?: {
    service: ContentService;
    types: ContentTypeRegistry;
    capabilities: Capabilities;
    meta?: ContentMetaTableStore;
    taxonomies?: TaxonomyService;
    options?: OptionsService;
  };
  /**
   * Enables `/api/v1/users` (needs `auth`): list, create, edit and delete users, and set a new
   * password. Reading needs `list_users`, editing `edit_users`, deleting `delete_users`,
   * changing a role `promote_users`.
   */
  users?: {
    service: Pick<UsersService, 'list' | 'findById' | 'create' | 'update' | 'delete'>;
    capabilities: Capabilities;
    /** Ends a user's sessions after a password reset or a delete. */
    sessions?: { destroyAllForUser(userId: number): Promise<number> };
    /** Moves a deleted user's content to another user, or to nobody (`null`). */
    reassignContent?: (fromId: number, toId: number | null) => Promise<number>;
  };
  /**
   * Enables `/api/v1/settings` (needs `auth`): read and change the site settings,
   * `manage_options` only.
   */
  settings?: { service: Pick<SettingsService, 'getAll' | 'update'>; capabilities: Capabilities };
  /**
   * The web installer (`createInstaller`): while the site has no users, visitors are sent to
   * `/install`, a wizard that checks the database and creates the first administrator.
   */
  installer?: Installer;
  /** The name of the site, read when a page is drawn. Defaults to `np.config.siteName`. */
  siteName?: () => string;
  /**
   * The site's language (the `locale` setting), read when a page is drawn. It becomes
   * `<html lang dir>` of the admin app and `locale` / `dir` of theme templates. Default `en`.
   */
  locale?: () => string | Promise<string>;
  /**
   * Enables `/api/v1/menus` and `/api/v1/menu-locations` (needs `auth`): build navigation menus
   * and assign them to the active theme's menu locations, `edit_theme_options` only. With
   * `themes`, templates also receive the assigned menus as `menus`.
   */
  menus?: {
    service: Pick<
      MenuService,
      | 'list'
      | 'get'
      | 'create'
      | 'update'
      | 'delete'
      | 'getLocations'
      | 'setLocations'
      | 'forLocations'
    >;
    capabilities: Capabilities;
  };
  /**
   * Enables `/api/v1/widgets` (needs `auth`): place widgets in the active theme's widget areas,
   * `edit_theme_options` only. With `themes`, templates also receive the rendered widgets as
   * `widgets`.
   */
  widgets?: {
    service: Pick<WidgetService, 'types' | 'getAreas' | 'setAreas' | 'forAreas'>;
    capabilities: Capabilities;
  };
  /**
   * Enables `/api/v1/theme-settings` (needs `auth` and `themes`): the theme customizer's saved
   * values, `edit_theme_options` only. Signed-in users with that capability can also preview
   * unsaved values on any themed page with `?np_preview=<JSON of setting values>`.
   */
  themeSettings?: { service: ThemeSettingsService; capabilities: Capabilities };
  /**
   * Serves `/sitemap.xml` and `/feed.xml`. Needs `permalinks`. `siteUrl` is the public address
   * used in absolute links; without it the request's own origin is used.
   */
  feeds?: Omit<FeedRoutesOptions, 'permalinks' | 'archivePaths'>;
  /**
   * Enables category, tag, custom taxonomy (`/<taxonomy>/:slug`) and author (`/author/:id-or-name`)
   * archives, paged at `.../page/N`. Needs `permalinks`. Published items only, newest first; an
   * unknown term is a 404. Drawn by the theme's `taxonomy-{name}` → `taxonomy` → `archive` →
   * `index` (terms) or `author` → `archive` → `index` templates. Also lists the terms and authors
   * that have content in the sitemap and gives posts term and author links.
   */
  archives?: Omit<ArchivesOptions, 'permalinks'>;
  /**
   * Browser security headers sent on every response (Content-Security-Policy, nosniff, frame and
   * referrer policies, HSTS over HTTPS). On by default; see `securityHeaders` for the options.
   */
  security?: SecurityHeadersOptions;
  /**
   * A full-page cache for anonymous visitors (see `createPageCacheMiddleware`). The caller is
   * responsible for `cache.attach()`, which purges it when content or options change.
   */
  pageCache?: PageCache;
  /**
   * Enables `/api/v1/import/wordpress` (needs `auth`): import a WordPress export (WXR),
   * `manage_options` only. Saves the old-URL map as redirects when `redirects` is also enabled.
   */
  wordpressImport?: Omit<ImportRoutesOptions, 'redirects'>;
  /**
   * Enables `/api/v1/redirects` (needs `auth`): manage redirect rules and import them from CSV,
   * `manage_options` only. With `permalinks`, a request for a path that has a rule is redirected
   * before the 404 page (a content page at the same path still wins).
   */
  redirects?: RedirectsRoutesOptions;
  /**
   * Enables `/api/v1/health/details` (needs `auth`): the site health checks, `manage_options`
   * only. The public `/healthz` stays minimal.
   */
  health?: HealthRoutesOptions;
  /**
   * Enables `/api/v1/backup` (needs `auth`): export the site as JSON and import such a file,
   * `manage_options` only.
   */
  backup?: BackupRoutesOptions;
  /**
   * Enables `/api/v1/contact` (needs `auth` for the admin list): a public contact form endpoint
   * with spam protection, and the stored messages for `manage_options`.
   */
  contact?: ContactRoutesOptions;
  /**
   * Enables `/api/v1/privacy` (needs `auth`): export and erase the personal data stored about an
   * email address, the audit log of those requests and the contact retention setting,
   * `manage_options` only.
   */
  privacy?: PrivacyRoutesOptions;
  /** Enables `/api/v1/webhooks` (needs `auth`): manage webhooks, `manage_options` only. */
  webhooks?: { service: WebhookService; capabilities: Capabilities };
  /**
   * Enables `/api/v1/plugins` (needs `auth`): list, upload (.zip) and enable or disable plugin
   * packages; `manage_plugins` only. See `createPluginRoutes`.
   */
  plugins?: PluginRoutesOptions;
  /**
   * Enables the routes plugins add with `context.routes.add()` under `/api/v1/plugins/<name>/`
   * (needs `auth`). Each route says which capability its callers need, or that it is `public`.
   */
  pluginRoutes?: PluginRoutesApiOptions;
  /**
   * Enables `/api/v1/admin-extensions` (needs `auth`): the menu items, pages and settings
   * panels plugins add to the admin (`np.admin`). Each page needs the capability its plugin
   * chose; panel values are stored through the options service (`np.admin.useOptions()`).
   */
  adminExtensions?: { capabilities: Capabilities };
  /**
   * Draws content pages and the 404 page with the active theme's templates (the template
   * hierarchy picks the file) and serves theme files at `/themes/:name/assets/*`. Needs
   * `permalinks`. Without an active theme, or if a template fails, the built-in page is used.
   * `renderBody` turns a content item's blocks into HTML for the template's `html` prop.
   */
  themes?: {
    service: ThemeService;
    renderBody?: (
      content: Content,
      page?: { hasFeaturedImage?: boolean },
    ) => string | Promise<string>;
    /** Overrides for the theme's settings (see `resolveThemeSettings`); defaults come from `theme.json`. */
    settings?: () => Record<string, unknown> | Promise<Record<string, unknown>>;
    /** Site tagline shown by themes. */
    tagline?: () => string | Promise<string>;
    /** Latest published posts for the front page (newest first). */
    latestPosts?: () => Promise<Content[]>;
    /** Path or URL of an item's featured image (for `og:image`), if it has one. */
    featuredImage?: (content: Content) => Promise<string | undefined>;
    /** The same image with its sizes, for the template's `featuredImage` prop. */
    featuredImageProps?: (content: Content) => Promise<FeaturedImage | undefined>;
    /** An item's custom field values, handed to `meta:tags` filters as `context.fields`. */
    customFields?: (content: Content) => Promise<Record<string, unknown>>;
    /**
     * The public address of the site (for example `https://example.com`) used in canonical and
     * Open Graph URLs; without it, or one set in `feeds`, the request's own origin is used.
     */
    siteUrl?: string | undefined;
  };
  /** Serves the built admin app (`dir` = its `dist` folder) at `/admin`. */
  admin?: { dir: string };
  /**
   * Draft preview links (needs `auth`, `content` and `permalinks`): `POST
   * /api/v1/content/:type/:id/preview-link` and the signed `/np/preview/:type/:id` page.
   */
  draftPreview?: { secret: string; ttlSeconds?: number; now?: () => number };
}

export function createApp(np: NodePress, database: DatabaseHandle, options: AppOptions = {}): Hono {
  const app = new Hono();
  // Outermost, so cached pages and error answers get the headers too.
  app.use('*', securityHeaders(options.security));
  if (options.installer) {
    // Before the page cache, so a cached page never hides the wizard.
    app.use('*', options.installer.redirect);
    app.route('/', options.installer.routes);
  }
  if (options.pageCache) app.use('*', createPageCacheMiddleware(options.pageCache));

  const currentSiteName = (): string =>
    options.siteName?.() ?? String(np.config.siteName ?? 'NodePress');

  const previewOptions: DraftPreviewOptions | undefined =
    options.draftPreview && options.content && options.permalinks
      ? {
          content: options.content.service,
          types: options.content.types,
          capabilities: options.content.capabilities,
          ...options.draftPreview,
        }
      : undefined;

  const sessionAuth = options.auth ? createAuth(options.auth) : undefined;
  if (options.auth && sessionAuth) {
    const auth = sessionAuth;
    app.route('/api/v1/auth', auth.routes);
    if (options.auth.apiTokens) app.route('/api/v1/tokens', auth.tokenRoutes);
    if (options.content) {
      app.route(
        '/api/v1',
        createContentRoutes(auth, {
          content: options.content.service,
          types: options.content.types,
          capabilities: options.content.capabilities,
          hooks: np.hooks,
          ...(options.content.meta ? { meta: options.content.meta } : {}),
          ...(options.content.taxonomies ? { taxonomies: options.content.taxonomies } : {}),
          ...(options.content.options ? { options: options.content.options } : {}),
        }),
      );
    }
    if (previewOptions) app.route('/api/v1', createPreviewLinkRoutes(auth, previewOptions));
    if (options.content?.taxonomies) {
      app.route(
        '/api/v1/taxonomies',
        createTaxonomyRoutes(auth, {
          taxonomies: options.content.taxonomies,
          capabilities: options.content.capabilities,
        }),
      );
    }
    if (options.users) {
      app.route(
        '/api/v1/users',
        createUserRoutes(auth, {
          users: options.users.service,
          capabilities: options.users.capabilities,
          ...(options.users.sessions ? { sessions: options.users.sessions } : {}),
          // An administrator can reset another user's two-factor authentication.
          ...(options.auth?.twoFactor ? { twoFactor: options.auth.twoFactor.service } : {}),
          ...(options.users.reassignContent
            ? { reassignContent: options.users.reassignContent }
            : {}),
        }),
      );
    }
    if (options.settings) {
      app.route(
        '/api/v1/settings',
        createSettingsRoutes(auth, {
          settings: options.settings.service,
          capabilities: options.settings.capabilities,
        }),
      );
    }
    if (options.menus) {
      const menuRoutes = {
        menus: options.menus.service,
        capabilities: options.menus.capabilities,
        locations: () => options.themes?.service.active?.manifest.menus ?? {},
      };
      app.route('/api/v1/menus', createMenusRoutes(auth, menuRoutes));
      app.route('/api/v1/menu-locations', createMenuLocationsRoutes(auth, menuRoutes));
    }
    if (options.themeSettings && options.themes) {
      app.route(
        '/api/v1/theme-settings',
        createThemeSettingsRoutes(auth, {
          themes: options.themes.service,
          settings: options.themeSettings.service,
          capabilities: options.themeSettings.capabilities,
        }),
      );
    }
    if (options.widgets) {
      app.route(
        '/api/v1/widgets',
        createWidgetsRoutes(auth, {
          widgets: options.widgets.service,
          capabilities: options.widgets.capabilities,
          areas: () => options.themes?.service.active?.manifest.widgetAreas ?? {},
        }),
      );
    }
    if (options.adminExtensions) {
      app.route(
        '/api/v1/admin-extensions',
        createAdminExtensionsRoutes(auth, {
          registry: np.admin,
          capabilities: options.adminExtensions.capabilities,
        }),
      );
    }
    if (options.webhooks) {
      app.route(
        '/api/v1/webhooks',
        createWebhookRoutes(auth, {
          webhooks: options.webhooks.service,
          capabilities: options.webhooks.capabilities,
        }),
      );
    }
    if (options.wordpressImport) {
      app.route(
        '/api/v1/import',
        createImportRoutes(auth, {
          ...options.wordpressImport,
          ...(options.redirects ? { redirects: options.redirects.redirects } : {}),
        }),
      );
    }
    if (options.redirects) {
      app.route('/api/v1/redirects', createRedirectsRoutes(auth, options.redirects));
    }
    if (options.health) {
      app.route('/api/v1/health', createHealthRoutes(auth, np.hooks, options.health));
    }
    if (options.backup) {
      app.route(
        '/api/v1/backup',
        createBackupRoutes(auth, {
          // The locations and areas are the active theme's, unless the caller gave them.
          menuLocations: () => Object.keys(options.themes?.service.active?.manifest.menus ?? {}),
          widgetAreas: () =>
            Object.keys(options.themes?.service.active?.manifest.widgetAreas ?? {}),
          // The customizer values of the active theme go into the backup when both are enabled.
          ...(options.themeSettings && options.themes
            ? {
                themeSettings: backupThemeSettings(
                  options.themeSettings.service,
                  options.themes.service,
                ),
              }
            : {}),
          ...options.backup,
        }),
      );
    }
    if (options.privacy) {
      app.route('/api/v1/privacy', createPrivacyRoutes(auth, options.privacy));
    }
    if (options.contact) {
      app.route('/api/v1/contact', createContactRoutes(auth, options.contact));
      // The script of the contact form block (inline scripts are blocked by the default CSP).
      app.get('/np/contact-form.js', (c) => {
        c.header('Content-Type', 'text/javascript; charset=utf-8');
        c.header('Cache-Control', 'public, max-age=3600');
        return c.body(CONTACT_FORM_SCRIPT);
      });
    }
    // Routes added by plugins go before the management routes, which would otherwise ask every
    // caller for `manage_plugins`.
    if (options.pluginRoutes) {
      app.route('/api/v1/plugins', createPluginRouteDispatcher(auth, options.pluginRoutes));
    }
    if (options.plugins) app.route('/api/v1/plugins', createPluginRoutes(auth, options.plugins));
    if (options.media) {
      app.route(
        '/api/v1/media',
        createMediaRoutes(auth, {
          media: options.media.service,
          storage: options.media.storage,
          capabilities: options.media.capabilities,
          publicUrl: options.media.publicUrl,
        }),
      );
    }
  }
  if (options.media) app.get('/uploads/*', createUploadsHandler(options.media.storage));
  if (options.themes) {
    app.get('/themes/:name/assets/*', createThemeAssetsHandler(options.themes.service));
  }
  if (options.admin) {
    const admin = createAdminHandler({
      ...options.admin,
      ...(options.locale ? { locale: options.locale } : {}),
    });
    app.get('/admin', admin);
    app.get('/admin/*', admin);
  }

  app.get('/api/health', async (c) => {
    const dbOk = await database.ping();
    return c.json(
      {
        status: dbOk ? 'ok' : 'degraded',
        kernel: np.state,
        database: dbOk ? 'connected' : 'unreachable',
        plugins: np.plugins.list().map(({ name, status }) => ({ name, status })),
      },
      dbOk ? 200 : 503,
    );
  });

  const { permalinks, themes } = options;

  /** The page drawn by the active theme, or undefined to use the built-in page. */
  /**
   * Unsaved customizer values from `?np_preview=<JSON>`, only for a signed-in user who may edit
   * theme options; everyone else gets `undefined` and the normal page. Such pages are never cached.
   */
  async function previewOverrides(c: Context): Promise<Record<string, unknown> | undefined> {
    const raw = c.req.query('np_preview');
    if (raw === undefined || !sessionAuth || !options.themeSettings) return undefined;
    c.header('Cache-Control', 'no-store');
    c.header('X-Robots-Tag', 'noindex');
    if (raw.length > 4096) return undefined;
    const authContext = c as unknown as Context<AuthEnv>;
    await sessionAuth.loadSession(authContext, async () => {});
    const user = authContext.get('auth')?.user;
    if (!user || !(await options.themeSettings.capabilities.can(user, 'edit_theme_options'))) {
      return undefined;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : undefined;
    } catch {
      return undefined;
    }
  }

  /** The theme's saved settings with the defaults filled in, and unsaved customizer values on top. */
  async function currentThemeSettings(
    theme: Theme,
    preview?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return resolveThemeSettings(theme.manifest.settings, {
      ...(themes?.settings ? await themes.settings() : {}),
      ...preview,
    });
  }

  /** The CSS the active theme's `style` template makes from `settings` ('' when there is none). */
  async function themeStyle(settings: Record<string, unknown>): Promise<string> {
    const component = await themes?.service.named('style');
    const theme = themes?.service.active;
    if (!component || !theme) return '';
    try {
      const out = await component({
        siteName: '',
        path: '/',
        status: 200,
        settings,
        theme: {
          name: theme.manifest.name,
          version: theme.manifest.version,
          assetsUrl: themeAssetsUrl(theme.manifest.name),
        },
      });
      const css = typeof out === 'string' ? out : String(out ?? '');
      return css.length <= MAX_THEME_CSS_BYTES ? css : '';
    } catch (error) {
      np.logger.warn(`Theme style template failed: ${String(error)}`);
      return '';
    }
  }

  // The stylesheet made from the active theme's settings (`style` template). It is a file, not a
  // `<style>` tag, because the default Content-Security-Policy blocks inline styles. Unsaved
  // customizer values (`np_preview`) are only used for a user who may edit theme options.
  if (themes) {
    app.get('/np/theme.css', async (c) => {
      const preview = await previewOverrides(c);
      const theme = themes.service.active;
      const css = theme ? await themeStyle(await currentThemeSettings(theme, preview)) : '';
      c.header('Content-Type', 'text/css; charset=utf-8');
      if (c.req.query('np_preview') === undefined)
        c.header('Cache-Control', 'public, max-age=3600');
      return c.body(css);
    });
  }

  const archives =
    options.archives && permalinks
      ? createArchives({ ...options.archives, permalinks })
      : undefined;

  type PageRoute =
    | { kind: 'content'; content: Content }
    | { kind: 'not_found' }
    | { kind: 'front' }
    | { kind: 'search'; data: SearchPageData };

  async function buildPageMeta(
    route: PageRoute,
    path: string,
    siteName: string,
    status: 200 | 404,
    requestUrl: string,
    tagline: string,
    archive?: ArchivePageData,
  ): Promise<MetaTags> {
    const base =
      cleanSiteUrl(options.themes?.siteUrl ?? options.feeds?.siteUrl) ?? new URL(requestUrl).origin;
    const content = route.kind === 'content' ? route.content : undefined;
    const image =
      content && options.themes?.featuredImage
        ? await options.themes.featuredImage(content).catch(() => undefined)
        : undefined;
    let built = buildMeta({
      base,
      path,
      status,
      siteName,
      tagline,
      content,
      image,
      hasFeed: Boolean(options.feeds && permalinks),
    });
    if (archive) built = archiveMeta(built, archive, siteName);
    const fields =
      content && options.themes?.customFields
        ? await options.themes.customFields(content).catch(() => undefined)
        : undefined;
    const filtered = await filterMeta(np.hooks, built, { path, status, content, fields });
    if (route.kind !== 'search') return filtered;
    // Search pages are never worth indexing, whatever a plugin did to the tags: no canonical
    // address either, since every query is its own page.
    const meta: MetaTags = {
      ...filtered,
      og: { ...filtered.og, title: 'Search results' },
      robots: /noindex/i.test(filtered.robots ?? '') ? (filtered.robots ?? '') : 'noindex, follow',
    };
    delete meta.canonical;
    delete meta.og.url;
    return meta;
  }

  async function renderThemed(
    route: PageRoute,
    path: string,
    siteName: string,
    status: 200 | 404,
    requestUrl: string,
    preview?: Record<string, unknown>,
    // A term or author archive: `route` is then only a placeholder (`not_found`, status 200).
    archive?: { target: TemplateTarget; data: ArchivePageData },
  ): Promise<string | undefined> {
    if (!themes?.service.active) return undefined;
    const target: TemplateTarget =
      route.kind === 'content'
        ? { kind: 'single', type: route.content.type, slug: route.content.slug }
        : route.kind === 'front'
          ? { kind: 'front' }
          : route.kind === 'search'
            ? { kind: 'search' }
            : { kind: 'not_found' };
    try {
      const template = await themes.service.resolve(archive?.target ?? target);
      const theme = themes.service.active;
      if (!template || !theme) return undefined;
      let html: string | undefined;
      // Optional like the other extras: a failure shows the page without the image.
      const featuredImage =
        route.kind === 'content' && themes.featuredImageProps
          ? await themes.featuredImageProps(route.content).catch((error: unknown) => {
              np.logger.warn(`Featured image could not be read for ${path}: ${String(error)}`);
              return undefined;
            })
          : undefined;
      if (route.kind === 'content' && themes.renderBody) {
        html = await themes.renderBody(route.content, {
          hasFeaturedImage: featuredImage !== undefined,
        });
      } else if (route.kind === 'front') {
        html = String(
          await np.hooks.applyFilters('post:content', '<p>Welcome to your new site.</p>'),
        );
      }
      const posts =
        route.kind === 'front' && themes.latestPosts
          ? await Promise.all(
              (await themes.latestPosts()).map(async (content) => ({
                content,
                url: permalinks ? await permalinks.pathFor(content) : '/',
              })),
            )
          : undefined;
      const tagline = themes.tagline ? await themes.tagline() : '';
      // Term links and the byline of a single item; optional, `byline()` never throws.
      const byline =
        route.kind === 'content' && archives ? await archives.byline(route.content) : undefined;
      const settings = await currentThemeSettings(theme, preview);
      const css = await themeStyle(settings);
      const settingsCssUrl = css
        ? `/np/theme.css?v=${createHash('sha256').update(css).digest('hex').slice(0, 12)}${
            preview ? `&np_preview=${encodeURIComponent(JSON.stringify(preview))}` : ''
          }`
        : undefined;
      // Menus are optional: a failure here shows the page without them.
      const menus = options.menus
        ? await options.menus.service
            .forLocations(Object.keys(theme.manifest.menus))
            .catch((error: unknown) => {
              np.logger.warn(`Menus could not be loaded for ${path}: ${String(error)}`);
              return {};
            })
        : {};
      // Widgets are optional too: a failure here shows the page without them.
      const widgets = options.widgets
        ? await options.widgets.service
            .forAreas(Object.keys(theme.manifest.widgetAreas))
            .then((areas) =>
              Object.fromEntries(Object.entries(areas).filter(([, list]) => list.length > 0)),
            )
            .catch((error: unknown) => {
              np.logger.warn(`Widgets could not be loaded for ${path}: ${String(error)}`);
              return {};
            })
        : {};
      // The SEO tags are optional too: a failure here shows the page without them.
      const meta = await buildPageMeta(
        route,
        path,
        siteName,
        status,
        requestUrl,
        tagline,
        archive?.data,
      ).catch((error: unknown) => {
        np.logger.warn(`Meta tags could not be built for ${path}: ${String(error)}`);
        return undefined;
      });
      const { locale, dir } = await htmlLanguage(options.locale, np.logger);
      return await renderTemplate(template.component, {
        siteName,
        locale,
        dir,
        path,
        status,
        ...(meta ? { meta } : {}),
        ...(route.kind === 'content' ? { content: route.content } : {}),
        ...(route.kind === 'search' ? { search: route.data } : {}),
        ...(featuredImage ? { featuredImage } : {}),
        ...(html !== undefined ? { html } : {}),
        ...(posts ? { posts } : {}),
        ...(archive ? { archive: archive.data } : {}),
        ...(byline?.terms ? { terms: byline.terms } : {}),
        ...(byline?.author ? { author: byline.author } : {}),
        tagline,
        settings,
        ...(settingsCssUrl ? { settingsCssUrl } : {}),
        menus,
        widgets,
        theme: {
          name: theme.manifest.name,
          version: theme.manifest.version,
          assetsUrl: themeAssetsUrl(theme.manifest.name),
        },
      });
    } catch (error) {
      // A broken template must not take the page down.
      np.logger.warn(`Theme template failed for ${path}: ${String(error)}`);
      return undefined;
    }
  }

  if (options.feeds && permalinks) {
    app.route(
      '/',
      createFeedRoutes({
        ...options.feeds,
        permalinks,
        ...(archives ? { archivePaths: () => archives.sitemapPaths() } : {}),
      }),
    );
  }

  // Term and author archives. Registered before the content resolver; anything that is not an
  // archive (or an unknown custom-taxonomy term) falls through to it, and an unknown category,
  // tag or author falls through to its 404 page.
  if (archives) {
    app.get('*', async (c, next) => {
      const result = await archives.resolve(c.req.path).catch((error: unknown) => {
        np.logger.warn(`Archive could not be read for ${c.req.path}: ${String(error)}`);
        return { kind: 'none' as const };
      });
      if (result.kind !== 'archive') return next();
      const siteName = currentSiteName();
      const themed = await renderThemed(
        { kind: 'not_found' },
        c.req.path,
        siteName,
        200,
        c.req.url,
        await previewOverrides(c),
        { target: result.target, data: result.data },
      );
      const html = themed ?? builtinArchivePage(siteName, result.data);
      return c.html(await np.hooks.applyFilters('render:html', html, { path: c.req.path }));
    });
  }

  // The front page: drawn by the theme's `front` (or `index`) template; the built-in page below
  // is used when there is no active theme or its template fails.
  app.get('/', async (c) => {
    const siteName = currentSiteName();
    const themed = await renderThemed(
      { kind: 'front' },
      '/',
      siteName,
      200,
      c.req.url,
      await previewOverrides(c),
    );
    if (themed !== undefined) {
      return c.html(await np.hooks.applyFilters('render:html', themed, { path: c.req.path }));
    }
    const post = await np.hooks.applyFilters('post:content', '<p>Welcome to your new site.</p>');
    const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(siteName)}</title>
  </head>
  <body>
    <h1>${escapeHtml(siteName)}</h1>
    ${String(post)}
  </body>
</html>`;
    return c.html(await np.hooks.applyFilters('render:html', html, { path: c.req.path }));
  });

  // A draft or scheduled item on the real front end, for a holder of a signed link. Anything
  // wrong with the link falls through to the normal 404 below.
  if (previewOptions && permalinks) {
    app.get('/np/preview/:type/:id', async (c, next) => {
      const item = await resolvePreview(
        previewOptions,
        c.req.param('type'),
        c.req.param('id'),
        c.req.query('token'),
      );
      if (!item) return next();
      applyPreviewHeaders(c);
      const siteName = currentSiteName();
      const themed = await renderThemed(
        { kind: 'content', content: item },
        c.req.path,
        siteName,
        200,
        c.req.url,
      );
      if (themed !== undefined) {
        return c.html(await np.hooks.applyFilters('render:html', themed, { path: c.req.path }));
      }
      return c.html(
        `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow" />
    <title>${escapeHtml(item.title)} | ${escapeHtml(siteName)}</title>
  </head>
  <body>
    <h1>${escapeHtml(item.title)}</h1>
    ${item.excerpt ? `<p>${escapeHtml(item.excerpt)}</p>` : ''}
  </body>
</html>`,
      );
    });
  }

  // Front-end search. Registered before the content resolver so `/search` is always the search
  // page. Never cached (the page cache skips this path), `noindex` in the meta tags and headers.
  if (options.search) {
    const search = options.search;
    const limiter = search.limiter ?? new RateLimiter({ max: 30, windowMs: 60_000 });
    app.get('/search', async (c) => {
      c.header('Cache-Control', 'no-store');
      c.header('X-Robots-Tag', 'noindex, follow');
      const siteName = currentSiteName();
      if (cleanQuery(c.req.query('q')) !== '') {
        const key = `search:${searchClientKey(c, search.trustProxy ?? false)}`;
        const status = limiter.check(key);
        if (!status.allowed) {
          c.header('Retry-After', String(Math.max(1, Math.ceil(status.retryAfterMs / 1000))));
          return c.html(
            builtinSearchPage(siteName, undefined, 'Too many searches. Please wait a moment.'),
            429,
          );
        }
        // Every search counts, so the window caps how many one client can run.
        limiter.fail(key);
      }
      const data = await runSearch({
        content: search.content,
        hooks: np.hooks,
        urlFor: async (item) => (permalinks ? await permalinks.pathFor(item) : '/'),
        q: c.req.query('q'),
        page: c.req.query('page'),
        ...(search.perPage !== undefined ? { perPage: search.perPage } : {}),
        ...(search.types ? { types: search.types } : {}),
      });
      const themed = await renderThemed(
        { kind: 'search', data },
        '/search',
        siteName,
        200,
        c.req.url,
      );
      const html = themed ?? builtinSearchPage(siteName, data);
      return c.html(await np.hooks.applyFilters('render:html', html, { path: '/search' }));
    });
  }

  if (permalinks) {
    // Registered last so every API and system route above wins.
    app.get('*', async (c) => {
      const path = c.req.path;
      if (path === '/api' || path.startsWith('/api/')) return c.json({ error: 'not_found' }, 404);
      const route = await permalinks.resolve(path);
      if (route.kind === 'redirect') {
        const query = new URL(c.req.url).search;
        return c.redirect(route.to + query, route.status);
      }
      // The owner's redirect rules apply to paths that are not content (real pages win).
      if (route.kind === 'not_found' && options.redirects) {
        const rule = await options.redirects.redirects.match(path).catch((error: unknown) => {
          np.logger.warn(`Redirect rules could not be read for ${path}: ${String(error)}`);
          return undefined;
        });
        if (rule) return c.redirect(rule.to, rule.status);
      }
      const siteName = currentSiteName();
      const status = route.kind === 'content' ? (200 as const) : (404 as const);

      const themed = await renderThemed(
        route,
        path,
        siteName,
        status,
        c.req.url,
        await previewOverrides(c),
      );
      if (themed !== undefined) {
        return c.html(await np.hooks.applyFilters('render:html', themed, { path }), status);
      }

      // Built-in markup, used when there is no active theme or its template fails.
      const [title, heading] =
        route.kind === 'content'
          ? [route.content.title, route.content.title]
          : ['Page not found', 'Page not found'];
      const excerpt = route.kind === 'content' ? (route.content.excerpt ?? '') : '';
      const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(title)} | ${escapeHtml(siteName)}</title>
  </head>
  <body>
    <h1>${escapeHtml(heading)}</h1>
    ${excerpt ? `<p>${escapeHtml(excerpt)}</p>` : ''}
  </body>
</html>`;
      return c.html(await np.hooks.applyFilters('render:html', html, { path }), status);
    });
  }

  return app;
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!,
  );
}
