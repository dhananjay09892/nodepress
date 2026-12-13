import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HookRegistry } from './hooks.js';
import {
  ThemeService,
  activateTheme,
  discoverThemes,
  parseThemeManifest,
  type TemplateTarget,
} from './themes.js';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'np-child-themes-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function makeTheme(
  name: string,
  extra: Record<string, unknown> = {},
  templates: string[] = [],
): Promise<void> {
  const dir = join(root, name);
  await mkdir(join(dir, 'templates'), { recursive: true });
  await writeFile(join(dir, 'theme.json'), JSON.stringify({ name, version: '1.0.0', ...extra }));
  for (const file of templates) await writeFile(join(dir, 'templates', `${file}.js`), '');
}

/** A service whose templates render as `<theme>/<template>`; `broken` ones fail to load. */
async function boot(active: string, broken: string[] = []) {
  const found = await discoverThemes(root);
  const service = new ThemeService({
    hooks: new HookRegistry(),
    importer: async (file) => {
      const id = file
        .slice(root.length + 1)
        .replace(/\/templates\/|\.js$/g, (m) => (m === '.js' ? '' : '/'));
      if (broken.includes(id)) throw new Error('boom');
      return { default: () => id };
    },
  });
  service.register(found.themes);
  service.activate(active);
  return { service, ...found };
}

async function render(service: ThemeService, target: TemplateTarget): Promise<unknown> {
  return (await service.resolve(target))?.component({} as never);
}

const post: TemplateTarget = { kind: 'single', type: 'post', slug: 'hello' };

describe('theme.json parent', () => {
  it('is optional and must be a theme name', () => {
    const base = { name: 'kid', version: '1.0.0' };
    expect(parseThemeManifest({ ...base, parent: 'base' }).parent).toBe('base');
    expect(parseThemeManifest(base)).not.toHaveProperty('parent');
    expect(() => parseThemeManifest({ ...base, parent: '../base' })).toThrow(/"parent"/);
    expect(() => parseThemeManifest({ ...base, parent: 3 })).toThrow(/"parent"/);
  });
});

describe('child themes', () => {
  it('overrides single templates and falls back to the parent through the hierarchy', async () => {
    await makeTheme('base', {}, ['index', 'single', 'single-post', '404']);
    await makeTheme('kid', { parent: 'base' }, ['single', '404']);
    const { service } = await boot('kid');
    // The parent's more specific template wins over the child's less specific one.
    expect(await render(service, post)).toBe('base/single-post');
    expect(await render(service, { kind: 'not_found' })).toBe('kid/404');
    expect(await render(service, { kind: 'author' })).toBe('base/index');
  });

  it('follows more than one level of parents', async () => {
    await makeTheme('base', {}, ['index', 'style']);
    await makeTheme('middle', { parent: 'base' }, ['single']);
    await makeTheme('kid', { parent: 'middle' });
    const { service, errors } = await boot('kid');
    expect(errors).toEqual([]);
    expect(await render(service, post)).toBe('middle/single');
    expect((await service.named('style'))?.({} as never)).toBe('base/style');
  });

  it("uses the parent's template when the child's one cannot be loaded", async () => {
    await makeTheme('base', {}, ['single']);
    await makeTheme('kid', { parent: 'base' }, ['single']);
    const { service } = await boot('kid', ['kid/single']);
    expect(await render(service, post)).toBe('base/single');
  });

  it('merges settings, menus, widget areas and features, the child winning', async () => {
    await makeTheme('base', {
      supports: ['menus'],
      settings: {
        accent: { type: 'color', label: 'Accent', default: '#111111' },
        layout: { type: 'select', options: ['blog', 'business'], default: 'blog' },
      },
      menus: { primary: 'Primary', footer: 'Footer' },
      widgetAreas: { sidebar: 'Sidebar' },
    });
    await makeTheme('kid', {
      parent: 'base',
      supports: ['dark-mode'],
      settings: { accent: { default: '#222222' }, motto: { type: 'string', default: 'hi' } },
      menus: { footer: 'Small print' },
    });
    const { service } = await boot('kid');
    const manifest = service.active!.manifest;
    expect(manifest.name).toBe('kid');
    expect(manifest.settings).toEqual({
      accent: { type: 'color', label: 'Accent', default: '#222222' },
      layout: { type: 'select', options: ['blog', 'business'], default: 'blog' },
      motto: { type: 'string', default: 'hi' },
    });
    expect(manifest.menus).toEqual({ primary: 'Primary', footer: 'Small print' });
    expect(manifest.widgetAreas).toEqual({ sidebar: 'Sidebar' });
    expect(manifest.supports).toEqual(['menus', 'dark-mode']);
    // The parent is left as it was.
    expect(service.get('base')!.manifest.menus.footer).toBe('Footer');
  });

  it('refuses a theme whose parent is missing', async () => {
    await makeTheme('kid', { parent: 'gone' });
    await makeTheme('grandkid', { parent: 'kid' });
    await makeTheme('fine');
    const { themes, errors } = await boot('fine');
    expect(themes.map((t) => t.manifest.name)).toEqual(['fine']);
    expect(errors).toEqual([
      { dir: 'grandkid', message: expect.stringContaining('"gone" is not installed') },
      { dir: 'kid', message: expect.stringContaining('"gone" is not installed') },
    ]);
  });

  it('refuses themes whose parents form a loop, and themes built on them', async () => {
    await makeTheme('a', { parent: 'b' });
    await makeTheme('b', { parent: 'a' });
    await makeTheme('c', { parent: 'a' });
    await makeTheme('self', { parent: 'self' });
    await makeTheme('fine');
    const { themes, errors } = await boot('fine');
    expect(themes.map((t) => t.manifest.name)).toEqual(['fine']);
    expect(errors.map((e) => e.dir)).toEqual(['a', 'b', 'c', 'self']);
    expect(errors[0]!.message).toContain('loop: a → b → a');
    expect(errors[3]!.message).toContain('loop: self → self');
  });
});

describe('activateTheme', () => {
  it('activates the requested theme', async () => {
    await makeTheme('aurora');
    await makeTheme('mine');
    const { service, errors } = await boot('aurora');
    expect(activateTheme(service, 'mine', errors)).toBe('mine');
    expect(service.active?.manifest.name).toBe('mine');
  });

  it('falls back to the default theme when the requested one was refused', async () => {
    await makeTheme('aurora');
    await makeTheme('kid', { parent: 'gone' });
    const { service, errors } = await boot('nothing');
    expect(activateTheme(service, 'kid', errors)).toBe('aurora');
    expect(service.active?.manifest.name).toBe('aurora');
  });

  it('activates nothing for a theme that is simply not installed', async () => {
    await makeTheme('aurora');
    const { service, errors } = await boot('nothing');
    expect(activateTheme(service, 'typo', errors)).toBeUndefined();
    expect(service.active).toBeUndefined();
  });
});
