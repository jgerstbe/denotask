# denotask web

Admin UI for denotask: React 19, antd, TanStack Router/Query/Store, i18n (EN/DE), Monaco editor
(bundled locally) and Prettier standalone formatting. Built with
[Vite+](https://viteplus.dev) (`vp`: Vite, Vitest, Oxlint, Oxfmt in one toolchain).

## Requirements

Everything runs through `pkgx`. Vite+ 1.9 needs Node `^22.18 || ^24.11`, so pin Node 24 (the pkgx
default Node may be older). `pnpm` is the package manager (`pnpm-lock.yaml`, catalog in
`pnpm-workspace.yaml`); `vp` itself comes from the local `vite-plus` dev dependency.

## Commands

Run from `web/`:

```sh
pkgx +node@24 pnpm install      # install dependencies
pkgx +node@24 pnpm dev          # vp dev  (http://localhost:5173)
pkgx +node@24 pnpm check        # vp check: format + lint + type-aware type check
pkgx +node@24 pnpm fix          # vp check --fix: apply formatting / lint fixes
pkgx +node@24 pnpm test         # vp test run (Vitest)
pkgx +node@24 pnpm build        # tsc -b && vp build -> web/dist
pkgx +node@24 pnpm preview      # vp preview (serve web/dist)
```

Any `vp` subcommand can also be called directly: `pkgx +node@24 pnpm exec vp <cmd>`.

## Dev proxy

`vp dev` proxies `/api`, `/ws` and `/logs` (WebSocket enabled) to the admin server at
`http://127.0.0.1:4506`. Override with `DENOTASK_ADMIN_URL=http://host:port`.

## Layout

```
src/
  main.tsx, App.tsx          entry; ConfigProvider (theme/locale), QueryClient, TabRuntimeProvider,
                             LogConnectionRoot, router
  router.tsx                 code-based TanStack Router routes
  layout/AppLayout.tsx       antd Layout with sider nav, language + theme toggle
  pages/                     Settings, Logs, placeholder, 404
  pages/functions/           server functions list + workspace (admin file API storage)
  pages/tabs/                browser tab projects list + workspace (IndexedDB storage), zip import
  pages/proxy/               browser proxy list, create/edit form, target test, CORS hint
  api/                       admin API calls (admin.ts) + TanStack Query hooks (hooks.ts)
  logs/                      global log store (pushLogEvent, tabsStore), singleton /logs connection
  projects/                  IndexedDB database (projectDb.ts, v2: projects + proxies stores), zip
                             export/import (zip.ts)
  runtime/                   browser tab runtime: TabRuntimeProvider (app root), tabRuntime.ts
                             (worker per tab), tabConnection.ts (/ws registration, reconnect)
  runtime/bundler/           esbuild-wasm bundling, import rewriting (npm/jsr/bare -> esm.sh)
  runtime/worker/            `denotask` shim compiled into every tab bundle
  proxy/                     browser proxies: IndexedDB store (proxyDb.ts), fetch forwarding
                             (forward.ts), ProxyRuntimeManager + proxyRuntimeStore (proxyRuntime.ts)
  components/Workspace/      shared workspace UI (file tree, editor tabs, logs, sender) with a
                             storage adapter (server function or browser project)
  components/LogViewer/      reusable log table, trace details/drawer, connection indicator
  components/RequestSender/  reusable request sender (Postman light) via /api/send
  components/BodyView/       body rendering (JSON / text / image / hex)
  components/CodeEditor/     lazy Monaco wrapper (local workers, no CDN), denotask types
  components/ApiErrorAlert/  error display for admin API errors
  types/                     copies of the wire types (types.ts) and admin API types
  stores/                    settingsStore (apiKey, baseUrl, language, theme), editorPrefsStore;
                             persisted to localStorage
  i18n/                      i18next setup + en/de dictionaries
  theme/useResolvedTheme.ts  system / light / dark resolution
  lib/api.ts                 fetchJson with Bearer auth + base URL
  lib/ws.ts                  openWs(path): API key via Sec-WebSocket-Protocol
  lib/formatCode.ts          Prettier standalone (TS / JS / JSON)
  lib/paths.ts, body.ts      name/path validation, body encoding helpers
```

Settings are stored in `localStorage` under `denotask.settings` (API key included, browser only).
Browser tab projects and proxy definitions are stored in IndexedDB (database `denotask`). Running
tabs and proxies live in the page: they survive in-app navigation, but stop when the page is closed.

Tab workers are started from blob URLs and therefore run on the web UI's origin. Before the tab
bundle is imported, a bootstrap (`src/runtime/worker/bootstrap.ts`) hides `indexedDB`, `Worker` and
`SharedWorker` from the worker global, so tab code cannot open the `denotask` database (projects,
proxy targets) or start a fresh unhardened worker. This is hardening, not a sandbox: tab code can
still make same-origin requests (without the API key, which stays in the page's `localStorage`),
so only run tab code you trust.

If the server rejects a registration with "a handler already exists" (another window runs the tab,
or the server still holds this window's previous socket after sleep or a network change), the tab
retries for up to 3 minutes ("waiting for name") instead of failing; other rejections are final.

The wire types in `src/types/wire.ts` and `src/runtime/worker/denotaskShim.ts` are copies of the
root `types.ts`; keep them in sync when the protocol changes (e.g. response `headers` values may be
`string | string[]`, `payload` is optional).

Architecture and request flows (browser tabs, request sender, browser proxy):
`../docs/architecture.md`.
