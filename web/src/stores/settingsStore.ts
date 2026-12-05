import { Store } from '@tanstack/react-store';
import { readJson, writeJson } from '../lib/storage';

export type Language = 'en' | 'de';
export type ThemeMode = 'system' | 'light' | 'dark';

export interface Settings {
  /** Admin API key, sent as `Authorization: Bearer <key>`. */
  apiKey: string;
  /** Optional admin server base URL; empty means same origin. */
  baseUrl: string;
  language: Language;
  theme: ThemeMode;
}

export const SETTINGS_STORAGE_KEY = 'denotask.settings';

export function detectLanguage(): Language {
  const nav = globalThis.navigator;
  const langs = nav?.languages?.length ? nav.languages : [nav?.language ?? 'en'];
  // First browser language we support wins.
  const match = langs.map((l) => l.toLowerCase().slice(0, 2)).find((l) => l === 'de' || l === 'en');
  return match === 'de' ? 'de' : 'en';
}

function defaults(): Settings {
  return { apiKey: '', baseUrl: '', language: detectLanguage(), theme: 'system' };
}

function load(): Settings {
  const stored = readJson<Partial<Settings>>(SETTINGS_STORAGE_KEY) ?? {};
  const base = defaults();
  return {
    apiKey: typeof stored.apiKey === 'string' ? stored.apiKey : base.apiKey,
    baseUrl: typeof stored.baseUrl === 'string' ? stored.baseUrl : base.baseUrl,
    language:
      stored.language === 'de' || stored.language === 'en' ? stored.language : base.language,
    theme:
      stored.theme === 'light' || stored.theme === 'dark' || stored.theme === 'system'
        ? stored.theme
        : base.theme,
  };
}

export const settingsStore = new Store<Settings>(load());

settingsStore.subscribe((state) => writeJson(SETTINGS_STORAGE_KEY, state));

export function updateSettings(patch: Partial<Settings>): void {
  settingsStore.setState((prev) => ({ ...prev, ...patch }));
}
