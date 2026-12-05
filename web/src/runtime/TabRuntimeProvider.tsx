import { useEffect, useState, type ReactNode } from 'react';
import { useAdminConfig } from '../api/hooks';
import { useProjectsSync } from '../projects/hooks';
import { useProxiesSync } from '../proxy/hooks';
import { browserProxyDeps, ProxyRuntimeManager } from '../proxy/proxyRuntime';
import { ProxyRuntimeContext } from '../proxy/proxyRuntimeContext';
import { browserDeps, TabRuntimeManager } from './tabRuntime';
import { TabRuntimeContext } from './tabRuntimeContext';

/** One manager each per page load (kept across StrictMode remounts and HMR of the provider). */
let singleton: TabRuntimeManager | undefined;
let proxySingleton: ProxyRuntimeManager | undefined;
function getManager(): TabRuntimeManager {
  singleton ??= new TabRuntimeManager(browserDeps());
  return singleton;
}
function getProxyManager(): ProxyRuntimeManager {
  proxySingleton ??= new ProxyRuntimeManager(browserProxyDeps());
  return proxySingleton;
}

/**
 * Mounted above the router outlet so that tab workers, proxies and their sockets survive in-app
 * navigation. Starts the projects and proxies with autostart once per page load.
 */
export function TabRuntimeProvider({ children }: { children: ReactNode }) {
  const [runtime] = useState(getManager);
  const [proxies] = useState(getProxyManager);
  const config = useAdminConfig();
  useProjectsSync();
  useProxiesSync();

  useEffect(() => {
    void runtime.autostart();
    void proxies.autostart();
  }, [runtime, proxies]);

  useEffect(() => {
    if (!config.data?.timeoutMs) return;
    runtime.setRequestTimeout(config.data.timeoutMs);
    proxies.setRequestTimeout(config.data.timeoutMs);
  }, [runtime, proxies, config.data?.timeoutMs]);

  return (
    <TabRuntimeContext value={runtime}>
      <ProxyRuntimeContext value={proxies}>{children}</ProxyRuntimeContext>
    </TabRuntimeContext>
  );
}
