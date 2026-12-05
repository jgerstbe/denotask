/** Monaco model URI root of a workspace (no Monaco import, safe for eager code). */
export function workspaceUriRoot(kind: 'functions' | 'tabs', name: string): string {
  return `file:///${kind}/${name}/`;
}

/** Monaco model URI for a file of a server function. */
export function functionFileUri(fn: string, path: string): string {
  return `${workspaceUriRoot('functions', fn)}${path}`;
}
