import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import en from '../locales/en.json';
import ru from '../locales/ru.json';

export type Locale = 'en' | 'ru';
export type TranslationKey = keyof typeof en;
export type TranslationVars = Record<string, string | number>;

const MESSAGES: Record<Locale, Record<string, string>> = {
  en,
  ru,
};

export const SUPPORTED_LOCALES: { id: Locale; label: string; nativeLabel: string }[] = [
  { id: 'en', label: 'English', nativeLabel: 'English' },
  { id: 'ru', label: 'Russian', nativeLabel: 'Русский' },
];

const STORAGE_KEY = 'vpbot_locale';

let activeLocale: Locale = 'en';

export function getInitialLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'ru') return saved;
  } catch {
    // ignore storage errors
  }
  return 'en';
}

export function getIntlLocale(locale: Locale = activeLocale): string {
  return locale === 'ru' ? 'ru-RU' : 'en-US';
}

function interpolate(template: string, vars?: TranslationVars): string {
  if (!vars) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_, name: string) =>
    vars[name] !== undefined ? String(vars[name]) : `{{${name}}}`
  );
}

export function translate(
  key: TranslationKey,
  vars?: TranslationVars,
  locale: Locale = activeLocale
): string {
  const dict = MESSAGES[locale] ?? MESSAGES.en;
  const raw = dict[key] ?? MESSAGES.en[key] ?? key;
  return interpolate(raw, vars);
}

interface I18nContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  t: (key: TranslationKey, vars?: TranslationVars) => string;
  intlLocale: string;
}

const I18nContext = createContext<I18nContextValue>({
  locale: 'en',
  setLocale: () => {},
  t: (key, vars) => translate(key, vars, 'en'),
  intlLocale: 'en-US',
});

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [locale, setLocaleState] = useState<Locale>(() => {
    const init = getInitialLocale();
    activeLocale = init;
    return init;
  });

  const setLocale = useCallback((next: Locale) => {
    activeLocale = next;
    setLocaleState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  }, []);

  useEffect(() => {
    activeLocale = locale;
    document.documentElement.lang = locale;
  }, [locale]);

  const t = useCallback(
    (key: TranslationKey, vars?: TranslationVars) => translate(key, vars, locale),
    [locale]
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      t,
      intlLocale: getIntlLocale(locale),
    }),
    [locale, setLocale, t]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
