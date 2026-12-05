import * as prettierPluginBabel from 'prettier/plugins/babel';
import * as prettierPluginEstree from 'prettier/plugins/estree';
import * as prettierPluginTypescript from 'prettier/plugins/typescript';
import { format } from 'prettier/standalone';
import { parserFor } from './formatParser';

export { parserFor };

/** Same style as the repo's `deno fmt` settings. */
const STYLE = {
  printWidth: 100,
  tabWidth: 2,
  semi: true,
  singleQuote: true,
} as const;

/**
 * Formats source code with Prettier standalone, picking the parser by filename.
 * Returns the source unchanged for unsupported file types.
 */
export async function formatCode(source: string, filename: string): Promise<string> {
  const parser = parserFor(filename);
  if (!parser) return source;
  return await format(source, {
    ...STYLE,
    parser,
    filepath: filename,
    plugins: [prettierPluginTypescript, prettierPluginBabel, prettierPluginEstree],
  });
}
