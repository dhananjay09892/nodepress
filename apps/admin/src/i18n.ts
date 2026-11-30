import {
  createTranslator,
  normalizeLocale,
  type Catalog,
  type MessageParams,
} from '@nodepress/sdk/i18n';
import { useSyncExternalStore } from 'react';
import de from './locales/de.json';
import en from './locales/en.json';

/** The admin's catalogs by locale. `en` is the fallback for any key another locale lacks. */
export const CATALOGS: Readonly<Record<string, Catalog>> = { en, de };

let translator = createTranslator({ locale: 'en', catalogs: CATALOGS });
const listeners = new Set<() => void>();

/** Translate a key with the current locale (components use `useI18n()` so they redraw on a change). */
export function t(key: string, params?: MessageParams): string {
  return translator.t(key, params);
}

export function currentLocale(): string {
  return translator.locale;
}

/**
 * Switch the admin's language: later `t()` calls and subscribed components use it, and
 * `<html lang dir>` follow. A locale without a catalog falls back to `en` key by key.
 */
export function setLocale(locale: string, root?: { lang: string; dir: string }): void {
  translator = createTranslator({ locale, catalogs: CATALOGS });
  const html = root ?? (typeof document === 'undefined' ? undefined : document.documentElement);
  if (html) {
    html.lang = translator.locale;
    html.dir = translator.dir;
  }
  for (const listener of listeners) listener();
}

/** The locale the server wrote into `<html lang>`, if it is a valid tag. */
export function initialLocale(): string {
  if (typeof document === 'undefined') return 'en';
  return normalizeLocale(document.documentElement.lang) ?? 'en';
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** `t` bound to the current locale; the component redraws when the locale changes. */
export function useI18n(): { t: typeof t; locale: string } {
  const locale = useSyncExternalStore(subscribe, currentLocale, currentLocale);
  return { t, locale };
}

/** Language choices for the settings screen: the tag and the language's own name. */
export function localeChoices(current?: string): Array<{ tag: string; name: string }> {
  const tags = new Set(Object.keys(CATALOGS));
  if (current) tags.add(current);
  return [...tags].map((tag) => {
    let name = tag;
    try {
      name = new Intl.DisplayNames([tag], { type: 'language' }).of(tag) ?? tag;
    } catch {
      // keep the tag
    }
    return { tag, name };
  });
}
