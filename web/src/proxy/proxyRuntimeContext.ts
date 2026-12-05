import { createContext, use } from 'react';
import type { ProxyRuntimeManager } from './proxyRuntime';

/** App-root runtime of the browser tab proxies (status in `proxyRuntimeStore`). */
export const ProxyRuntimeContext = createContext<ProxyRuntimeManager | null>(null);

export function useProxyRuntime(): ProxyRuntimeManager {
  const runtime = use(ProxyRuntimeContext);
  if (!runtime) throw new Error('useProxyRuntime must be used inside <TabRuntimeProvider>');
  return runtime;
}
