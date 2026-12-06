# denotask architecture

This document explains the internal runtime flow of denotask: the core runtime (`api/`), the admin
server (`admin/`), the tab clients (`client/`) and the web UI (`web/`).

## Scope

Included:

- HTTP entrypoint and routing
- Local task execution pipeline
- Tab handler WebSocket pipeline
- IPC handshake between server and spawned task runtime
- Data contracts and response normalization
- Live log stream (`/logs`)
- Admin server (`admin/`): web UI, function file API, request sender, WebSocket proxy
- Tab clients (`client/`): reference client and CLI tab proxy
- Web UI (`web/`): server function workspace, browser tabs, browser proxy, log viewer, request
  sender

## Core components

### 1. HTTP and route orchestration

File: `api/index.ts`

Responsibilities:

- Loads environment variables via `dotenv`
- Creates and starts the HTTP listener
- Interprets host/path to decide runtime branch
- Creates the trace id and builds the `WireRequest` (`api/protocol.ts`); reading the body never
  fails on odd content, but bodies above `MAX_BODY_BYTES` (default 10 MB) are answered with `413`
  (checked against `content-length` first and again while streaming)
- Publishes `request` and `response` events to the log hub
- Delegates to:
  - `handleLocalTask` for `<name>.<FUNCTIONS_SUBDOMAIN>` when `<LOCAL_TASK_DIR>/<name>` exists or no
    tab handler is registered for `<name>`
  - `handleTabTask` for `<name>.<FUNCTIONS_SUBDOMAIN>` when a tab handler is registered and there is
    no task folder
- Exposes and protects `/ws` endpoint for generic WebSocket clients (`TAB_TOKENS` or
  `ADMIN_API_KEYS`)
- Exposes and protects `/logs` (`ADMIN_API_KEYS` only)
- Exposes IPC upgrade path `/ws?clientId=<id>&key=<key>` for spawned local task runtimes

### 2. Local task executor

File: `api/handleTask.ts`

Responsibilities:

- Resolves task folder from `<LOCAL_TASK_DIR>/<taskUrl>`
- Resolves entrypoint in this order:
  1. `index.ts`
  2. `index.js`
- Announces temporary IPC client credentials via `WebSocketServer.announceClient`
- Spawns task process with `deno run --config=api/task-config.json`, which maps the `denotask`
  specifier to `api/handler.ts` for task folders anywhere on disk (relative imports keep working)
- Waits for WebSocket client connection and matching task response
- Applies `TASK_TIMEOUT_MS` (default 5000 ms) to the whole task lifecycle and kills the task process
  on timeout
- Fails fast with `502` when the task process exits without responding
- Returns the response as soon as the task answered, without waiting for the process to exit; a
  process still running `min(1000 ms, TASK_TIMEOUT_MS)` after its response (an interval, a server,
  an open socket) is killed with `SIGKILL`
- Logs task stdout, stderr and non-zero exit codes (or the kill after the response) once the process
  is gone, detached from the request
- Builds the HTTP response with `toHttpResponse` (`api/protocol.ts`, default mime `text/html`)
- Adds `X-DENOTASK-TRACE-ID` header

### 3. Tab task forwarder

File: `api/handleTab.ts`

Responsibilities:

- Looks up registered tab handler client ID from in-memory map
- Uses `sendReceiveTask` to forward request over WebSocket, with `TASK_TIMEOUT_MS`; fails fast with
  `502` when the handler disconnects meanwhile
- Builds the HTTP response with `toHttpResponse` (default mime `text/plain`), including the
  `X-DENOTASK-TRACE-ID` header

### 4. WebSocket lifecycle and routing hub

File: `api/WebSocketServer.ts`

Responsibilities:

- Manages connected clients in memory
- Emits client connection events using `Evt`
- Stores tab-to-client registrations; rejects names that are not a lowercase DNS label, belong to a
  task folder or are already taken, and closes a rejected client's socket with code `1008`; the
  reasons (`a handler already exists`, `a task with this name already exists`, ...) are stable and
  always part of the close reason (a long tab name is dropped from it instead)
- Upgrades tab clients with `idleTimeout: 30` (Deno's default, made explicit): Deno pings a silent
  connection after 15 s and closes it when no pong arrives within another 15 s, so the tab of a dead
  client is freed after about 30 s
- Stores one-time IPC registration credentials for spawned task runtimes
- Parses and validates incoming WebSocket messages with `zod`
- Routes messages to per-client event buses
- Forwards `console` packets to the log hub, tagged with the client's task or tab name, and
  publishes the tab list on every registration and removal
- Accepts a console packet's `requestId` as `traceId` only for requests the client handles: the one
  request of a task process, or a tab request in flight (and up to 2 s after its response). Other
  ids are dropped and the line is logged without trace, so a client cannot write into other traces

### 5. Task-side runtime bridge

File: `api/handler.ts`

Responsibilities:

- Provides `handleRequest` API used by task scripts
- Connects spawned task process to server IPC endpoint
- Receives task request from server
- Rehydrates `request.url` into `URL` and `request.headers` into `Headers`
- Patches `console.log/info/warn/error/debug`: output still goes to stdout/stderr, and each call is
  also sent as a `console` packet (args stringified with `Deno.inspect`); calls before the socket is
  open are queued
- Executes registered task callback; `Uint8Array`/`ArrayBuffer` payloads are sent as base64
- Sends structured response back to server
- Closes socket right after the response, so a task without pending work exits at once; console
  output after the response is therefore not streamed to `/logs`, it only reaches stdout/stderr,
  which the server logs once the process ended or was killed after the grace period
- Is the target of the `denotask` import specifier and re-exports `HttpStatus` and the request and
  response types

### 6. Wire conversion

File: `api/protocol.ts`

- `toWireRequest`: HTTP request to `WireRequest` (see contracts below); throws `BodyTooLargeError`
  above the body limit
- `toHttpResponse`: task or tab response to HTTP response; answers `502` for invalid responses
  (status, headers or base64)
- `requestForLog` / `responseForLog`: log entries with bodies cut to 64 KiB

### 7. Live log hub

File: `api/LogHub.ts`

- Holds the `/logs` subscribers and broadcasts JSON events to all of them; no history
- Sends `hello` and the current `tabs` list to each new subscriber
- Response events are only built (response cloned and read) while someone listens
- A subscriber with more than 8 MB unsent data (`bufferedAmount`) is too slow: it is closed with
  `1008` and dropped instead of buffering without limit

### 8. Shared contracts

File: `types.ts`

Key types:

- `WireRequest` (over the wire) and `DenotaskRequest` (in task code)
- `DenotaskResponse`
- `SimpleDenotaskResponse`
- `WsTaskRequest` (IPC), `WsTabRequest` (tabs), `WsTaskResponse`, `WsConsolePacket`
- `LogEvent` and its members (`/logs`)
- `HttpStatus` enum

### 9. Admin server

Files: `admin/` (separate process, started with `deno task start:admin`)

- `admin/index.ts`: entrypoint, routing, `ADMIN_API_KEYS` authentication of `/api/*`
- `admin/config.ts`: env (`ADMIN_*` and the core's `HOSTNAME`, `PORT`, `FUNCTIONS_SUBDOMAIN`,
  `LOCAL_TASK_DIR`, `TASK_TIMEOUT_MS`) and the core location
- `admin/files.ts`: function folders and files inside `LOCAL_TASK_DIR` (validation, symlink checks);
  a missing folder is created on demand, one that cannot be created answers `500` JSON
- `admin/send.ts`: request sender (`POST /api/send`)
- `admin/proxy.ts`: HTTP client for the core and the `/ws` + `/logs` WebSocket proxy
- `admin/dts.ts`: type declarations of the `denotask` specifier for the editor
- `admin/static.ts`: the built web UI (`ADMIN_WEB_DIR`, default `web/dist`)
- `admin/launch.ts`: launcher that grants write access to `LOCAL_TASK_DIR` only; `LOCAL_TASK_DIR`
  and `ADMIN_WEB_DIR` must resolve to folders strictly inside the working directory (the core only
  reads `./`) and contain no comma, otherwise it exits with `1` and the reason

The admin server shares no state with the core. It imports only pure helpers and types (`types.ts`,
`api/protocol.ts`) and reaches the core over HTTP and WebSocket. Function changes take effect
without any notification: the core spawns a new process per request, so the next request runs the
saved code.

Reaching the core: the core routes by `Host` (`<FUNCTIONS_SUBDOMAIN>.<host>` for `/ws` and `/logs`,
`<name>.<FUNCTIONS_SUBDOMAIN>.<host>` for functions), but Deno ignores a custom `Host` header in
`fetch` and `new WebSocket`. The admin therefore uses a `Deno.createHttpClient` with the core's
`HOSTNAME:PORT` as HTTP proxy: requests are sent in absolute form
(`GET http://hello.denotask.localhost:4505/ HTTP/1.1`), so the core sees the virtual host without
any DNS lookup of that name. When `HOSTNAME` is an IP address (`127.0.0.1`, `0.0.0.0`, `::`) the
virtual base host is `localhost`; wildcard addresses are connected to over loopback.

Public URLs: `GET /api/config` returns `coreUrl` and `functionUrlTemplate` for links in the UI. With
`PUBLIC_BASE_URL` (an origin, validated at startup, invalid values exit with `1`) they are
`<protocol>//<FUNCTIONS_SUBDOMAIN>.<host>` and `<protocol>//{name}.<FUNCTIONS_SUBDOMAIN>.<host>`;
unset, they are the internal virtual URLs above. The admin's own requests to the core never use
`PUBLIC_BASE_URL`.

#### Admin API

All `/api/*` routes need `Authorization: Bearer <ADMIN_API_KEYS entry>` (`401` missing, `403` wrong,
`503` when `ADMIN_API_KEYS` is unset). Errors are JSON `{ "error": string }`. Function names are
lowercase DNS labels (`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`). File paths are relative and `/`
separated; absolute paths, `.`/`..`, hidden (dot) segments, backslashes and control characters give
`400`. Paths whose real path (after symlinks) leaves `LOCAL_TASK_DIR` give `403`. Files are limited
to 1 MB (`413`).

| Route                                                    | Result                                                                              |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `GET /api/config`                                        | `{ functionsSubdomain, coreUrl, functionUrlTemplate, timeoutMs, functionsDir }`     |
| `GET /api/functions`                                     | `[{ name, entry, fileCount, mtime }]` (`mtime` epoch ms)                            |
| `POST /api/functions` `{ name }`                         | `201 { name }`, folder with an `index.ts` template; `409` if taken                  |
| `DELETE /api/functions/:name`                            | `204`, recursive                                                                    |
| `GET /api/functions/:name/files`                         | `[{ path, size, mtime }]`, recursive, sorted; hidden files and symlinks are skipped |
| `GET /api/functions/:name/files/<path>`                  | raw text (`text/plain; charset=utf-8`), `404`                                       |
| `PUT /api/functions/:name/files/<path>`                  | raw body, `{ path, size, mtime }`; creates parent folders                           |
| `DELETE /api/functions/:name/files/<path>`               | `204`; removes parent folders that became empty                                     |
| `POST /api/functions/:name/files/<path>?renameTo=<path>` | `{ path }`; `409` if the target exists                                              |
| `GET /api/types`                                         | `text/plain` d.ts with `declare module 'denotask'`                                  |
| `POST /api/send`                                         | see below                                                                           |

`POST /api/send` takes `{ function?, url?, method, path?, query?, headers?, body?, bodyBase64? }`.
`function` targets `http://<function>.<FUNCTIONS_SUBDOMAIN>.<host>:<PORT><path>?<query>` on the
core; `url` is used as is (plus `query`), through the core client when host and port belong to the
core. `bodyBase64` wins over `body`; GET and HEAD are sent without body. The answer is
`{ status, statusText, headers, body?, bodyBase64?, durationMs, traceId? }`: text and JSON content
types (and responses without one) that are valid UTF-8 come back as `body`, everything else as
`bodyBase64`. The request times out after `TASK_TIMEOUT_MS` + 5 s (`504`); a failed connection gives
`502`.

`/ws` and `/logs` on the admin need an `ADMIN_API_KEYS` key (`Authorization` header, or the
`Sec-WebSocket-Protocol` entry browsers send; tab tokens get `403`, CLI tab clients connect to the
core directly) and are then proxied to the same path on the core root host, with the key as
`Authorization` header. Everything else is the static web UI: files from `ADMIN_WEB_DIR`, hashed
files under `assets/` with `cache-control: public, max-age=31536000, immutable`, other paths falling
back to `index.html` (`no-cache`), and a `503` hint when there is no build. Static files need no
key. Every static response carries `X-Frame-Options: DENY`,
`Content-Security-Policy: frame-ancestors 'none'` (the only CSP directive, so Monaco, esbuild-wasm,
blob workers and esm.sh imports keep working) and `X-Content-Type-Options: nosniff`.

### 10. Tab clients

Files: `client/` (separate CLI processes, outside the core)

- `client/tabClient.ts`: shared `/ws` client: `.env` fallback, token choice (`TAB_TOKEN`, else the
  first `TAB_TOKENS` or `ADMIN_API_KEYS` entry), registration, concurrent answers, `console`
  packets, clean close on Ctrl+C. A `1008` rejection or a connection that never registered stops the
  client with exit code `1`; with `reconnect` a drop after a registration reconnects with
  exponential backoff (1 s up to 30 s). The one exception is the rejection
  `a handler already
  exists`: the server may still hold the dead connection of this very client
  (until its idle timeout of about 30 s), so the client logs `waiting for tab name to become free`
  and retries with backoff (1 s up to 15 s) for up to 3 minutes before it gives up. The token is
  sent as `Authorization: Bearer` header, never in the URL (see "WebSocket authentication"), so a
  `DENOTASK_WS_URL` with a query is used as is.
- `client/client.ts`: reference tab answering every request with a text (`deno task client`)
- `client/proxy.ts`: tab proxy (`deno task proxy --target <url> --tab <name>`). Forwards every
  `WireRequest` with `fetch` to `<target><path><query>`: method, headers without hop-by-hop headers,
  `host`, `content-length` and `accept-encoding` (fetch sets them), plus `x-forwarded-host` and
  `x-forwarded-proto`, and the raw `bodyBase64` bytes. Redirects are not followed. The answer keeps
  status and headers (without hop-by-hop headers, `content-length` and `content-encoding`, since
  fetch decodes the body); text-like valid UTF-8 bodies become a string payload, everything else
  `encoding: 'base64'`; an empty body is sent without `payload`, so no content type is added.
  Several `set-cookie` headers (`Headers.getSetCookie()`) are sent as an array. A failing target
  gives `502`. Each request is logged as `METHOD path -> status (ms)` locally and as a `console`
  packet (tagged with the request id).

### 11. Web UI

Files: `web/` (React 19, antd, TanStack Router/Query/Store, Monaco, i18n EN/DE, built with Vite+).
The build (`web/dist`) is served by the admin server; the browser only talks to the admin origin
(`/api`, `/ws`, `/logs`). See `web/README.md` for commands and the file layout.

- `src/main.tsx`, `src/App.tsx`: providers (antd `ConfigProvider` with theme and locale,
  `QueryClient`, `TabRuntimeProvider`, the `/logs` connection root) around the router
- `src/router.tsx`: code-based TanStack Router routes `/functions`, `/functions/$name`, `/tabs`,
  `/tabs/$name`, `/proxy`, `/logs`, `/settings` inside `layout/AppLayout.tsx`
- `src/stores/`: TanStack Stores; `settingsStore` (API key, base URL, language, theme) and editor
  preferences are persisted to `localStorage`
- `src/lib/api.ts`, `src/api/`: `fetchJson` with `Authorization: Bearer <API key>`, admin API calls
  and TanStack Query hooks; `src/lib/ws.ts` opens WebSockets with the API key as
  `Sec-WebSocket-Protocol` entry (see "WebSocket authentication")
- `src/logs/`: one app-wide `/logs` connection (reconnect with backoff, restarts when the key
  changes) feeding `logStore`; events are grouped by `traceId` into request/response/console traces.
  The store also takes `browser` events for what the core never sees (bundle errors, worker crashes,
  rejected registrations). `tabsStore` holds the core's current tab list.
- `src/components/`: `LogViewer` (table, trace drawer, connection indicator), `RequestSender`
  (Postman light, through `POST /api/send`), `BodyView` (JSON/text/image/hex), `CodeEditor` (lazy
  Monaco with local workers, Prettier standalone formatting, `denotask` types from `/api/types`) and
  `Workspace` (file tree, editor tabs, logs and sender)
- Workspace adapter (`components/Workspace/storage.ts`): the same workspace UI edits either a server
  function (`pages/functions/useFunctionStorage.ts`, admin file API, written into `LOCAL_TASK_DIR`)
  or a browser tab project (`pages/tabs/useProjectStorage.ts`, IndexedDB)
- `src/projects/`: browser tab projects in IndexedDB (database `denotask` v2, store `projects`:
  name, files as path -> text, mtimes, autostart) and zip export/import (`fflate`; one folder per
  project plus a `denotask-projects.json` manifest, with rename/overwrite/skip on conflicts)
- `src/runtime/`: the tab runtime (below)
- `src/proxy/`: the browser proxy (below); its definitions use the `proxies` store of the same
  database
- `src/types/`: copies of the wire types of `types.ts` and of the admin API types

#### Browser tabs

A browser tab project (multi-file, entry `index.ts` or `index.js`) is a tab whose name is the
project name. `TabRuntimeProvider` is mounted above the router, so running tabs survive in-app
navigation; projects with autostart start on page load.

- Bundling (`runtime/bundler/`): esbuild-wasm (wasm served from the build, no CDN) bundles the
  project from memory into one ES module. Relative imports resolve to project files, `denotask` to
  the worker shim, `npm:` and bare specifiers to `https://esm.sh/<pkg>`, `jsr:` to
  `https://esm.sh/jsr/<pkg>`; URLs stay external and are loaded by the worker at runtime, `node:`
  builtins are not available.
- Worker shim (`runtime/worker/denotaskShim.ts`): the `denotask` module inside the worker, mirroring
  `api/handler.ts` (`handleRequest`, `HttpStatus`, `CWD = '/'`, `URL`/`Headers` rehydration, base64
  for binary payloads, `500` on errors) and capturing `console.*` per request (best effort for
  concurrent requests after an `await`).
- Worker bootstrap (`runtime/worker/bootstrap.ts`): each worker starts from a small bootstrap module
  (blob URL) that hides `indexedDB`, `Worker` and `SharedWorker` on the worker global (own property
  and prototype accessors) and only then loads the bundle (second blob URL) with a dynamic
  `import()`, so neither the project nor its esm.sh imports see them. A failed import is rethrown so
  it reaches the worker's `onerror`.
- Runtime (`runtime/tabRuntime.ts`, `runtime/tabConnection.ts`): one module Web Worker per running
  tab and one `/ws` socket per tab on the main thread. Requests go to the worker, responses and
  console packets go back over the socket. Saving re-bundles and swaps the worker without touching
  the socket (the registration is kept); the old worker finishes in-flight requests until the
  request timeout. A bundle error keeps the old worker. Unexpected closes reconnect with backoff. A
  `1008` close with `a handler already exists` is not final (another window runs the tab, or the
  server still holds this page's previous socket after sleep or a network change): the tab stays
  `connecting` with a "waiting for name" status and retries with backoff (up to 10 s) for up to 3
  minutes. Every other `1008` reason (invalid name, a server function with this name, ...) stops the
  tab with the server's reason. Browser proxies share this connection logic.

#### Browser proxy

The proxy page (`/proxy`) publishes an HTTP server reachable from the browser as a tab, like
`client/proxy.ts` but without a CLI.

- Storage (`src/proxy/proxyDb.ts`): proxy definitions (tab name, target base URL, autostart, header
  overrides, follow redirects) live in the `proxies` store of the `denotask` IndexedDB (database
  version 2; the v1 → v2 upgrade only adds the store and keeps existing projects). A proxy and a
  browser tab project share the tab namespace, so only one of both can be registered per name.
- Runtime (`src/proxy/proxyRuntime.ts`): `ProxyRuntimeManager` is created next to the tab runtime by
  `TabRuntimeProvider` (app root, autostart on page load). Each running proxy is a `TabConnection`
  on the main thread (no worker) with its state in a separate `proxyRuntimeStore` (projects use
  `tabRuntimeStore`). Saving a running proxy applies the new settings without re-registering.
- Forwarding (`src/proxy/forward.ts`): every request is sent with `fetch` to `<target><path><query>`
  (`mode: 'cors'`, `credentials: 'omit'`, `cache: 'no-store'`, exact body bytes) and the answer goes
  back as a tab response (status, readable headers, text or base64 body, no payload for an empty
  body). Hop-by-hop headers are removed, `x-forwarded-host` and `x-forwarded-proto` are added, then
  the header overrides are applied (an empty value removes a header). Requests run concurrently;
  each sends one console line like the CLI proxy (`info`, `warn` >= 400, `error` >= 500), plus an
  `error` line for failures and a `warn` line when a `Cookie` header had to be dropped.
- Failures: unreachable target or CORS rejection → `502` with a CORS hint (also shown on the page as
  the last error); no answer within `TASK_TIMEOUT_MS` + 1 s → `504`; `CONNECT`, `TRACE` and `TRACK`
  (which `fetch` refuses) → `501`; with "follow redirects" off, a redirect → `502`.
- The proxy form has a "test target" button (`src/pages/proxy/proxyTools.ts`): a simple CORS `GET /`
  and one with an `x-forwarded-host` header (preflight), reporting the status and the readable
  response headers or the failure. The page also shows the equivalent CLI command.

Limitations come from the browser: the target must allow the UI origin with CORS, including the
preflight (and expose the response headers it needs via `Access-Control-Expose-Headers`); forbidden
request headers (`host`, `cookie`, `origin`, `referer`, `sec-*`, `proxy-*`, ...) cannot be set and
are dropped; `set-cookie` is never readable; redirect responses are opaque to scripts, so "follow
redirects" is on by default and returns the final response; Chrome's Private Network Access rules
may block requests from the UI origin to private or local addresses. For full 1:1 forwarding
(cookies, `set-cookie`, redirects passed through) use the CLI proxy.

## Runtime flows

## Flow A: Local task execution

```mermaid
sequenceDiagram
  participant C as HTTP Client
  participant S as denotask Server api/index.ts
  participant L as handleLocalTask
  participant W as WebSocketServer
  participant P as Spawned Task Process
  participant H as handler.ts in task process

  C->>S: HTTP request to task.functionsSubdomain.domain
  S->>L: handleLocalTask request
  L->>W: announceClient get clientId key
  L->>P: spawn deno run task index.ts or index.js
  P->>H: boot handler runtime with args
  H->>S: WS upgrade to ws host ws path with clientId key
  S->>W: upgradeAndHandleIpc
  W-->>L: client connected event
  L->>W: send task payload with request id
  W->>H: forward request
  H->>H: run registered callback
  H->>W: send response with requestId
  W-->>L: client message event
  H->>H: close IPC socket
  L-->>S: build HTTP response
  S-->>C: status headers payload
  L->>P: SIGKILL if still running after min(1000 ms, TASK_TIMEOUT_MS)
  P-->>L: exit, stdout and stderr are logged
```

## Flow B: Tab handler execution

```mermaid
sequenceDiagram
  participant C as HTTP Client
  participant S as denotask Server api/index.ts
  participant T as handleTabTask
  participant W as WebSocketServer
  participant X as External WS Handler client.ts or proxy.ts

  X->>S: WS connect to ws endpoint with bearer token
  S->>W: upgradeAndHandleWs
  X->>W: registerHandler message with tab key
  W->>W: reject if a task folder or handler has the name
  W->>W: store tab to clientId

  C->>S: HTTP request to name.FUNCTIONS_SUBDOMAIN without task folder
  S->>T: handleTabTask request
  T->>W: getHandlingClient tab
  T->>W: sendReceiveTask request id
  W->>X: forward request packet
  X->>W: response packet with same requestId
  W-->>T: response event
  T-->>S: normalize payload and mime
  S-->>C: HTTP response
```

## Flow C: Live log stream

```mermaid
sequenceDiagram
  participant A as Admin client
  participant S as denotask Server api/index.ts
  participant G as LogHub
  participant W as WebSocketServer
  participant P as Task process or tab client

  A->>S: WS connect to logs endpoint with admin key
  S->>G: subscribe
  G-->>A: hello and current tabs
  S->>G: request event with traceId
  P->>W: console packet with requestId
  W->>G: console event with traceId and target
  S->>G: response event with status and durationMs
  G-->>A: every event as JSON
  W->>G: tabs event on tab register or removal
```

## Flow D: Admin server

```mermaid
sequenceDiagram
  participant B as Browser web UI
  participant A as Admin server admin/index.ts
  participant F as LOCAL_TASK_DIR
  participant S as denotask Server api/index.ts

  B->>A: PUT /api/functions/name/files/index.ts with admin key
  A->>F: validate path, realpath check, write file
  B->>A: POST /api/send function name
  A->>S: HTTP via core client, Host name.FUNCTIONS_SUBDOMAIN.host
  S->>S: spawn task with the saved code
  S-->>A: response with trace id
  A-->>B: status headers body or bodyBase64 durationMs traceId

  B->>A: WS /logs or /ws, key in Sec-WebSocket-Protocol
  A->>S: HTTP preflight without upgrade
  S-->>A: 426 when authenticated, else 401 403 503
  A-->>B: upgrade, or the core status
  A->>S: WS to FUNCTIONS_SUBDOMAIN.host same path and query
  B->>A: messages, buffered until the core socket is open
  A->>S: relayed messages
  S-->>A: events or close 1008 with reason
  A-->>B: relayed messages and close code and reason
```

The WebSocket proxy first sends a plain HTTP request to the core path: without an upgrade header the
core answers `426` once authentication passed, so `401`/`403`/`503` reach the caller as HTTP status.
The browser socket is then upgraded right away while the core socket connects; messages are buffered
in both directions until the other side is open. A close on one side closes the other with the same
code and reason (`1005` closes without code, `1006` becomes `1011`), so the `1008` reason of a
rejected tab registration reaches the browser.

## Flow E: Browser tab

```mermaid
sequenceDiagram
  participant U as Web UI main thread
  participant K as Tab worker
  participant A as Admin server
  participant S as denotask Server api/index.ts
  participant C as HTTP Client

  U->>U: load project from IndexedDB, bundle with esbuild-wasm
  U->>K: start module worker from blob URL (bootstrap hides indexedDB, Worker, then imports bundle)
  U->>A: WS /ws, admin key in Sec-WebSocket-Protocol
  A->>S: WS proxy to FUNCTIONS_SUBDOMAIN.host/ws
  U->>S: registerHandler tab via admin proxy
  S-->>U: Successfully set as handler, or close 1008 with reason (name busy: retried up to 3 min)

  C->>S: HTTP request to tab.FUNCTIONS_SUBDOMAIN.host
  S->>U: request packet with requestId via admin proxy
  U->>K: request message
  K->>K: run handleRequest callback, capture console
  K-->>U: console and response messages
  U->>S: console packets and response with requestId
  S-->>C: HTTP response
  S->>A: request, console and response events on /logs
  A-->>U: log events for the log viewer

  U->>U: save file, re-bundle
  U->>K: swap worker, socket and registration stay
```

## Flow F: Request sender

```mermaid
sequenceDiagram
  participant B as Web UI RequestSender
  participant A as Admin server admin/send.ts
  participant S as denotask Server api/index.ts
  participant T as Task process or tab

  B->>A: POST /api/send function method path query headers body
  A->>S: fetch via core client, Host name.FUNCTIONS_SUBDOMAIN.host
  S->>T: WireRequest
  T-->>S: response
  S-->>A: HTTP response with X-DENOTASK-TRACE-ID
  A-->>B: status headers body or bodyBase64 durationMs traceId
  B->>B: open the trace of traceId in the log viewer
```

## Flow G: Browser proxy

```mermaid
sequenceDiagram
  participant C as HTTP Client
  participant S as denotask Server api/index.ts
  participant P as Web UI proxy main thread
  participant X as Target HTTP server

  P->>S: WS /ws via admin proxy, registerHandler tab
  C->>S: HTTP request to tab.FUNCTIONS_SUBDOMAIN.host
  S->>P: request packet with requestId
  P->>X: fetch target path and query, CORS and PNA rules apply, credentials omit
  X-->>P: status headers body, redirects followed by default
  P->>S: response packet, text or base64 body, 502 or 504 on failure
  P->>S: console line per request
  S-->>C: HTTP response
```

## Message contracts

### Request (server to task or tab)

```ts
type WireRequest = {
  url: string; // full URL incl. query
  method: string; // any method, also HEAD and OPTIONS
  headers: Record<string, string>; // lowercased names
  body?: unknown; // parsed JSON for JSON types, string for text-like types, else undefined
  bodyBase64?: string; // raw body bytes, set whenever the request has a body
};
// IPC to task processes: { id: string; request: WireRequest }
// /ws to tab clients:    { requestId: string; request: WireRequest }
```

Body rules: `application/json` and `*+json` are parsed (invalid JSON stays a string); `text/*`,
`*+xml`, `application/xml`, `application/javascript`, `application/x-www-form-urlencoded`,
`application/graphql` and `application/x-ndjson` are strings; a body without content type is tried
as JSON, then as UTF-8 text; anything else only has `bodyBase64`.

In task code `api/handler.ts` turns this into `DenotaskRequest` with `url: URL` and
`headers: Headers`.

### Response (task or tab to server)

```ts
type WsTaskResponse = {
  requestId: string;
  response: {
    status: number;
    payload?: unknown;
    mime?: string;
    headers?: Record<string, string | string[]>; // an array sends the header once per entry
    encoding?: 'base64';
  };
};
```

- `encoding: 'base64'`: `payload` is the base64 of the raw body; default mime
  `application/octet-stream`
- string `payload`: sent as is; default mime `text/html` (tasks) or `text/plain` (tabs)
- other `payload`: sent as JSON; default mime `application/json`
- no `payload` (or `undefined`): empty body and no added content type (e.g. `204`, redirects)
- `headers` values may be arrays for repeated headers such as `set-cookie`; one header line is sent
  per entry
- `mime` wins over a `content-type` in `headers`; `X-DENOTASK-TRACE-ID` is always set
- `204`, `205` and `304` are sent without body

### Console packet (task or tab to server)

```ts
type WsConsolePacket = {
  type: 'console';
  requestId?: string; // the request being handled, if any
  level: 'log' | 'info' | 'warn' | 'error' | 'debug';
  args: string[];
};
```

The server uses `requestId` as `traceId` of the log event only when the sending client handles that
request (see the WebSocket hub); otherwise the line is published without `traceId`.

### Other packets

- Lifecycle packet (internal): `type` as `OPEN` or `CLOSE`
- Tab registration packet: `{ type: 'registerHandler', tab }`

Validation is performed by `WsTaskSchema` in `WebSocketServer.ts`.

### Log events (`/logs`)

`/logs` is a WebSocket on the root host (`<FUNCTIONS_SUBDOMAIN>.*`, like `/ws`), authenticated with
an `ADMIN_API_KEYS` key (see "WebSocket authentication") and answering `503` without
`ADMIN_API_KEYS`, `426` without upgrade. Each message is one JSON `LogEvent`:

```ts
type LogTarget = { kind: 'task' | 'tab'; name: string };
type LogEvent =
  | { type: 'hello'; ts: number }
  | { type: 'tabs'; tabs: string[] } // on subscribe and on every tab change
  | {
    type: 'request';
    traceId: string;
    ts: number;
    target: LogTarget;
    request: {
      method: string;
      url: string;
      headers: Record<string, string>;
      body?: unknown; // JSON or text (text cut when truncated)
      bodyBase64?: string; // binary bodies, cut to 64 KiB
      size: number;
      truncated?: true;
    };
  }
  | {
    type: 'response';
    traceId: string;
    ts: number;
    target: LogTarget;
    status: number;
    headers: Record<string, string>;
    payload: string; // text, or base64 with encoding
    encoding?: 'base64';
    size: number;
    truncated?: true;
    durationMs: number;
  }
  | {
    type: 'console';
    traceId?: string;
    ts: number;
    target: LogTarget;
    level: 'log' | 'info' | 'warn' | 'error' | 'debug';
    args: string[];
  };
```

`ts` is epoch milliseconds. Bodies and payloads are cut to 64 KiB (`truncated: true`).

## Security and trust boundaries

### Permission boundaries

Server process permissions include:

- network access
- read access to project files
- process spawn for `deno`
- selected environment variable access

Spawned local task process receives narrower read scope:

- task directory
- `handler.ts`
- `types.ts`

It runs with `--config=api/task-config.json` (import map `denotask` -> `./handler.ts`, no lock
file).

The admin server (`deno task start:admin`) runs through `admin/launch.ts`: Deno tasks are static
strings, so the launcher
(`--allow-read=./ --allow-run=deno --allow-env=LOCAL_TASK_DIR,ADMIN_WEB_DIR`) resolves
`LOCAL_TASK_DIR` and `ADMIN_WEB_DIR` from the environment or `.env` and spawns `admin/index.ts`
with:

- `--allow-net`
- `--allow-read=./,<LOCAL_TASK_DIR>,<ADMIN_WEB_DIR>`
- `--allow-write=<LOCAL_TASK_DIR>` (the only process with write access)
- `--allow-env` for its own variables, no `--allow-run`

The core keeps its read-only permissions. Since the core reads with `--allow-read=./`,
`LOCAL_TASK_DIR` has to be inside the project folder for both. The launcher enforces this: both
folders must resolve strictly inside the working directory (not the working directory itself, which
would give write access to `.env` and the runtime) and may not contain a comma (it would split the
permission list); otherwise it exits with `1` and names the variable.

### WebSocket authentication

`/ws` and `/logs` (core and admin proxy) take the bearer token from

- `Authorization: Bearer <token>` (CLI tab clients, Deno's `new WebSocket(url, { headers })`), or
- the `Sec-WebSocket-Protocol` entry `base64url.bearer.denotask.<base64url(token)>` next to
  `denotask.v1` (browsers cannot set `Authorization` on a WebSocket). The server selects only
  `denotask.v1`, so the token is never echoed back. Clients have to offer both entries: with only
  the bearer entry authentication passes, but the server selects no subprotocol and browsers fail
  the handshake.

Tokens in the URL (the former `bearerToken` query parameter) are rejected with `401`: URLs end up in
access logs of reverse proxies and CDNs. Tokens are compared in constant time.

### Authentication boundaries

- `/ws` route accepts the bearer tokens from `TAB_TOKENS` and `ADMIN_API_KEYS` (see "WebSocket
  authentication") and answers `503` when neither is set
- `/logs` route accepts only `ADMIN_API_KEYS` and answers `503` when it is not set
- IPC route uses one-time `clientId` and `key` pair from `announceClient`
- admin `/api/*` accepts only `ADMIN_API_KEYS` (header), its `/ws` and `/logs` proxies also accept
  only `ADMIN_API_KEYS` (checked by the admin, then again by the core); static web UI files are
  public and may not be framed (`X-Frame-Options: DENY`, `frame-ancestors 'none'`)

### Browser tab code runs on the admin UI origin

Browser tab projects (and their esm.sh dependencies, loaded at runtime from `https://esm.sh`) run in
a module Web Worker created from a blob URL, i.e. on the origin of the admin UI. A worker has no
`localStorage`, where the UI keeps the API key (`denotask.settings`), and the key is never posted to
it. Before the bundle is imported, the worker bootstrap (`web/src/runtime/worker/bootstrap.ts`)
hides `indexedDB`, `Worker` and `SharedWorker`, so tab code cannot open the IndexedDB database
`denotask` (all browser tab projects and proxy definitions) or start a nested worker with a fresh,
unhardened global. This is hardening, not a sandbox: the worker still shares the origin and can send
same-origin requests to the admin server (`/api` still needs the key), and other origin-wide APIs
(e.g. Cache Storage) stay reachable. Only run tab code and dependencies you trust, and treat a
compromised esm.sh package like code running in the admin UI.

### Resource limits

- Request bodies of functions and tabs: `MAX_BODY_BYTES` (default 10 MB) → `413`
- Task processes: `TASK_TIMEOUT_MS` for the whole lifecycle, killed `min(1000 ms, TASK_TIMEOUT_MS)`
  after their response
- `/logs` subscribers with more than 8 MB unsent data are disconnected
- Dead tab connections are closed by the WebSocket idle timeout (about 30 s)

## State model

All mutable runtime state is in-memory:

- `clients` map for active sockets
- `handlers` map for tab registrations
- `clientRegistrationList` map for one-time IPC auth
- `/logs` subscribers and the last published tab list in `LogHub`

Implication:

- restart removes all registrations and active state
- horizontal scaling requires shared broker or sticky routing to preserve behavior

## Error and timeout behavior

All responses from task and tab routes carry an `X-DENOTASK-TRACE-ID` header.

| Situation                                   | Status |
| ------------------------------------------- | ------ |
| Neither a task nor a tab handler            | `404`  |
| Missing task script (`index.ts`/`index.js`) | `404`  |
| Task callback throws                        | `500`  |
| Task process exits without a response       | `502`  |
| Tab handler disconnects before answering    | `502`  |
| Invalid response (status, headers, base64)  | `502`  |
| Request body above `MAX_BODY_BYTES`         | `413`  |
| Tab handler disconnected while routing      | `503`  |
| `/ws` without tokens or admin keys          | `503`  |
| `/logs` without `ADMIN_API_KEYS`            | `503`  |
| `/ws` or `/logs` without WebSocket upgrade  | `426`  |
| No answer within `TASK_TIMEOUT_MS`          | `504`  |

Other behavior:

- Invalid WebSocket payloads are logged and rejected
- The server logs one line per request (`METHOD host/path -> status (ms)`); internal IPC upgrades
  from task processes are not logged

## Environment

| Variable              | Default     | Purpose                                                      |
| --------------------- | ----------- | ------------------------------------------------------------ |
| `HOSTNAME`            | `127.0.0.1` | bind address, also used by task processes to connect back    |
| `PORT`                | `4505`      | HTTP and WebSocket port                                      |
| `FUNCTIONS_SUBDOMAIN` | `denotask`  | subdomain namespace                                          |
| `LOCAL_TASK_DIR`      | `examples`  | base folder for task folders                                 |
| `TAB_TOKENS`          | (unset)     | comma separated bearer tokens for tab clients on `/ws`       |
| `ADMIN_API_KEYS`      | (unset)     | comma separated admin keys for `/logs`, also valid on `/ws`  |
| `TASK_TIMEOUT_MS`     | `5000`      | timeout for tasks (whole process lifecycle) and tab requests |
| `MAX_BODY_BYTES`      | `10485760`  | request body limit of functions and tabs (`413` above)       |

Admin server (`admin/`, also reads `HOSTNAME`, `PORT`, `FUNCTIONS_SUBDOMAIN`, `LOCAL_TASK_DIR` and
`TASK_TIMEOUT_MS` to find the core and the functions):

| Variable          | Default     | Purpose                                                   |
| ----------------- | ----------- | --------------------------------------------------------- |
| `ADMIN_HOSTNAME`  | `127.0.0.1` | bind address of the admin server                          |
| `ADMIN_PORT`      | `4506`      | port of the admin server                                  |
| `ADMIN_API_KEYS`  | (unset)     | keys for `/api/*`; unset answers `503`                    |
| `ADMIN_WEB_DIR`   | `web/dist`  | built web UI served by the admin server                   |
| `PUBLIC_BASE_URL` | (unset)     | public origin of the core, base of `GET /api/config` URLs |

`LOCAL_TASK_DIR` and `ADMIN_WEB_DIR` must be folders inside the working directory without commas
(checked by `admin/launch.ts`).

## Design tradeoffs

Strengths:

- simple deployment model
- strong task isolation by process boundary
- explicit message contracts
- straightforward request tracing with request IDs

Current constraints:

- per-request spawn overhead for local tasks
- no persistent queue or retry layer
- shared tab tokens without per-tab rights
- single-node in-memory routing registry

## Extension points

Potential architecture evolution:

- externalize handler and client registries to shared storage
- per-tab rights for tab tokens
- add retry strategies
- add structured error payload schema
- add observability hooks for metrics and tracing
