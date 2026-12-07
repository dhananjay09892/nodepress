import type { TemplateProps } from '@nodepress/core';
import { createTranslator, type Catalog, type Translator } from '@nodepress/sdk/i18n';
import de from './locales/de.json' with { type: 'json' };
import en from './locales/en.json' with { type: 'json' };

/** Aurora's fixed texts by locale. `en` fills in whatever a locale lacks. */
export const CATALOGS: Readonly<Record<string, Catalog>> = { en, de };

/** The translator for a page: the site's language (`page.locale`), English when it is unset or unknown. */
export function translatorFor(page: Pick<TemplateProps, 'locale'>): Translator {
  return createTranslator({ locale: page.locale ?? 'en', catalogs: CATALOGS });
}
