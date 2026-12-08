import { createContext, useContext, useEffect, useMemo } from 'react';
import { usePreferences } from '../settings/PreferencesProvider.jsx';
import { DEFAULT_LANGUAGE, getLanguageMeta, normalizeLanguage } from './languages.js';
import { createTranslator } from './translate.js';

const I18nContext = createContext(null);

export function I18nProvider({ children }) {
  const { prefs, update } = usePreferences();
  const language = normalizeLanguage(prefs?.language || DEFAULT_LANGUAGE);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.lang = language === 'fil' ? 'fil' : language === 'ceb' ? 'ceb' : 'en';
    document.documentElement.dataset.language = language;
  }, [language]);

  const value = useMemo(() => {
    const api = createTranslator(language);
    return {
      ...api,
      languageMeta: getLanguageMeta(language),
      setLanguage: (next) => update({ language: normalizeLanguage(next) }),
    };
  }, [language, update]);

  return (
    <I18nContext.Provider value={value}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n() {
  const value = useContext(I18nContext);
  if (value) return value;
  const api = createTranslator(DEFAULT_LANGUAGE);
  return {
    ...api,
    languageMeta: getLanguageMeta(DEFAULT_LANGUAGE),
    setLanguage: () => {},
  };
}
