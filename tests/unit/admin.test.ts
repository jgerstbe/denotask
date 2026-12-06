import { assertEquals, assertRejects, assertStringIncludes, assertThrows } from '@std/assert';
import {
  buildConfig,
  checkDir,
  coreLocation,
  coreRootUrl,
  functionUrl,
  parsePublicBaseUrl,
  publicUrls,
} from '../../admin/config.ts';
import { DENOTASK_DTS } from '../../admin/dts.ts';
import { FunctionStore, HttpError, validateName, validatePath } from '../../admin/files.ts';
import { adminArgs } from '../../admin/launch.ts';
import { targetUrl } from '../../admin/send.ts';
import { contentType, SECURITY_HEADERS } from '../../admin/static.ts';
import { HttpStatus } from '../../types.ts';

function assertHttpError(fn: () => unknown, status = 400) {
  const error = assertThrows(fn, HttpError);
  assertEquals(error.status, status);
}

Deno.test('validatePath accepts nested relative paths', () => {
  assertEquals(validatePath('index.ts'), ['index.ts']);
  assertEquals(validatePath('lib/deep/util.ts'), ['lib', 'deep', 'util.ts']);
  assertEquals(validatePath('a-b_c/x y.json'), ['a-b_c', 'x y.json']);
});

Deno.test('validatePath rejects traversal, absolute, hidden and odd paths', () => {
  for (
    const path of [
      '',
      '/etc/passwd',
      '../x.ts',
      'a/../../x.ts',
      'a/./b.ts',
      '..',
      '.',
      '.env',
      'a/.git/config',
      'a//b.ts',
      'a/',
      'a\\..\\b.ts',
      'a\0b',
      'a\nb',
      'x'.repeat(1025),
      `${'x'.repeat(256)}.ts`,
    ]
  ) {
    assertHttpError(() => validatePath(path));
  }
});

Deno.test('validateName accepts lowercase DNS labels only', () => {
  for (const name of ['a', 'hello', 'hello-js', 'a1', 'x'.repeat(63)]) {
    assertEquals(validateName(name), name);
  }
  for (const name of ['', 'Hello', '-a', 'a-', 'a.b', 'a_b', '..', 'a/b', 'x'.repeat(64)]) {
    assertHttpError(() => validateName(name));
  }
});

Deno.test('coreLocation addresses IP bind addresses via localhost', () => {
  assertEquals(coreLocation('127.0.0.1', 4505, 'denotask'), {
    connect: '127.0.0.1:4505',
    baseHost: 'localhost',
    port: 4505,
    functionsSubdomain: 'denotask',
  });
  assertEquals(coreLocation('0.0.0.0', 1, 'fn').connect, '127.0.0.1:1');
  assertEquals(coreLocation('::', 1, 'fn').connect, '[::1]:1');
  assertEquals(coreLocation('::', 1, 'fn').baseHost, 'localhost');
  const named = coreLocation('example.test', 80, 'fn');
  assertEquals(named.connect, 'example.test:80');
  assertEquals(coreRootUrl(named), 'http://fn.example.test:80');
  assertEquals(functionUrl(named, 'hello'), 'http://hello.fn.example.test:80');
});

Deno.test('parsePublicBaseUrl accepts origins only', () => {
  assertEquals(parsePublicBaseUrl(undefined), undefined);
  assertEquals(parsePublicBaseUrl('  '), undefined);
  assertEquals(parsePublicBaseUrl('https://Example.com/'), 'https://example.com');
  assertEquals(parsePublicBaseUrl('http://example.com:8080'), 'http://example.com:8080');
  assertEquals(parsePublicBaseUrl('https://example.com:443'), 'https://example.com');
  for (
    const value of [
      'example.com',
      'ftp://example.com',
      'https://example.com/base',
      'https://example.com/?x=1',
      'https://example.com/#x',
      'https://user:pw@example.com',
    ]
  ) {
    assertThrows(() => parsePublicBaseUrl(value), Error, 'PUBLIC_BASE_URL');
  }
});

Deno.test('publicUrls uses PUBLIC_BASE_URL for the UI, the core location otherwise', () => {
  const core = coreLocation('0.0.0.0', 4505, 'denotask');
  assertEquals(publicUrls({ core }), {
    coreUrl: 'http://denotask.localhost:4505',
    functionUrlTemplate: 'http://{name}.denotask.localhost:4505',
  });
  assertEquals(publicUrls({ core, publicBaseUrl: 'https://example.com' }), {
    coreUrl: 'https://denotask.example.com',
    functionUrlTemplate: 'https://{name}.denotask.example.com',
  });
  assertEquals(
    publicUrls({ core, publicBaseUrl: 'http://example.com:8080' }).functionUrlTemplate,
    'http://{name}.denotask.example.com:8080',
  );
  const env: Record<string, string> = { PUBLIC_BASE_URL: 'https://example.com', PORT: '4505' };
  const config = buildConfig((key) => env[key]);
  assertEquals(config.publicBaseUrl, 'https://example.com');
  // The admin keeps talking to the core over the internal location.
  assertEquals(coreRootUrl(config.core), 'http://denotask.localhost:4505');
});

Deno.test('targetUrl builds function and full URLs', () => {
  const core = coreLocation('127.0.0.1', 4505, 'denotask');
  assertEquals(
    targetUrl({ function: 'hello', method: 'GET', path: '/a/b', query: '?x=1' }, core).href,
    'http://hello.denotask.localhost:4505/a/b?x=1',
  );
  assertEquals(
    targetUrl({ function: 'hello', method: 'GET' }, core).href,
    'http://hello.denotask.localhost:4505/',
  );
  assertEquals(
    targetUrl({ url: 'http://example.test/x', method: 'GET', query: 'y=2' }, core).href,
    'http://example.test/x?y=2',
  );
  assertHttpError(() => targetUrl({ function: 'Bad', method: 'GET' }, core));
  assertHttpError(() => targetUrl({ function: 'a', method: 'GET', path: 'x' }, core));
  assertHttpError(() => targetUrl({ url: 'file:///etc/passwd', method: 'GET' }, core));
  assertHttpError(() => targetUrl({ method: 'GET' }, core));
});

Deno.test('the admin process only gets write access to the functions folder', () => {
  const args = adminArgs({ functionsDir: '/srv/functions', webDir: '/srv/web' });
  assertEquals(args.filter((a) => a.startsWith('--allow-write')), [
    '--allow-write=/srv/functions',
  ]);
  // The functions folder is readable explicitly, not only through ./
  assertEquals(args.filter((a) => a.startsWith('--allow-read')), [
    '--allow-read=./,/srv/functions,/srv/web',
  ]);
  assertEquals(args.includes('--allow-run'), false);
  assertEquals(args.some((a) => a.startsWith('--allow-run')), false);
  assertEquals(args.at(-1), 'admin/index.ts');
  assertEquals(adminArgs({ functionsDir: 'f', webDir: 'w', watch: true })[1], '--watch');
});

Deno.test('static content types', () => {
  assertEquals(contentType('index.html'), 'text/html; charset=utf-8');
  assertEquals(contentType('assets/app-x.js'), 'text/javascript; charset=utf-8');
  assertEquals(contentType('a.woff2'), 'font/woff2');
  assertEquals(contentType('a.unknown'), 'application/octet-stream');
});

Deno.test('the denotask d.ts declares every export of api/handler.ts', async () => {
  const source = await Deno.readTextFile('api/handler.ts');
  const names = new Set<string>();
  for (
    const [, name] of source.matchAll(
      /^export\s+(?:async\s+)?(?:function|const|let|class|enum)\s+(\w+)/gm,
    )
  ) {
    names.add(name);
  }
  for (const [, list] of source.matchAll(/^export\s+(?:type\s+)?\{([^}]+)\}/gm)) {
    for (const name of list.split(',').map((n) => n.trim().split(/\s+as\s+/).at(-1)!)) {
      if (name) names.add(name);
    }
  }
  for (const expected of ['handleRequest', 'CWD', 'HttpStatus', 'DenotaskRequest']) {
    assertEquals(names.has(expected), true, `parser missed ${expected}`);
  }
  assertStringIncludes(DENOTASK_DTS, "declare module 'denotask'");
  for (const name of names) {
    assertEquals(
      new RegExp(`export (?:type|function|const|enum) ${name}\\b`).test(DENOTASK_DTS),
      true,
      `d.ts lacks ${name}`,
    );
  }
});

Deno.test('the denotask d.ts HttpStatus matches types.ts', () => {
  for (const [key, value] of Object.entries(HttpStatus)) {
    if (typeof value !== 'number') continue;
    assertStringIncludes(DENOTASK_DTS, `${key} = ${value},`);
  }
  const declared = DENOTASK_DTS.match(/enum HttpStatus \{([^}]+)\}/)![1].match(/=/g)!.length;
  assertEquals(declared, Object.values(HttpStatus).filter((v) => typeof v === 'number').length);
});

Deno.test('launcher folders must lie inside the working directory and contain no comma', () => {
  const cwd = '/srv/app';
  assertEquals(checkDir('LOCAL_TASK_DIR', '/srv/app/functions', cwd), undefined);
  assertEquals(checkDir('LOCAL_TASK_DIR', '/srv/app/a/b', cwd), undefined);
  assertEquals(checkDir('LOCAL_TASK_DIR', '/srv/app/..functions', cwd), undefined);
  for (const dir of ['/srv/app', '/srv', '/srv/other', '/tmp/functions']) {
    assertStringIncludes(checkDir('LOCAL_TASK_DIR', dir, cwd)!, 'inside the working directory');
  }
  assertStringIncludes(checkDir('ADMIN_WEB_DIR', '/srv/app/a,b', cwd)!, 'comma');
});

Deno.test('a functions folder that cannot be created answers 500 instead of crashing', async () => {
  // Unit tests run without --allow-write, so creating the folder fails.
  const store = new FunctionStore(`/nonexistent-${crypto.randomUUID()}/functions`);
  const error = await assertRejects(() => store.listFunctions(), HttpError);
  assertEquals(error.status, 500);
  assertStringIncludes(error.message, 'LOCAL_TASK_DIR');
  assertEquals((await assertRejects(() => store.createFunction('x'), HttpError)).status, 500);
});

Deno.test('static responses forbid framing and sniffing', () => {
  assertEquals(SECURITY_HEADERS['x-frame-options'], 'DENY');
  assertEquals(SECURITY_HEADERS['content-security-policy'], "frame-ancestors 'none'");
  assertEquals(SECURITY_HEADERS['x-content-type-options'], 'nosniff');
});
