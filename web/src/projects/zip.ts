import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import { isValidFunctionName, normalizeFilePath, validateFilePath } from '../lib/paths';
import type { Project } from './projectDb';

/**
 * Zip layout: one folder per project (`<name>/<path>`) plus a manifest
 * `denotask-projects.json` with the project metadata. Imports also accept zips without manifest
 * (folders become projects) and zips with files at the root (one project named after the zip).
 */
export const MANIFEST = 'denotask-projects.json';

export interface ZipManifest {
  version: 1;
  exportedAt: number;
  projects: { name: string; autostart: boolean; createdAt: number; updatedAt: number }[];
}

export interface ImportedProject {
  name: string;
  files: Record<string, string>;
  autostart: boolean;
  createdAt?: number;
}

export function exportProjectsZip(projects: Project[], now = Date.now()): Uint8Array {
  const tree: Zippable = {};
  const manifest: ZipManifest = {
    version: 1,
    exportedAt: now,
    projects: projects.map((p) => ({
      name: p.name,
      autostart: p.autostart,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    })),
  };
  tree[MANIFEST] = strToU8(JSON.stringify(manifest, null, 2));
  for (const project of projects) {
    for (const [path, content] of Object.entries(project.files)) {
      tree[`${project.name}/${path}`] = strToU8(content);
    }
  }
  return zipSync(tree, { level: 6, mtime: now });
}

/** Lowercase DNS label from any string (`My Project!` -> `my-project`). */
export function sanitizeProjectName(input: string): string {
  const name = input
    .toLowerCase()
    .replace(/\.zip$/, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/, '');
  return isValidFunctionName(name) ? name : 'project';
}

const IGNORED = (path: string) =>
  path.startsWith('__MACOSX/') || path.split('/').some((s) => s === '.DS_Store');

/** Reads a zip into projects (text files only; invalid paths are skipped). */
export function parseProjectsZip(data: Uint8Array, fileName = 'project.zip'): ImportedProject[] {
  const entries = unzipSync(data);
  let manifest: ZipManifest | undefined;
  const files: Record<string, string> = {};
  for (const [rawPath, bytes] of Object.entries(entries)) {
    if (rawPath.endsWith('/') || IGNORED(rawPath)) continue; // folder entries
    const path = normalizeFilePath(rawPath);
    if (path === MANIFEST) {
      try {
        manifest = JSON.parse(strFromU8(bytes)) as ZipManifest;
      } catch {
        // ignore a broken manifest
      }
      continue;
    }
    if (validateFilePath(path, { allowHidden: true })) continue;
    files[path] = strFromU8(bytes);
  }

  const meta = new Map((manifest?.projects ?? []).map((p) => [p.name, p]));
  const paths = Object.keys(files);
  // Files at the zip root: the whole zip is one project.
  if (paths.some((p) => !p.includes('/')) || !paths.length) {
    if (!paths.length) return [];
    const name = sanitizeProjectName(fileName);
    return [{ name, files, autostart: meta.get(name)?.autostart ?? true }];
  }
  const groups = new Map<string, Record<string, string>>();
  for (const path of paths) {
    const slash = path.indexOf('/');
    const folder = path.slice(0, slash);
    const group = groups.get(folder) ?? {};
    group[path.slice(slash + 1)] = files[path]!;
    groups.set(folder, group);
  }
  return [...groups.entries()].map(([folder, group]) => {
    const m = meta.get(folder);
    return {
      name: isValidFunctionName(folder) ? folder : sanitizeProjectName(folder),
      files: group,
      autostart: m?.autostart ?? true,
      createdAt: m?.createdAt,
    };
  });
}

export type ConflictAction = 'rename' | 'overwrite' | 'skip';

/** First free `<name>-<n>` (DNS label length respected). */
export function uniqueName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  for (let i = 2; ; i++) {
    const suffix = `-${i}`;
    const candidate = `${name.slice(0, 63 - suffix.length).replace(/-+$/, '')}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export interface ImportStep {
  project: ImportedProject;
  /** Name it is stored under (renamed on conflicts). */
  targetName: string;
  overwrite: boolean;
}

/**
 * Applies the conflict choices: `rename` stores under a free name, `overwrite` replaces the
 * existing project, `skip` leaves it out. Duplicates inside the zip are renamed too.
 */
export function planImport(
  projects: ImportedProject[],
  existing: Iterable<string>,
  actions: Record<string, ConflictAction>,
): ImportStep[] {
  const existingSet = new Set(existing);
  const taken = new Set(existingSet);
  const steps: ImportStep[] = [];
  const seen = new Set<string>();
  for (const project of projects) {
    const conflict = existingSet.has(project.name);
    const action = conflict ? (actions[project.name] ?? 'rename') : 'rename';
    if (action === 'skip') continue;
    if (action === 'overwrite' && !seen.has(project.name)) {
      seen.add(project.name);
      steps.push({ project, targetName: project.name, overwrite: true });
      continue;
    }
    const targetName = uniqueName(project.name, taken);
    taken.add(targetName);
    seen.add(targetName);
    steps.push({ project, targetName, overwrite: false });
  }
  return steps;
}

/** Triggers a browser download. */
export function downloadBytes(bytes: Uint8Array, fileName: string, type = 'application/zip') {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
