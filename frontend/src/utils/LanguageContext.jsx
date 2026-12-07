import React, { useContext, useEffect, useState } from "react";
import { getStoredLanguage, translations } from "./i18n";

const LanguageContext = React.createContext({
  lang: "en",
  setLang: () => {},
  t: (key) => key,
});

export function LanguageProvider({ children }) {
  const [lang, setLangState] = useState(getStoredLanguage());

  const setLang = (next) => {
    setLangState(next);
    try { localStorage.setItem("language", next); } catch {}
  };

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const t = (key) => (translations[lang]?.[key]) || translations.en[key] || key;

  return (
    <LanguageContext.Provider value={{ lang, setLang, t }}>
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage() {
  return useContext(LanguageContext);
}
