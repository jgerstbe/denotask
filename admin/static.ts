import { extname, join, SEPARATOR } from '@std/path';

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
};

export function contentType(path: string) {
  return CONTENT_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';
}

/**
 * Sent with every static response: the UI may not be framed (clickjacking) and content types are
 * not sniffed. Only `frame-ancestors` is set as CSP, so Monaco, esbuild-wasm, blob workers and
 * esm.sh imports keep working.
 */
export const SECURITY_HEADERS: Record<string, string> = {
  'x-frame-options': 'DENY',
  'content-security-policy': "frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
};

/**
 * Serves the built frontend from `webDir`. Hashed files under `assets/` are cached for a year,
 * everything else is revalidated. Unknown paths outside `assets/` fall back to `index.html` (client
 * side routing); without a build the answer is a `503` hint.
 */
export async function serveStatic(request: Request, url: URL, webDir: string) {
  const response = await serve(request, url, webDir);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    response.headers.set(name, value);
  }
  return response;
}

async function serve(request: Request, url: URL, webDir: string): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
  }
  let path: string;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return new Response('Bad Request', { status: 400 });
  }
  const segments = path.split('/').filter(Boolean);
  const isSafe = segments.every((s) => s !== '..' && s !== '.' && !s.includes('\\')) &&
    !path.includes('\0');
  const isAsset = segments[0] === 'assets';

  if (isSafe && segments.length > 0) {
    const file = await openFile(webDir, join(webDir, ...segments));
    if (file) return fileResponse(request, file, segments.at(-1)!, isAsset);
  }
  if (isAsset || !isSafe) return new Response('Not Found', { status: 404 });

  const index = await openFile(webDir, join(webDir, 'index.html'));
  if (!index) {
    return new Response(
      `The web UI is not built (no index.html in ${webDir}). Build it with ` +
        '`pkgx +node@24 pnpm build` in web/ or point ADMIN_WEB_DIR at a build.',
      { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } },
    );
  }
  return fileResponse(request, index, 'index.html', false);
}

type OpenFile = { file: Deno.FsFile; size: number; mtime: Date | null };

/** Opens a regular file whose real path stays inside `webDir`, else `null`. */
async function openFile(webDir: string, path: string): Promise<OpenFile | null> {
  try {
    const [real, realRoot] = await Promise.all([Deno.realPath(path), Deno.realPath(webDir)]);
    if (!real.startsWith(realRoot + SEPARATOR)) return null;
    const file = await Deno.open(real, { read: true });
    const stat = await file.stat();
    if (stat.isFile) return { file, size: stat.size, mtime: stat.mtime };
    file.close();
  } catch {
    // missing or not readable
  }
  return null;
}

function fileResponse(request: Request, open: OpenFile, name: string, immutable: boolean) {
  const headers = new Headers({
    'content-type': contentType(name),
    'content-length': String(open.size),
    'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (open.mtime) headers.set('last-modified', open.mtime.toUTCString());
  if (request.method === 'HEAD') {
    open.file.close();
    return new Response(null, { headers });
  }
  return new Response(open.file.readable, { headers });
}
