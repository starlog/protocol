import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { LOCALES, STORAGE_KEY, storedLanguage, translate } from './i18n-core.js';

export { LANGUAGES, DEFAULT_LANG, translate, issueText, locationText, changeDetail, frameFieldText } from './i18n-core.js';

const I18nContext = createContext(null);

export function I18nProvider({ children }) {
  const [lang, setLangState] = useState(storedLanguage);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const setLang = useCallback((next) => {
    setLangState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* storage unavailable: the choice lasts for this page only */
    }
  }, []);

  const value = useMemo(() => ({ lang, setLang, locale: LOCALES[lang], t: (key, params) => translate(lang, key, params) }), [lang, setLang]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export const useI18n = () => useContext(I18nContext);
export const useT = () => useContext(I18nContext).t;
