import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSelector } from '@tanstack/react-store';
import { useEffect } from 'react';
import type { TabState } from '../runtime/tabConnection';
import {
  createProxy,
  deleteProxy,
  listProxies,
  onProxiesChanged,
  setProxyAutostart,
  updateProxy,
  type ProxyInput,
} from './proxyDb';
import { proxyRuntimeStore } from './proxyRuntime';

export const proxyKeys = {
  all: ['proxies'] as const,
  list: () => [...proxyKeys.all, 'list'] as const,
};

/** Invalidates the proxy queries whenever IndexedDB changes (mounted once in the app root). */
export function useProxiesSync() {
  const qc = useQueryClient();
  useEffect(
    () => onProxiesChanged(() => void qc.invalidateQueries({ queryKey: proxyKeys.all })),
    [qc],
  );
}

export function useProxies() {
  return useQuery({ queryKey: proxyKeys.list(), queryFn: listProxies, staleTime: Infinity });
}

export function useCreateProxy() {
  return useMutation({ mutationFn: createProxy });
}

export function useUpdateProxy() {
  return useMutation({
    mutationFn: ({ name, input }: { name: string; input: ProxyInput }) => updateProxy(name, input),
  });
}

export function useDeleteProxy() {
  return useMutation({ mutationFn: deleteProxy });
}

export function useSetProxyAutostart() {
  return useMutation({
    mutationFn: ({ name, autostart }: { name: string; autostart: boolean }) =>
      setProxyAutostart(name, autostart),
  });
}

const STOPPED: TabState = { status: 'stopped' };

export function useProxyState(name: string): TabState {
  return useSelector(proxyRuntimeStore, (s) => s[name] ?? STOPPED);
}

export function useRunningProxyCount(): number {
  return useSelector(
    proxyRuntimeStore,
    (s) => Object.values(s).filter((t) => t.status === 'running').length,
  );
}
