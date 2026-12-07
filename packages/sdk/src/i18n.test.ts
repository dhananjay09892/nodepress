import { describe, expect, it } from 'vitest';
import {
  checkCatalog,
  createTranslator,
  formatMessage,
  localeDirection,
  normalizeLocale,
  placeholders,
} from './i18n.js';

const POSTS = '{n, plural, =0 {No posts} one {# post} other {# posts}}';

describe('formatMessage', () => {
  it('fills placeholders and leaves unknown ones visible', () => {
    expect(formatMessage('Hello {name}!', { name: 'Ada' })).toBe('Hello Ada!');
    expect(formatMessage('Hello {name}!')).toBe('Hello {name}!');
  });

  it('does not interpret the values it inserts', () => {
    expect(formatMessage('Hi {name}', { name: '{n, plural, other {x}}' })).toBe(
      'Hi {n, plural, other {x}}',
    );
  });

  it('picks the English plural categories', () => {
    expect(formatMessage(POSTS, { n: 0 })).toBe('No posts');
    expect(formatMessage(POSTS, { n: 1 })).toBe('1 post');
    expect(formatMessage(POSTS, { n: 2 })).toBe('2 posts');
    expect(formatMessage(POSTS, { n: 1234 })).toBe('1,234 posts');
  });

  it('uses the plural rules of the locale', () => {
    const ru = '{n, plural, one {# файл} few {# файла} many {# файлов} other {# файла}}';
    expect(formatMessage(ru, { n: 1 }, 'ru')).toBe('1 файл');
    expect(formatMessage(ru, { n: 3 }, 'ru')).toBe('3 файла');
    expect(formatMessage(ru, { n: 5 }, 'ru')).toBe('5 файлов');
    expect(
      formatMessage('{n, plural, one {# Beitrag} other {# Beiträge}}', { n: 1234 }, 'de'),
    ).toBe('1.234 Beiträge');
  });

  it('supports placeholders inside plural branches', () => {
    const msg = '{n, plural, one {{name} has # post} other {{name} has # posts}}';
    expect(formatMessage(msg, { n: 2, name: 'Ada' })).toBe('Ada has 2 posts');
  });

  it('returns a malformed message as it is instead of throwing', () => {
    for (const bad of ['Oops {name', 'Oops }', '{n, plural, one {x}}', '{n, select, a {b}}']) {
      expect(formatMessage(bad, { n: 1 })).toBe(bad);
    }
  });

  it('leaves a plural without a number visible', () => {
    expect(formatMessage(POSTS, {})).toBe('{n}');
  });
});

describe('placeholders and checkCatalog', () => {
  it('lists names, including those in plurals', () => {
    expect(placeholders('{b} and {a}')).toEqual(['a', 'b']);
    expect(placeholders('{n, plural, one {{who} # x} other {# x}}')).toEqual(['n', 'who']);
    expect(placeholders('plain')).toEqual([]);
  });

  it('accepts a matching catalog and a partial one', () => {
    const en = { a: 'Hi {name}', b: POSTS, c: 'x' };
    expect(
      checkCatalog(en, { a: 'Hallo {name}', b: '{n, plural, one {# E} other {# Es}}' }),
    ).toEqual([]);
  });

  it('reports extra keys, different placeholders and malformed messages', () => {
    const en = { a: 'Hi {name}', b: 'x' };
    const problems = checkCatalog(en, { a: 'Hallo {nom}', extra: 'y', b: 'oops {' });
    expect(problems).toHaveLength(3);
    expect(problems.join('\n')).toContain('a: placeholders');
    expect(problems.join('\n')).toContain('extra: key is not in the base catalog');
    expect(problems.join('\n')).toContain('b: malformed message');
  });
});

describe('locales', () => {
  it('normalizes tags and rejects junk', () => {
    expect(normalizeLocale('de_at')).toBe('de-AT');
    expect(normalizeLocale('EN')).toBe('en');
    expect(normalizeLocale('not a locale')).toBeUndefined();
    expect(normalizeLocale('')).toBeUndefined();
    expect(normalizeLocale(5)).toBeUndefined();
  });

  it('knows right-to-left languages', () => {
    expect(localeDirection('ar')).toBe('rtl');
    expect(localeDirection('he-IL')).toBe('rtl');
    expect(localeDirection('de')).toBe('ltr');
  });
});

describe('createTranslator', () => {
  const catalogs = {
    en: { hello: 'Hello', files: POSTS, onlyEn: 'English only' },
    de: { hello: 'Hallo', files: '{n, plural, one {# Beitrag} other {# Beiträge}}' },
    'de-AT': { hello: 'Servus' },
  };

  it('translates and formats with the locale', () => {
    const t = createTranslator({ locale: 'de', catalogs });
    expect(t.t('hello')).toBe('Hallo');
    expect(t.t('files', { n: 1500 })).toBe('1.500 Beiträge');
    expect(t.dir).toBe('ltr');
  });

  it('falls back from region to language to en to the key', () => {
    const t = createTranslator({ locale: 'de-AT', catalogs });
    expect(t.t('hello')).toBe('Servus');
    expect(t.t('files', { n: 2 })).toBe('2 Beiträge');
    expect(t.t('onlyEn')).toBe('English only');
    expect(t.t('nope')).toBe('nope');
  });

  it('uses en for an unknown or invalid locale', () => {
    expect(createTranslator({ locale: 'xx', catalogs }).t('hello')).toBe('Hello');
    expect(createTranslator({ locale: '???', catalogs }).locale).toBe('en');
  });

  it('does not read inherited object properties as keys', () => {
    expect(createTranslator({ locale: 'en', catalogs }).t('constructor')).toBe('constructor');
  });
});
