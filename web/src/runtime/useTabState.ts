import { useSelector } from '@tanstack/react-store';
import { tabRuntimeStore, type TabState } from './tabRuntime';

const STOPPED: TabState = { status: 'stopped' };

export function useTabState(name: string): TabState {
  return useSelector(tabRuntimeStore, (s) => s[name] ?? STOPPED);
}

export function useRunningTabCount(): number {
  return useSelector(
    tabRuntimeStore,
    (s) => Object.values(s).filter((t) => t.status === 'running').length,
  );
}
