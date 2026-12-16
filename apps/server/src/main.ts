import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import {
  createApiTokensService,
  createArgon2Hasher,
  createCapabilities,
  createContentService,
  createContentTypeRegistry,
  createLocalStorage,
  createS3Storage,
  s3ConfigFromEnv,
  createMediaService,
  responsiveImage,
  createJobQueue,
  createNodePress,
  createOptionsService,
  createPermalinkService,
  createScheduledPublisher,
  createMenuService,
  createSettingsService,
  createSharpProcessor,
  createSessionsService,
  createTaxonomyService,
  createThemeService,
  createUsersService,
  discoverThemes,
  activateTheme,
  DEFAULT_THEME,
  createWebhookService,
  createRedirects,
  createContactForm,
  createPrivacyService,
  PRIVACY_RETENTION_JOB,
  RETENTION_OPTION,
  checkMailUrl,
  createPasswordResetService,
  createTwoFactorService,
  MIN_SERVER_SECRET_LENGTH,
  isEmailAddress,
  isLogMailAdapter,
  createDiskPageCache,
  createMemoryPageCache,
  createPageCache,
  createWidgetService,
  cleanIncomingFolders,
  loadPluginPackages,
  PluginStateService,
} from '@nodepress/core';
import {
  createApiTokensStore,
  createContentMetaStore,
  createContentStore,
  createDatabase,
  createJobsStore,
  migrationStatus,
  createMediaStore,
  createOptionsStore,
  createPasswordResetsStore,
  createTwoFactorStore,
  createContactSubmissionsStore,
  createPrivacyAuditStore,
  createPluginsStore,
  createSessionsStore,
  createSlugRedirectsStore,
  createParameterizedRunner,
  createSqlRunner,
  createTaxonomyStore,
  createUsersStore,
} from '@nodepress/db';
import helloPlugin from '@nodepress/plugin-hello';
import seoPlugin from '@nodepress/plugin-seo';
import { createApp } from './app.js';
import { createArchives } from './archives.js';
import { registerBuiltInDatabasePlugins } from './builtin-plugins.js';
import { createBodyRenderer } from './body.js';
import { cleanSiteUrl } from './feeds.js';
import { createInstaller, type Installer } from './installer.js';
import { createMailFromEnv } from './mail-setup.js';
import { buildHealthChecks, recordMailResults } from './health-checks.js';
import { exportStatic, formatReport } from './static-export.js';
import { collectStaticPaths } from './static-paths.js';
import { ThemeSettingsService } from './theme-settings.js';

const port = Number(process.env.PORT ?? 3000);

// `nodepress build --static` sets this: write the site to that folder and exit instead of serving.
// No port is opened, no background jobs run and no page cache or installer is used.
const staticOut = process.env.NODEPRESS_STATIC_OUT;
if (staticOut && !cleanSiteUrl(process.env.SITE_URL)) {
  console.error('A static export needs SITE_URL, the public address of the finished site.');
  process.exit(1);
}

// DATABASE_URL picks the dialect: file:… / libsql://… (SQLite) or postgres://… (PostgreSQL).
const database = createDatabase({
  url: process.env.DATABASE_URL ?? 'file:./nodepress.db',
  ...(process.env.DATABASE_AUTH_TOKEN ? { authToken: process.env.DATABASE_AUTH_TOKEN } : {}),
});

const np = createNodePress({
  config: { siteName: process.env.SITE_NAME ?? 'My NodePress Site' },
  plugins: [helloPlugin, seoPlugin],
});

try {
  await database.migrate();
} catch (error) {
  np.logger.warn(error instanceof Error ? error.message : String(error));
}

// The job queue must exist before plugins activate so they can register jobs in setup().
const jobs = createJobQueue({
  store: createJobsStore(database),
  hooks: np.hooks,
  logger: np.logger.child('jobs'),
});
np.plugins.useJobs(jobs);

// Installed plugin packages (PLUGINS_DIR, default ./plugins-installed) that the site owner turned
// on are registered before boot, so they activate together with the built-in plugins. The options
// service is created here because migrations record what they applied in it.
const options = createOptionsService({ store: createOptionsStore(database), hooks: np.hooks });
const pluginsDir =
  process.env.PLUGINS_DIR ?? fileURLToPath(new URL('../../../plugins-installed', import.meta.url));
const pluginState = new PluginStateService(createPluginsStore(database));
// Plugins that declare the `database` permission get parameterized queries on their own tables.
np.plugins.useDatabase(createParameterizedRunner(database));
// Built-in plugins with their own tables (analytics) migrate first and register only on success.
await registerBuiltInDatabasePlugins({
  plugins: np.plugins,
  runner: createSqlRunner(database),
  options,
  logger: np.logger.child('plugins'),
});
let loadedPackages: string[] = [];
try {
  await cleanIncomingFolders(pluginsDir);
  const loaded = await loadPluginPackages({
    dir: pluginsDir,
    state: pluginState,
    plugins: np.plugins,
    options,
    runner: createSqlRunner(database),
    logger: np.logger.child('plugins'),
  });
  loadedPackages = loaded.registered;
} catch (error) {
  np.logger.error(
    `Plugin packages were not loaded: ${error instanceof Error ? error.message : String(error)}`,
  );
}

await np.boot();

const users = createUsersService({
  store: createUsersStore(database),
  hooks: np.hooks,
  hasher: createArgon2Hasher(),
});
const sessions = createSessionsService({
  store: createSessionsStore(database),
  users,
  hooks: np.hooks,
});

const apiTokens = createApiTokensService({
  store: createApiTokensStore(database),
  users,
  hooks: np.hooks,
});

// Plugin settings pages save their values through the options service.
np.admin.useOptions(options);
const contentStore = createContentStore(database);
const permalinks = createPermalinkService({
  store: contentStore,
  redirects: createSlugRedirectsStore(database),
  options,
  hooks: np.hooks,
  logger: np.logger,
});
// Remembers old slugs whenever content is saved with a new one through the content API.
permalinks.attach();

// Scheduled posts publish themselves when their time comes.
const content = createContentService({
  store: contentStore,
  hooks: np.hooks,
  logger: np.logger.child('content'),
});
// Plugins add content types through a filter; pick them up now that they are activated.
const contentTypes = createContentTypeRegistry({
  hooks: np.hooks,
  logger: np.logger.child('content-types'),
});
await contentTypes.refresh();
// Taxonomies work the same way: built-in `category` and `tag`, plus whatever plugins add.
const taxonomies = createTaxonomyService({
  store: createTaxonomyStore(database),
  hooks: np.hooks,
  logger: np.logger.child('taxonomies'),
});
await taxonomies.refresh();
const scheduledPublisher = createScheduledPublisher({
  content,
  jobs,
  hooks: np.hooks,
  logger: np.logger.child('scheduled-publishing'),
});
scheduledPublisher.attach();
// Webhooks sign each call with a secret derived from WEBHOOK_SIGNING_KEY (32+ characters, kept
// out of the database). Without it the feature stays off rather than storing secrets.
let webhooks: ReturnType<typeof createWebhookService> | undefined;
if (process.env.WEBHOOK_SIGNING_KEY) {
  webhooks = createWebhookService({
    options,
    jobs,
    hooks: np.hooks,
    signingKey: process.env.WEBHOOK_SIGNING_KEY,
    logger: np.logger.child('webhooks'),
    // Only for local development against a receiver on this machine or LAN.
    allowPrivateNetworks: process.env.WEBHOOK_ALLOW_PRIVATE === 'true',
  });
  webhooks.attach();
} else {
  np.logger.info('Webhooks are off: set WEBHOOK_SIGNING_KEY (32+ characters) to enable them.');
}
// Catch scheduled posts that came due while the site was down, then start the runner.
await scheduledPublisher.sweep().catch((error) => np.logger.warn(String(error)));
if (!staticOut) jobs.start();
const jobPurgeTimer = setInterval(
  () => void jobs.purgeDone().catch((error) => np.logger.warn(String(error))),
  60 * 60 * 1000,
);
jobPurgeTimer.unref();

// Expired sessions are rejected on use; this just keeps the table small.
const purgeTimer = setInterval(
  () => void sessions.purgeExpired().catch((error) => np.logger.warn(String(error))),
  60 * 60 * 1000,
);
purgeTimer.unref();

// Uploaded files live on local disk (MEDIA_DIR moves them; mount a volume there in Docker), or
// in an S3-compatible bucket with MEDIA_STORAGE=s3 (see docs/features/s3-storage.md).
const mediaStorageKind = process.env.MEDIA_STORAGE?.trim() || 'local';
if (mediaStorageKind !== 'local' && mediaStorageKind !== 's3')
  throw new Error('MEDIA_STORAGE must be "local" or "s3"');
const s3 = mediaStorageKind === 's3' ? s3ConfigFromEnv(process.env) : undefined;
const mediaStorage = s3
  ? createS3Storage(s3.options)
  : createLocalStorage(process.env.MEDIA_DIR ?? './media');
const media = createMediaService({
  store: createMediaStore(database),
  storage: mediaStorage,
  processor: createSharpProcessor(),
  hooks: np.hooks,
  logger: np.logger.child('media'),
  ...(process.env.MAX_UPLOAD_BYTES ? { maxBytes: Number(process.env.MAX_UPLOAD_BYTES) } : {}),
});

// Optional first administrator for development and CI (the installer in Phase 5 replaces this).
// Only used while the site has no users; the password is hashed like any other.
if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD && (await users.list()).length === 0) {
  await users.create({
    email: process.env.ADMIN_EMAIL,
    password: process.env.ADMIN_PASSWORD,
    displayName: 'Administrator',
    role: 'administrator',
  });
  np.logger.info(`Created administrator ${process.env.ADMIN_EMAIL}`);
}

// The built admin app is served at /admin; ADMIN_DIR overrides where it is looked up.
const adminDir =
  process.env.ADMIN_DIR ?? fileURLToPath(new URL('../../admin/dist', import.meta.url));
const admin = existsSync(adminDir) ? { dir: adminDir } : undefined;
if (!admin) np.logger.info('Admin app not built (run `pnpm build`); /admin is disabled.');

// Themes live in ./themes (THEMES_DIR moves them); THEME picks the active one. A missing or broken
// theme is logged and the built-in pages are used, so the site stays up.
const themes = createThemeService({ hooks: np.hooks, logger: np.logger.child('themes') });
const themesDir =
  process.env.THEMES_DIR ?? fileURLToPath(new URL('../../../themes', import.meta.url));
const found = await discoverThemes(themesDir);
for (const { dir, message } of found.errors) np.logger.warn(`Theme "${dir}" skipped: ${message}`);
themes.register(found.themes);
const themeName = process.env.THEME ?? DEFAULT_THEME;
const activeTheme = activateTheme(themes, themeName, found.errors);
if (activeTheme === themeName) {
  np.logger.info(`Active theme: ${themeName}`);
} else if (activeTheme) {
  np.logger.warn(`Theme "${themeName}" could not be used; using "${activeTheme}" instead.`);
} else {
  np.logger.warn(`Theme "${themeName}" is not installed; using the built-in pages.`);
}

// Interim theme settings (the admin customizer comes later): THEME_SETTINGS='{"layout":"business"}'.
// Each key is checked against the theme's `settings` schema, so a bad value falls back to its default.
function readThemeSettings(): Record<string, unknown> {
  const raw = process.env.THEME_SETTINGS;
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through to the warning
  }
  np.logger.warn('THEME_SETTINGS is not a JSON object; using the theme defaults.');
  return {};
}
const themeSettings = readThemeSettings();
const themeSettingsService = new ThemeSettingsService(options);

const capabilities = createCapabilities(np.hooks);
const menuService = createMenuService({ options });
// Widgets: built-in text, menu and recent-posts types plus whatever plugins registered.
const widgetService = createWidgetService({
  options,
  hooks: np.hooks,
  logger: np.logger.child('widgets'),
  getMenu: (id) => menuService.get(id),
  recentPosts: async (limit) =>
    Promise.all(
      (
        await content.list({
          type: 'post',
          status: 'published',
          orderBy: 'publishedAt',
          direction: 'desc',
          limit,
        })
      ).map(async (post) => ({ title: post.title, url: await permalinks.pathFor(post) })),
    ),
});
await widgetService.refresh();
// Anonymous page views are cached. PAGE_CACHE=off turns it off, PAGE_CACHE_DIR keeps pages on disk
// instead of in memory, PAGE_CACHE_TTL_SECONDS sets how long a page may be served (default 600).
// Saving content or changing an option empties the cache.
const pageCacheTtl = Number(process.env.PAGE_CACHE_TTL_SECONDS ?? 600) * 1000;
const pageCache =
  staticOut || process.env.PAGE_CACHE === 'off'
    ? undefined
    : createPageCache({
        adapter: process.env.PAGE_CACHE_DIR
          ? createDiskPageCache({ dir: process.env.PAGE_CACHE_DIR, ttlMs: pageCacheTtl })
          : createMemoryPageCache({ ttlMs: pageCacheTtl }),
        hooks: np.hooks,
        logger: np.logger.child('page-cache'),
      });
pageCache?.attach();
const contentMeta = createContentMetaStore(database);
const redirects = createRedirects({ options });
const settingsService = createSettingsService({
  options,
  isPublishedPage: async (id) => {
    const page = await content.get(id);
    return page?.type === 'page' && page.status === 'published';
  },
});
// The site name: SITE_NAME wins; otherwise the name chosen in the installer or the settings.
let siteName =
  process.env.SITE_NAME ?? ((await options.get('site_title', '')) || String(np.config.siteName));
// The web installer is on while the site has no users (after ADMIN_EMAIL/ADMIN_PASSWORD, if set).
// Its setup code is printed here, so only someone who can read the log (or who set INSTALL_CODE)
// can create the first administrator.
let installer: Installer | undefined;
if (!staticOut && (await users.list()).length === 0) {
  const envCode = process.env.INSTALL_CODE;
  if (envCode !== undefined && envCode.length < 8) {
    np.logger.warn('INSTALL_CODE must be at least 8 characters; a random code is used instead.');
  }
  const installCode = envCode && envCode.length >= 8 ? envCode : randomBytes(6).toString('hex');
  installer = createInstaller({
    users,
    settings: settingsService,
    dialect: database.dialect,
    code: installCode,
    onInstalled: (info) => {
      siteName = info.siteName;
    },
    logger: np.logger.child('install'),
  });
  np.logger.info(
    `Setup is waiting: open /install on this site (port ${port}) and enter the setup code ` +
      (envCode && envCode.length >= 8 ? 'from INSTALL_CODE.' : installCode),
  );
}
// Contact form: CONTACT_TO is where messages are emailed (through MAIL_URL and MAIL_FROM; without
// them they are only logged and kept). CONTACT_SECRET signs the form tokens; without it a random one is used,
// which only means a form loaded before a restart must be loaded again.
const contactTo = process.env.CONTACT_TO;
if (contactTo && !isEmailAddress(contactTo)) {
  np.logger.warn('CONTACT_TO is not a plain email address; contact messages will not be emailed.');
}
const mail = await createMailFromEnv(process.env, np.logger.child('mail'));
// The mail adapter remembers whether its last send worked, for the Site health screen. `mail`
// stays the original adapter because isLogMailAdapter() recognises it by identity.
const mailRecorder = recordMailResults(mail);
const contact = createContactForm({
  store: createContactSubmissionsStore(database),
  secret: process.env.CONTACT_SECRET || randomBytes(32).toString('hex'),
  to: contactTo && isEmailAddress(contactTo) ? contactTo : undefined,
  mail: mailRecorder.adapter,
  logger: np.logger.child('contact'),
});
// Personal data tools (docs/features/privacy-tools.md): export and erase by email address, and a
// daily job that deletes contact messages older than the `contact_retention_days` option.
const contactStore = createContactSubmissionsStore(database);
const privacy = createPrivacyService({
  users: {
    findByEmail: (email) => users.findByEmail(email),
    anonymise: (id) => users.anonymise(id),
  },
  content: {
    async listByAuthor(userId) {
      const items = [];
      for (let offset = 0; ; offset += 200) {
        const page = await contentStore.list({ authorId: userId, limit: 200, offset });
        items.push(...page);
        if (page.length < 200) return items;
      }
    },
    detachAuthor: (userId) => contentStore.reassignAuthor(userId, null),
  },
  tokens: {
    list: (userId) => apiTokens.list(userId),
    revokeAll: (userId) => apiTokens.revokeAllForUser(userId),
  },
  sessions,
  contact: {
    findByEmail: (email) => contactStore.listByEmail(email),
    deleteByEmail: (email) => contactStore.deleteByEmail(email),
    deleteOlderThan: (before) => contactStore.deleteOlderThan(before),
  },
  audit: createPrivacyAuditStore(database),
  notify: (entry) => np.hooks.doAction('privacy:action', entry),
});
jobs.registerJob({
  type: PRIVACY_RETENTION_JOB,
  handler: async () => {
    await privacy.runRetention(await options.get(RETENTION_OPTION, 0));
  },
});
if (!staticOut) {
  void jobs.enqueue(PRIVACY_RETENTION_JOB).catch((error) => np.logger.warn(String(error)));
}
const retentionTimer = setInterval(
  () => void jobs.enqueue(PRIVACY_RETENTION_JOB).catch((error) => np.logger.warn(String(error))),
  24 * 60 * 60 * 1000,
);
retentionTimer.unref();
const resetBaseUrl = cleanSiteUrl(process.env.SITE_URL);
const passwordReset =
  resetBaseUrl && !isLogMailAdapter(mail)
    ? createPasswordResetService({
        store: createPasswordResetsStore(database),
        users,
        hooks: np.hooks,
        mail: mailRecorder.adapter,
        baseUrl: resetBaseUrl,
        destroySessions: (userId) => sessions.destroyAllForUser(userId),
        siteName: () => siteName,
        logger: np.logger.child('password-reset'),
      })
    : undefined;
if (!passwordReset) {
  np.logger.info(
    'Password reset by email is off: it needs MAIL_URL, MAIL_FROM and SITE_URL (the public address of the site).',
  );
}

// Two-factor authentication encrypts its secrets with keys derived from SERVER_SECRET; without a
// long enough one the feature stays off rather than storing secrets weakly.
const serverSecret = process.env.SERVER_SECRET;
const twoFactor =
  serverSecret && serverSecret.length >= MIN_SERVER_SECRET_LENGTH
    ? createTwoFactorService({
        store: createTwoFactorStore(database),
        hooks: np.hooks,
        serverSecret,
        issuer: () => siteName,
      })
    : undefined;
if (!twoFactor) {
  np.logger.info(
    `Two-factor authentication is off: set SERVER_SECRET (${MIN_SERVER_SECRET_LENGTH}+ random characters) to enable it.`,
  );
}

const archiveOptions = {
  content,
  taxonomies,
  users,
  authorArchives: async () => (await options.get('author_archives', true)) !== false,
  perPage: async () => {
    const value = await options.get('posts_per_page', 10);
    return typeof value === 'number' ? value : 10;
  },
};

// Security headers are on by default. CONTENT_SECURITY_POLICY replaces the default policy ("off"
// sends none, for a reverse proxy that sets its own); HSTS=off never sends Strict-Transport-Security.
const cspSetting = process.env.CONTENT_SECURITY_POLICY;
const app = createApp(np, database, {
  ...(installer ? { installer } : {}),
  siteName: () => siteName,
  locale: () => options.get('locale', 'en'),
  security: {
    ...(cspSetting === 'off' ? { csp: false as const } : cspSetting ? { csp: cspSetting } : {}),
    ...(process.env.HSTS === 'off' ? { hsts: false as const } : {}),
    trustProxy: process.env.TRUST_PROXY === 'true',
  },
  ...(admin ? { admin } : {}),
  ...(pageCache ? { pageCache } : {}),
  // SITE_URL (for example https://example.com) is used for absolute links in the sitemap and feed.
  feeds: {
    content,
    siteName: () => siteName,
    tagline: () => options.get('tagline', ''),
    siteUrl: process.env.SITE_URL,
  },
  permalinks,
  // Category, tag, custom taxonomy and author archives (author ones can be switched off by the
  // `author_archives` setting); also listed in the sitemap.
  archives: archiveOptions,
  search: {
    content,
    trustProxy: process.env.TRUST_PROXY === 'true',
  },
  themes: {
    service: themes,
    // Saved customizer values win over THEME_SETTINGS, which only sets starting values.
    settings: async () => ({
      ...themeSettings,
      ...(themes.active
        ? await themeSettingsService.saved(
            themes.active.manifest.name,
            themes.active.manifest.settings,
          )
        : {}),
    }),
    renderBody: createBodyRenderer({
      hooks: np.hooks,
      logger: np.logger.child('render'),
      media: { service: media, publicUrl: s3?.publicUrl, siteUrl: process.env.SITE_URL },
    }),
    tagline: () => options.get('tagline', ''),
    siteUrl: process.env.SITE_URL,
    // The featured image (the id of a media item, kept as a custom field) becomes `og:image`.
    customFields: (item) => contentMeta.getMeta(item.id),
    featuredImage: async (item) => {
      const id = (await contentMeta.getMeta(item.id)).featured_image;
      if (typeof id !== 'number') return undefined;
      const image = await media.get(id);
      return image ? `/${image.path}` : undefined;
    },
    featuredImageProps: async (item) => {
      const id = (await contentMeta.getMeta(item.id)).featured_image;
      if (typeof id !== 'number') return undefined;
      const stored = await media.get(id);
      const image = stored && responsiveImage(stored, s3?.publicUrl);
      return stored && image ? { ...image, alt: stored.alt } : undefined;
    },
    latestPosts: () =>
      content.list({
        type: 'post',
        status: 'published',
        orderBy: 'publishedAt',
        direction: 'desc',
        limit: 10,
      }),
  },
  adminExtensions: { capabilities },
  draftPreview: {
    // PREVIEW_SECRET (32+ characters) keeps preview links valid across restarts; without it a random
    // secret is used and links made before a restart stop working.
    secret:
      process.env.PREVIEW_SECRET && process.env.PREVIEW_SECRET.length >= 32
        ? process.env.PREVIEW_SECRET
        : randomBytes(32).toString('hex'),
  },
  content: {
    service: content,
    types: contentTypes,
    capabilities,
    meta: contentMeta,
    taxonomies,
    options,
  },
  media: {
    service: media,
    storage: mediaStorage,
    capabilities,
    ...(s3?.publicUrl ? { publicUrl: s3.publicUrl } : {}),
  },
  users: {
    service: users,
    capabilities,
    sessions,
    reassignContent: (fromId, toId) => contentStore.reassignAuthor(fromId, toId),
  },
  settings: { service: settingsService, capabilities },
  backup: {
    content,
    taxonomies,
    settings: settingsService,
    meta: contentMeta,
    menus: menuService,
    widgets: widgetService,
    redirects,
    users,
    media: { service: media, storage: mediaStorage },
    options,
    capabilities,
    logger: np.logger.child('backup'),
  },
  menus: { service: menuService, capabilities },
  widgets: { service: widgetService, capabilities },
  themeSettings: { service: themeSettingsService, capabilities },
  ...(webhooks ? { webhooks: { service: webhooks, capabilities } } : {}),
  pluginRoutes: {
    registry: np.plugins.routes,
    capabilities,
    logger: np.logger.child('plugin-routes'),
    trustProxy: process.env.TRUST_PROXY === 'true',
  },
  plugins: {
    dir: pluginsDir,
    state: pluginState,
    capabilities,
    running: () => np.plugins.list(),
    loaded: () => loadedPackages,
  },
  redirects: { redirects, capabilities },
  health: {
    capabilities,
    logger: np.logger.child('health'),
    secrets: () =>
      [
        process.env.CONTACT_SECRET,
        process.env.MAIL_URL,
        process.env.DATABASE_URL,
        process.env.DATABASE_AUTH_TOKEN,
        process.env.S3_SECRET_ACCESS_KEY,
        process.env.S3_ACCESS_KEY_ID,
        process.env.ADMIN_PASSWORD,
      ].filter((value): value is string => typeof value === 'string' && value.length > 0),
    checks: () =>
      buildHealthChecks({
        database: { ping: () => database.ping(), migrations: () => migrationStatus(database) },
        jobs: createJobsStore(database),
        mail: {
          configured:
            Boolean(process.env.MAIL_URL) &&
            !checkMailUrl(process.env.MAIL_URL ?? '') &&
            isEmailAddress(process.env.MAIL_FROM ?? ''),
          last: mailRecorder.last,
        },
        media: {
          kind: s3 ? 's3' : 'local',
          // A harmless read of a key that does not exist (S3), or a write that is deleted again.
          probe: async () => {
            const key = `health-probe-${randomBytes(6).toString('hex')}.txt`;
            if (s3) {
              await mediaStorage.get(key);
            } else {
              await mediaStorage.put(key, new Uint8Array([111, 107]), 'text/plain');
              await mediaStorage.delete(key);
            }
          },
        },
        ...(s3
          ? {}
          : {
              disk: {
                free: async () => {
                  const stats = await statfs(process.env.MEDIA_DIR ?? './media');
                  return {
                    freeBytes: Number(stats.bavail) * Number(stats.bsize),
                    totalBytes: Number(stats.blocks) * Number(stats.bsize),
                  };
                },
              },
            }),
        plugins: () => np.plugins.list(),
        siteUrl: process.env.SITE_URL,
        secret: process.env.CONTACT_SECRET,
        pageCache: !pageCache ? 'off' : process.env.PAGE_CACHE_DIR ? 'disk' : 'memory',
      }),
  },
  wordpressImport: {
    content,
    taxonomies,
    permalinks,
    meta: contentMeta,
    users,
    capabilities,
    media: { service: media },
    logger: np.logger.child('import'),
  },
  contact: { contact, capabilities, trustProxy: process.env.TRUST_PROXY === 'true' },
  privacy: { privacy, options, capabilities },
  auth: {
    users,
    sessions,
    apiTokens,
    // "Forgot password" needs real email and a fixed public address for the link (never taken
    // from the request, whose Host header an attacker controls).
    ...(passwordReset ? { passwordReset: { service: passwordReset } } : {}),
    // The setting `require_2fa_for_admins` makes administrators set up TOTP before using the admin.
    ...(twoFactor
      ? {
          twoFactor: {
            service: twoFactor,
            requireForAdmins: async () =>
              (await options.get('require_2fa_for_admins', false)) === true,
          },
        }
      : {}),
    // Cookies are Secure by default; set COOKIE_SECURE=false only for plain-HTTP local development.
    secureCookies: process.env.COOKIE_SECURE !== 'false',
    trustProxy: process.env.TRUST_PROXY === 'true',
  },
});

if (staticOut) {
  let exitCode = 1;
  try {
    const seeds = await collectStaticPaths({
      content,
      types: contentTypes.list().map((type) => type.name),
      permalinks,
      archives: createArchives({ ...archiveOptions, permalinks }),
    });
    const report = await exportStatic({
      fetch: (request) => app.fetch(request),
      siteUrl: process.env.SITE_URL!,
      outDir: staticOut,
      ...seeds,
    });
    for (const line of formatReport(report, staticOut)) console.log(line);
    exitCode = report.failed.length > 0 ? 1 : 0;
  } catch (error) {
    console.error(
      `Static export failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  await np.shutdown();
  await database.close();
  process.exit(exitCode);
}

const server = serve({ fetch: app.fetch, port }, (info) => {
  np.logger.info(`Listening on http://localhost:${info.port}`);
});

async function stop(signal: string) {
  np.logger.info(`Received ${signal}, shutting down…`);
  clearInterval(purgeTimer);
  clearInterval(jobPurgeTimer);
  clearInterval(retentionTimer);
  await jobs.stop();
  server.close();
  await np.shutdown();
  await database.close();
  process.exit(0);
}

process.once('SIGINT', () => void stop('SIGINT'));
process.once('SIGTERM', () => void stop('SIGTERM'));
