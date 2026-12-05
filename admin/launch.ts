import { load as loadDotenv } from '@std/dotenv';
import { ADMIN_ENV, checkDir, resolveFunctionsDir, resolveWebDir } from './config.ts';

/**
 * Starts admin/index.ts with write access limited to LOCAL_TASK_DIR.
 *
 * Deno tasks are static strings, so they cannot put an env-driven folder into `--allow-write`.
 * This launcher resolves LOCAL_TASK_DIR (and ADMIN_WEB_DIR) from the environment or `.env` and
 * spawns the admin server with exactly these permissions. It forwards stop signals and exits with
 * the admin's exit code. Arguments: `--watch` restarts the admin on file changes.
 */
export function adminArgs(
  { functionsDir, webDir, watch = false }: {
    functionsDir: string;
    webDir: string;
    watch?: boolean;
  },
): string[] {
  return [
    'run',
    ...(watch ? ['--watch'] : []),
    '--allow-net',
    `--allow-read=./,${functionsDir},${webDir}`,
    `--allow-write=${functionsDir}`,
    `--allow-env=${ADMIN_ENV.join(',')}`,
    'admin/index.ts',
  ];
}

if (import.meta.main) {
  const dotenv = await loadDotenv();
  const env = (key: string) => Deno.env.get(key) ?? dotenv[key];
  const functionsDir = resolveFunctionsDir(env('LOCAL_TASK_DIR'));
  const webDir = resolveWebDir(env('ADMIN_WEB_DIR'));
  const problems = [
    checkDir('LOCAL_TASK_DIR', functionsDir),
    checkDir('ADMIN_WEB_DIR', webDir),
  ].filter(Boolean);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`Invalid configuration: ${problem}`);
    Deno.exit(1);
  }
  const args = adminArgs({ functionsDir, webDir, watch: Deno.args.includes('--watch') });
  const child = new Deno.Command('deno', { args, stdin: 'inherit' }).spawn();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    Deno.addSignalListener(signal, () => {
      try {
        child.kill(signal);
      } catch {
        // already exited
      }
    });
  }
  const { code } = await child.status;
  Deno.exit(code);
}
