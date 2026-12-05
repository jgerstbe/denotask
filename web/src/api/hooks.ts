import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSelector } from '@tanstack/react-store';
import { settingsStore } from '../stores/settingsStore';
import type { SendRequest } from '../types/admin';
import { adminApi } from './admin';

/** Query keys; all admin keys start with the connection so a key change refetches. */
export const adminKeys = {
  all: ['admin'] as const,
  config: () => [...adminKeys.all, 'config'] as const,
  types: () => [...adminKeys.all, 'types'] as const,
  functions: () => [...adminKeys.all, 'functions'] as const,
  files: (name: string) => [...adminKeys.all, 'functions', name, 'files'] as const,
  file: (name: string, path: string) =>
    [...adminKeys.all, 'functions', name, 'file', path] as const,
};

/** Connection identity: included in query keys so changing key/base URL refetches everything. */
function useConn() {
  return useSelector(settingsStore, (s) => `${s.baseUrl}|${s.apiKey}`);
}

export function useAdminConfig() {
  const conn = useConn();
  return useQuery({
    queryKey: [...adminKeys.config(), conn],
    queryFn: adminApi.config,
    staleTime: 60_000,
  });
}

export function useTypesDts() {
  const conn = useConn();
  return useQuery({
    queryKey: [...adminKeys.types(), conn],
    queryFn: adminApi.types,
    staleTime: Infinity,
  });
}

export function useFunctions() {
  const conn = useConn();
  return useQuery({ queryKey: [...adminKeys.functions(), conn], queryFn: adminApi.listFunctions });
}

export function useFiles(name: string) {
  const conn = useConn();
  return useQuery({
    queryKey: [...adminKeys.files(name), conn],
    queryFn: () => adminApi.listFiles(name),
  });
}

export function useCreateFunction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: adminApi.createFunction,
    onSettled: () => qc.invalidateQueries({ queryKey: adminKeys.functions() }),
  });
}

export function useDeleteFunction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: adminApi.deleteFunction,
    onSettled: () => qc.invalidateQueries({ queryKey: adminKeys.functions() }),
  });
}

function useInvalidateFiles(name: string) {
  const qc = useQueryClient();
  return () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: adminKeys.files(name) }),
      qc.invalidateQueries({ queryKey: adminKeys.functions() }),
    ]);
}

export function useWriteFile(name: string) {
  const invalidate = useInvalidateFiles(name);
  return useMutation({
    mutationFn: ({ path, content }: { path: string; content: string }) =>
      adminApi.writeFile(name, path, content),
    onSettled: invalidate,
  });
}

export function useDeleteFile(name: string) {
  const invalidate = useInvalidateFiles(name);
  return useMutation({
    mutationFn: (path: string) => adminApi.deleteFile(name, path),
    onSettled: invalidate,
  });
}

export function useRenameFile(name: string) {
  const invalidate = useInvalidateFiles(name);
  return useMutation({
    mutationFn: ({ path, newPath }: { path: string; newPath: string }) =>
      adminApi.renameFile(name, path, newPath),
    onSettled: invalidate,
  });
}

export function useSendRequest() {
  return useMutation({ mutationFn: (request: SendRequest) => adminApi.send(request) });
}
