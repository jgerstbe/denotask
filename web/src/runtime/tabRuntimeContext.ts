import { createContext, use } from 'react';
import type { TabRuntimeManager } from './tabRuntime';

/**
 * App-root runtime for browser tabs: the worker/WebSocket registry (`TabRuntimeManager`).
 * Per-tab status lives in `tabRuntimeStore` (subscribe with `useTabState` / `useRunningTabCount`).
 */
export const TabRuntimeContext = createContext<TabRuntimeManager | null>(null);

export function useTabRuntime(): TabRuntimeManager {
  const runtime = use(TabRuntimeContext);
  if (!runtime) throw new Error('useTabRuntime must be used inside <TabRuntimeProvider>');
  return runtime;
}
