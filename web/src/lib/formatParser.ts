/** Prettier parser for a filename (no Prettier import, safe for eager code). */
export function parserFor(filename: string): string | undefined {
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  switch (ext) {
    case 'ts':
    case 'tsx':
    case 'mts':
    case 'cts':
      return 'typescript';
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
      return 'babel';
    case 'json':
      return 'json';
    default:
      return undefined;
  }
}
