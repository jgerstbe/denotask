import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import {
  createProject,
  deleteProject,
  getProject,
  listProjects,
  onProjectsChanged,
  projectFiles,
  renameProject,
  setAutostart,
  summarize,
  type CreateProjectOptions,
} from './projectDb';

/** Query keys of the browser projects (IndexedDB). */
export const projectKeys = {
  all: ['projects'] as const,
  list: () => [...projectKeys.all, 'list'] as const,
  files: (name: string) => [...projectKeys.all, name, 'files'] as const,
};

/** Invalidates all project queries whenever IndexedDB changes (mounted once in the app root). */
export function useProjectsSync() {
  const qc = useQueryClient();
  useEffect(
    () => onProjectsChanged(() => void qc.invalidateQueries({ queryKey: projectKeys.all })),
    [qc],
  );
}

export function useProjects() {
  return useQuery({
    queryKey: projectKeys.list(),
    queryFn: async () => (await listProjects()).map(summarize),
    staleTime: Infinity,
  });
}

export function useProjectFiles(name: string) {
  return useQuery({
    queryKey: projectKeys.files(name),
    queryFn: async () => {
      const project = await getProject(name);
      return project ? projectFiles(project) : null;
    },
    staleTime: Infinity,
  });
}

export function useCreateProject() {
  return useMutation({
    mutationFn: ({ name, ...options }: { name: string } & CreateProjectOptions) =>
      createProject(name, options),
  });
}

export function useDeleteProject() {
  return useMutation({ mutationFn: deleteProject });
}

export function useRenameProject() {
  return useMutation({
    mutationFn: ({ name, newName }: { name: string; newName: string }) =>
      renameProject(name, newName),
  });
}

export function useSetAutostart() {
  return useMutation({
    mutationFn: ({ name, autostart }: { name: string; autostart: boolean }) =>
      setAutostart(name, autostart),
  });
}
