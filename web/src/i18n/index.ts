import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { settingsStore } from '../stores/settingsStore';
import { de } from './de';
import { en } from './en';

export const resources = { en: { translation: en }, de: { translation: de } } as const;

void i18n.use(initReactI18next).init({
  resources,
  lng: settingsStore.state.language,
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
});

// Keep i18next and <html lang> in sync with the settings store.
document.documentElement.lang = settingsStore.state.language;
settingsStore.subscribe(({ language }) => {
  if (i18n.language !== language) void i18n.changeLanguage(language);
  document.documentElement.lang = language;
});

export default i18n;
