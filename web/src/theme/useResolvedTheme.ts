import { useSelector } from '@tanstack/react-store';
import { useSyncExternalStore } from 'react';
import { settingsStore } from '../stores/settingsStore';

const QUERY = '(prefers-color-scheme: dark)';

function subscribe(onChange: () => void): () => void {
  const mql = globalThis.matchMedia?.(QUERY);
  mql?.addEventListener('change', onChange);
  return () => mql?.removeEventListener('change', onChange);
}

function getSnapshot(): boolean {
  return globalThis.matchMedia?.(QUERY).matches ?? false;
}

export function useSystemPrefersDark(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

/** Effective theme: the explicit setting, or the OS preference when set to `system`. */
export function useResolvedTheme(): 'light' | 'dark' {
  const mode = useSelector(settingsStore, (s) => s.theme);
  const systemDark = useSystemPrefersDark();
  if (mode === 'system') return systemDark ? 'dark' : 'light';
  return mode;
}
