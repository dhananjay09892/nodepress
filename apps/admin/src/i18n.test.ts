import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkCatalog } from '@nodepress/sdk/i18n';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { LoginForm } from './screens/LoginForm.js';
import { ApiError, describeError } from './api.js';
import { CATALOGS, currentLocale, localeChoices, setLocale, t } from './i18n.js';
import { NAV_ITEMS } from './nav.js';

const en = CATALOGS.en!;

afterEach(() => setLocale('en', { lang: '', dir: '' }));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'locales' ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

describe('admin catalogs', () => {
  it('every locale only has keys of en, with the same placeholders', () => {
    for (const [locale, catalog] of Object.entries(CATALOGS)) {
      if (locale !== 'en') expect(checkCatalog(en, catalog), locale).toEqual([]);
    }
  });

  it('de translates every key of en', () => {
    expect(Object.keys(CATALOGS.de!).sort()).toEqual(Object.keys(en).sort());
  });

  it('every key used in the source exists in en', () => {
    const used = new Set<string>();
    for (const file of sourceFiles(fileURLToPath(new URL('.', import.meta.url)))) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(/\bt\('([\w.]+)'/g)) used.add(m[1]!);
      for (const m of text.matchAll(/labelKey: '([\w.]+)'/g)) used.add(m[1]!);
    }
    expect(used.size).toBeGreaterThan(10);
    expect([...used].filter((key) => !(key in en))).toEqual([]);
  });
});

describe('admin in German', () => {
  const props = {
    email: '',
    password: '',
    pending: false,
    error: null,
    onEmail: () => {},
    onPassword: () => {},
    onSubmit: () => {},
  };

  it('draws the login screen in English by default and in German after setLocale', () => {
    expect(renderToStaticMarkup(createElement(LoginForm, props))).toContain('Sign in to NodePress');
    const root = { lang: '', dir: '' };
    setLocale('de', root);
    const html = renderToStaticMarkup(
      createElement(LoginForm, { ...props, error: t('error.forbidden') }),
    );
    expect(html).toContain('Bei NodePress anmelden');
    expect(html).toContain('>Passwort<');
    expect(html).toContain('>Anmelden<');
    expect(html).toContain('Dafür fehlt dir die Berechtigung.');
    expect(root).toEqual({ lang: 'de', dir: 'ltr' });
  });

  it('still escapes translated text and dynamic values', () => {
    setLocale('de', { lang: '', dir: '' });
    const html = renderToStaticMarkup(createElement(LoginForm, { ...props, error: '<b>x</b>' }));
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
  });

  it('translates the sidebar labels and API errors', () => {
    setLocale('de', { lang: '', dir: '' });
    expect(NAV_ITEMS.map((item) => t(item.labelKey))).toEqual([
      'Beiträge',
      'Seiten',
      'Medien',
      'Benutzer',
      'Einstellungen',
    ]);
    expect(describeError(new ApiError(401, 'invalid_credentials'))).toBe(
      'E-Mail oder Passwort ist falsch.',
    );
  });

  it('falls back to English for an unknown locale and sets rtl for Arabic', () => {
    const root = { lang: '', dir: '' };
    setLocale('ar', root);
    expect(t('login.submit')).toBe('Sign in');
    expect(root.dir).toBe('rtl');
    setLocale('xx', root);
    expect(currentLocale()).toBe('xx');
    expect(t('shell.signOut')).toBe('Sign out');
  });

  it('offers the languages with a catalog, and the saved one', () => {
    expect(localeChoices().map((c) => c.tag)).toEqual(['en', 'de']);
    expect(localeChoices('fr').map((c) => c.tag)).toContain('fr');
    expect(localeChoices().find((c) => c.tag === 'de')?.name).toBe('Deutsch');
  });
});
