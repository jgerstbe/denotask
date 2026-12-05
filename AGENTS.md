# AGENTS

## API runtime structure

The API runtime currently stays in `api/` with this minimal layout:

- `api/index.ts` - HTTP entrypoint and routing
- `api/handleTask.ts` - local task execution path
- `api/handleTab.ts` - tab handler routing path
- `api/WebSocketServer.ts` - WS connection and message hub
- `api/handler.ts` - task-side bridge used by user task scripts
- `api/protocol.ts` - wire request/response conversion shared by tasks and tabs
- `api/LogHub.ts` - live log stream behind `/logs`
- `api/task-config.json` - Deno config of spawned task processes (maps the `denotask` specifier)
- `types.ts` - shared request and response contracts

The admin server is a separate process in `admin/` (it never imports core runtime state, only
`types.ts` and `api/protocol.ts`):

- `admin/index.ts` - HTTP entrypoint, routing and API key auth
- `admin/launch.ts` - launcher granting `--allow-write` to `LOCAL_TASK_DIR` only
- `admin/config.ts` - env and core location
- `admin/files.ts` - function folder and file operations with path validation
- `admin/send.ts` - request sender (`/api/send`)
- `admin/proxy.ts` - core HTTP client and `/ws` + `/logs` WebSocket proxy
- `admin/dts.ts` - `denotask` type declarations for the editor
- `admin/static.ts` - static web UI from `ADMIN_WEB_DIR`

Tab clients live in `client/` (CLI processes that connect to `/ws`):

- `client/tabClient.ts` - shared `/ws` registration, reconnect and console packets
- `client/client.ts` - reference tab client (`deno task client`)
- `client/proxy.ts` - tab proxy forwarding requests 1:1 to a local HTTP server (`deno task proxy`)

The web UI lives in `web/` (React 19, antd, TanStack Router/Query/Store, Monaco, i18n EN/DE, built
with Vite+); its build `web/dist` is served by the admin server:

- `web/src/router.tsx`, `web/src/layout/` - routes and app shell
- `web/src/pages/` - functions, tabs, proxy, logs and settings pages
- `web/src/components/` - Workspace (shared editor UI with a storage adapter), CodeEditor,
  LogViewer, RequestSender, BodyView
- `web/src/logs/` - app-wide `/logs` connection and log store
- `web/src/projects/` - browser tab projects in IndexedDB, zip export/import
- `web/src/runtime/` - browser tab runtime (Web Worker per tab, esbuild-wasm bundler, esm.sh
  imports, `denotask` worker shim, `/ws` tab connection)
- `web/src/stores/`, `web/src/i18n/`, `web/src/types/` - settings, translations, copies of the wire
  and admin API types (keep them in sync with `types.ts`)

## Architecture reference

Use `docs/architecture.md` as the source of truth for internal behavior and request flow details.

## Example scripts policy

Keep files under `examples/` untouched for dependency mapping.

Reason: examples are user-facing reference tasks and should continue to demonstrate direct Deno
package imports.

## Local command execution policy

Use `pkgx` to run all local Deno commands in this repository.

Examples:

- `pkgx deno task start`
- `pkgx deno task start:admin`
- `pkgx deno task proxy --target http://localhost:3000 --tab my-app`
- `pkgx deno task check`
- `pkgx deno task lint`
- `pkgx deno task test`
- `pkgx deno task test:e2e`

## Frontend command policy

Run frontend commands from `web/` with pnpm through pkgx, pinned to Node 24 (Vite+ needs Node
`^22.18 || ^24.11`). The toolchain is Vite+ (`vp`: Vite, Vitest, Oxlint, Oxfmt); `vp` comes from the
local `vite-plus` dev dependency.

- `pkgx +node@24 pnpm install`
- `pkgx +node@24 pnpm dev` (Vite dev server on port 5173, proxies `/api`, `/ws`, `/logs` to the
  admin server on 4506)
- `pkgx +node@24 pnpm check` (format, lint, type check)
- `pkgx +node@24 pnpm fix`
- `pkgx +node@24 pnpm test`
- `pkgx +node@24 pnpm build` (-> `web/dist`)

Deno tasks do not cover `web/` (it is excluded in `deno.json`).
