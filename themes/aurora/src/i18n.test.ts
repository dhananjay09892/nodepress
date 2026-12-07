import { checkCatalog } from '@nodepress/sdk/i18n';
import { describe, expect, it } from 'vitest';
import { CATALOGS, translatorFor } from './i18n.js';

describe('Aurora catalogs', () => {
  it('every locale only has keys of en, with the same placeholders', () => {
    for (const [locale, catalog] of Object.entries(CATALOGS)) {
      if (locale !== 'en') expect(checkCatalog(CATALOGS.en!, catalog), locale).toEqual([]);
    }
  });

  it('de translates every key of en', () => {
    expect(Object.keys(CATALOGS.de!).sort()).toEqual(Object.keys(CATALOGS.en!).sort());
  });

  it('picks the page locale and falls back to English', () => {
    expect(translatorFor({ locale: 'de-AT' }).t('skip')).toBe('Zum Inhalt springen');
    expect(translatorFor({}).t('skip')).toBe('Skip to content');
    expect(translatorFor({ locale: 'xx' }).t('front.noPosts')).toBe('No posts yet.');
  });
});
