# denotask

denotask is a lightweight Deno-based function runtime that maps incoming subdomains to local task
folders and executes task scripts on demand.

This repository contains the server runtime, an admin server with a web UI, tab clients (reference
client and CLI proxy) and example tasks.

## Features

- Subdomain-based task routing for local scripts
- Support for both `index.ts` and `index.js` task entrypoints
- Isolated task execution using Deno permissions
- Per-request task process execution with timeout handling
- WebSocket-based IPC between the server and spawned task handler runtime
- Additional tab-based WebSocket routing mode for long-lived external handlers
- Web UI: edit server functions in the browser, send test requests, live logs, browser tabs and
  browser proxies
- CLI tab proxy that publishes a local HTTP server as a tab
- Docker and local runtime options
- Modern Deno project configuration via `deno.json`

## How it works in short

1. Incoming HTTP request is parsed by the server in `api/index.ts`.
2. Hostname pattern decides task mode:
   - `<name>.<FUNCTIONS_SUBDOMAIN>.<base-domain>` runs the local task `<name>`, or forwards to the
     WebSocket tab handler registered as `<name>` when there is no such task
3. For local tasks, denotask spawns a new `deno run` process for the task script and exchanges the
   request and response over WebSocket IPC.
4. Result is converted into an HTTP response and returned to the caller.

For full internals, see `docs/architecture.md`.

## Prerequisites

- Deno installed locally for non-Docker runs
- Docker + Docker Compose for containerized runs
- `*.localhost` resolution (built in on macOS) or a wildcard DNS + reverse proxy setup, see
  [Routing and hostname setup](#routing-and-hostname-setup)

## Configuration

Copy environment template:

```bash
cp .env.example .env
```

Current variables in `.env.example`:

| Variable              | Default     | Purpose                                                     |
| --------------------- | ----------- | ----------------------------------------------------------- |
| `HOSTNAME`            | `127.0.0.1` | bind address, also used by task processes to connect back   |
| `PORT`                | `4505`      | HTTP and WebSocket port                                     |
| `FUNCTIONS_SUBDOMAIN` | `denotask`  | subdomain namespace for local tasks                         |
| `LOCAL_TASK_DIR`      | `examples`  | base folder for task scripts                                |
| `TAB_TOKENS`          | (unset)     | comma separated bearer tokens for tab clients on `/ws`      |
| `ADMIN_API_KEYS`      | (unset)     | comma separated admin keys for `/logs`, also valid on `/ws` |
| `TASK_TIMEOUT_MS`     | `5000`      | timeout in ms for task processes and tab handlers           |
| `MAX_BODY_BYTES`      | `10485760`  | request body limit of functions and tabs, `413` above       |

Admin server and web UI (see [Admin server and web UI](#admin-server-and-web-ui)):

| Variable          | Default     | Purpose                                                   |
| ----------------- | ----------- | --------------------------------------------------------- |
| `ADMIN_HOSTNAME`  | `127.0.0.1` | bind address of the admin server                          |
| `ADMIN_PORT`      | `4506`      | port of the admin server                                  |
| `ADMIN_API_KEYS`  | (unset)     | admin keys (shared with the core), required for the API   |
| `ADMIN_WEB_DIR`   | `web/dist`  | built web UI served by the admin server                   |
| `PUBLIC_BASE_URL` | (unset)     | public origin of the core for links in the UI (see below) |

`PUBLIC_BASE_URL` is the origin the core is reached at from the browser, for example behind a
reverse proxy: `https://example.com` makes the UI link functions and tabs as
`https://<name>.<FUNCTIONS_SUBDOMAIN>.example.com` and show
`wss://<FUNCTIONS_SUBDOMAIN>.example.com/ws` in proxy CLI commands. Only an origin
(`http(s)://host[:port]`) is allowed. Unset, the links use the core's own address
(`http://<name>.<FUNCTIONS_SUBDOMAIN>.localhost:<PORT>` when `HOSTNAME` is an IP address). It only
affects displayed URLs; the admin always talks to the core over `HOSTNAME:PORT`.

Without `TAB_TOKENS` and `ADMIN_API_KEYS`, `/ws` answers `503` and tab handlers are disabled.
Without `ADMIN_API_KEYS`, the live log stream `/logs` answers `503`.

Values from the environment take precedence over `.env`. Other keys in `.env` are ignored.

Example `.env`:

```env
HOSTNAME=0.0.0.0
PORT=4505
FUNCTIONS_SUBDOMAIN='denotask'
LOCAL_TASK_DIR='examples'
TAB_TOKENS='change-me'
```

## Web UI quickstart

1. Configure `.env` (or the environment) for both processes:

   ```env
   LOCAL_TASK_DIR='functions'       # folder inside the project; the UI writes server functions here
   ADMIN_API_KEYS='change-me-admin' # admin API, /logs, and also valid on /ws (browser tabs)
   TAB_TOKENS='change-me-tab'       # optional, for CLI tab clients and proxies
   ```

   Create the folder (`mkdir functions`) or point `LOCAL_TASK_DIR` at an existing one inside the
   project, e.g. `examples` (note that the UI then edits the example files).

2. Build the web UI once (and after frontend changes):

   ```sh
   cd web && pkgx +node@24 pnpm install && pkgx +node@24 pnpm build && cd ..
   ```

3. Start the core and the admin server (two terminals):

   ```sh
   pkgx deno task start        # core, http://*.denotask.localhost:4505
   pkgx deno task start:admin  # admin API + web UI, http://127.0.0.1:4506
   ```

4. Open <http://127.0.0.1:4506>, go to **Settings** and enter one of the `ADMIN_API_KEYS`. The key
   is stored in the browser's `localStorage` only.

Development workflow: keep core and admin running (`pkgx deno task dev:admin` restarts the admin on
changes) and run the Vite dev server with hot reload:

```sh
cd web && pkgx +node@24 pnpm dev   # http://localhost:5173, proxies /api, /ws, /logs to :4506
```

`DENOTASK_ADMIN_URL` overrides the proxy target. See `web/README.md` for checks, tests and the
layout.

What the UI offers:

- **Functions**: create, edit (Monaco with `denotask` types, Prettier formatting), rename and delete
  multi-file server functions in `LOCAL_TASK_DIR`. A saved file is used by the next request (one
  process per request). Each workspace has its own live log view and request sender.
- **Tabs (browser)**: projects that run in the browser as tabs: multi-file, entry `index.ts`, the
  project name is the tab name. Code is bundled with esbuild-wasm (npm/jsr/bare imports via esm.sh)
  and runs in one Web Worker per tab; saving restarts the worker immediately while the tab stays
  registered. Projects live in IndexedDB, with zip export/import and autostart. `console.*` output
  shows up in the log viewer. Tabs keep running while navigating in the UI, but stop when the page
  is closed. If the name is still held (another window, or the page's previous socket after sleep),
  a tab or proxy shows "waiting for name" and retries for up to 3 minutes instead of failing.
- **Proxy (browser)**: publish an HTTP server that the browser can reach as a tab, without a CLI.
  Proxy definitions (target, header overrides, follow redirects, autostart) are stored in IndexedDB;
  requests are forwarded with `fetch` from the page (without credentials), so the target must allow
  the UI origin via CORS, browser-forbidden headers (`host`, `cookie`, ...) are dropped,
  `set-cookie` is never exposed, redirects are followed by default (browsers hide redirect
  responses), and Private Network Access rules may block local targets. A "test target" button
  checks CORS before use; an unreachable target answers `502`, a timeout `504`. Use the
  [CLI proxy](#tab-proxy-cli) for full 1:1 forwarding.
- **Logs**: live requests, responses (status, headers, body, duration) and all `console.*` output of
  functions and tabs, grouped by trace id. Logs are live only, the server keeps no history.
- **Request sender**: a small Postman executed server-side by the admin server, so there are no CORS
  issues; results link to their trace in the log viewer.
- **Settings**: API key, language (English/German), light/dark theme.

## Routing and hostname setup

Routing is purely hostname-based. The server looks at the first two labels of the `Host` header:

| Host pattern                        | Route                                                         |
| ----------------------------------- | ------------------------------------------------------------- |
| `<name>.<FUNCTIONS_SUBDOMAIN>.*`    | local task in `<LOCAL_TASK_DIR>/<name>/`, else tab `<name>`   |
| `<FUNCTIONS_SUBDOMAIN>.*` + `/ws`   | WebSocket endpoint for tab clients (bearer from `TAB_TOKENS`) |
| `<FUNCTIONS_SUBDOMAIN>.*` + `/logs` | live log stream (WebSocket, bearer from `ADMIN_API_KEYS`)     |

Tasks and tabs share one namespace. A tab cannot register a name that is already a task folder, and
if a task folder with a tab's name is created later, the task wins. Everything lives one level below
`<FUNCTIONS_SUBDOMAIN>`, so a single wildcard certificate for `*.<FUNCTIONS_SUBDOMAIN>.<domain>`
covers all tasks and tabs.

Everything after the second label is ignored, so the same server answers for
`hello.denotask.localhost`, `hello.denotask.example.com` and so on.

With the example `.env` above, this request:

`http://weather.denotask.localhost:4505/?lat=59.91&long=10.75`

maps to:

`./examples/weather/index.ts` (or `index.js` fallback)

### Local development

No `/etc/hosts` entries are needed on macOS: the system resolver maps every `*.localhost` name (for
example `hello.denotask.localhost`) to `127.0.0.1` / `::1`. Browsers and `curl` do the same on every
platform.

On Linux, `*.localhost` resolves automatically when `systemd-resolved` is active. Otherwise add each
name you need to `/etc/hosts` (it does not support wildcards):

```
127.0.0.1 denotask.localhost hello.denotask.localhost hello-tab.denotask.localhost
```

You can also skip name resolution and set the `Host` header yourself:

```bash
curl -H "Host: hello.denotask.localhost:4505" "http://127.0.0.1:4505/?name=you"
```

### Deployment behind a reverse proxy

Point wildcard DNS records for `<FUNCTIONS_SUBDOMAIN>.example.com` and
`*.<FUNCTIONS_SUBDOMAIN>.example.com` at the proxy and forward them to denotask's `PORT` with the
original `Host` header preserved. Tasks and tabs are then reachable as
`https://<name>.<FUNCTIONS_SUBDOMAIN>.example.com`, and tab clients connect to
`wss://<FUNCTIONS_SUBDOMAIN>.example.com/ws`.

`HOSTNAME` is also used as the address spawned task processes connect back to
(`ws://HOSTNAME:PORT/ws`), so it must be reachable from the server itself (`0.0.0.0`, `localhost` or
`127.0.0.1`).

## Run with Docker

```bash
docker compose up --build
```

This starts the core runtime (`denotask-core`, `PORT`) and the admin server with the web UI
(`denotask-admin`, `ADMIN_PORT`) from one image that is built once.

Notes:

- The `Dockerfile` has two targets: `full` (default: core, admin and the web UI built in a Node
  stage) and `core` (core runtime only, no admin and no web UI):
  `docker build --target core -t denotask-core .`
- `.env` is mounted into `/app/.env` of both containers
- `./<LOCAL_TASK_DIR>` (default `examples`) is mounted to `/app/<LOCAL_TASK_DIR>`, read-only for the
  core and read-write for the admin; `LOCAL_TASK_DIR` is also passed to both containers, so mount
  and server always use the same folder
- The folder must exist on the host and be writable for the container user `deno` (uid 1993),
  otherwise the admin cannot save functions
- Compose sets `HOSTNAME` and `ADMIN_HOSTNAME` to `0.0.0.0` (Docker sets `HOSTNAME` to the container
  id, which would override `.env`)
- The admin shares the network of the core container (`network_mode: service:denotask-core`), so it
  reaches the core via `127.0.0.1:PORT`; both ports are published on `denotask-core`
- The core runs `deno task start`, the admin `deno task start:admin`

## Run locally

```bash
deno task start
```

With file watching or the inspector:

```bash
deno task dev
deno task start:inspect
```

Direct fallback without tasks:

```bash
deno run --allow-net --allow-read=./ --allow-run=deno --allow-env=HOSTNAME,PORT,FUNCTIONS_SUBDOMAIN,LOCAL_TASK_DIR,TAB_TOKENS,ADMIN_API_KEYS,TASK_TIMEOUT_MS,MAX_BODY_BYTES api/index.ts
```

Useful developer tasks:

```bash
deno task check
deno task lint
deno task fmt:check
deno task test      # unit + integration
deno task test:e2e  # end-to-end, see below
deno task test:all
```

## Admin server and web UI

The web UI (`web/`) edits server functions, sends test requests, shows live logs and runs browser
tabs. It is served by a separate admin process (`admin/`) next to the core:

```bash
# once, and after frontend changes (Node 24 via pkgx)
cd web && pkgx +node@24 pnpm install && pkgx +node@24 pnpm build && cd ..

deno task start        # core, http://*.denotask.localhost:4505
deno task start:admin  # admin + web UI, http://127.0.0.1:4506
deno task dev:admin    # same, restarting on changes in admin/
```

Set `ADMIN_API_KEYS` for both processes (in `.env`) and enter one of the keys on the settings page
of the UI. The admin server reads the core's `HOSTNAME`, `PORT`, `FUNCTIONS_SUBDOMAIN`,
`LOCAL_TASK_DIR` and `TASK_TIMEOUT_MS` from the same `.env` to find the core and the function
folders. For frontend development, `pkgx +node@24 pnpm dev` in `web/` proxies `/api`, `/ws` and
`/logs` to the admin server.

- `/api/*`: function and file API, request sender and `denotask` type declarations, authenticated
  with `Authorization: Bearer <ADMIN_API_KEYS entry>` (contract in `docs/architecture.md`)
- `/ws` and `/logs`: proxied to the core, so the browser only talks to the admin origin; they accept
  only `ADMIN_API_KEYS` (CLI tab clients with `TAB_TOKENS` connect to the core directly)
- everything else: the built UI from `ADMIN_WEB_DIR`, with fallback to `index.html`

Permissions: only the admin process may write, and only to `LOCAL_TASK_DIR`. Deno tasks cannot put
an env-driven folder into a flag, so `deno task start:admin` runs `admin/launch.ts`, which resolves
`LOCAL_TASK_DIR` from the environment or `.env` and spawns `admin/index.ts` with
`--allow-net --allow-read=./,<LOCAL_TASK_DIR>,<ADMIN_WEB_DIR> --allow-write=<LOCAL_TASK_DIR> --allow-env=<its vars>`.
`LOCAL_TASK_DIR` and `ADMIN_WEB_DIR` must be folders inside the project folder (the core only reads
`./`) and may not contain a comma; otherwise the launcher exits with an error. The UI pages are sent
with `X-Frame-Options: DENY` and `Content-Security-Policy: frame-ancestors 'none'`.

The core routes by `Host` header. The admin server connects to the core's `HOSTNAME:PORT` (wildcard
addresses via loopback) and sends the virtual host (`<name>.<FUNCTIONS_SUBDOMAIN>.localhost` when
`HOSTNAME` is an IP address) in the request URL, so it needs no DNS for `*.localhost`.

## Authoring a local task

Each task lives under:

`<LOCAL_TASK_DIR>/<task-name>/index.ts` or `index.js`

A task must import and call the shared handler registration, then return a response matching the
simple denotask response shape. Task processes resolve the `denotask` specifier to `api/handler.ts`,
wherever the task folder lives; the examples use relative imports, which keep working:

```ts
import { type DenotaskRequest, handleRequest, HttpStatus } from 'denotask';

handleRequest((request: DenotaskRequest) => ({
  status: HttpStatus.OK,
  mime: 'text/plain',
  payload: `${request.method} ${request.url.pathname} ${request.headers.get('user-agent')}`,
}));
```

Request fields: `url` (`URL`), `method` (any), `headers` (`Headers`), `body` (parsed JSON, text, or
`undefined` for binary bodies) and `bodyBase64` (raw body, whenever there is one).

Response fields:

- `status` HTTP status code
- `payload` string, object (sent as JSON), `Uint8Array`, or base64 with `encoding: 'base64'`
- optional `mime` content type
- optional `headers` extra response headers; an array value sends the header once per entry, e.g.
  `{ 'set-cookie': ['a=1', 'b=2'] }`
- `payload` may be left out for responses without a body (e.g. `204` or a redirect)

`console.*` output of a task is streamed live to `/logs` until the response is sent, and all of it
is logged by the server after the task exits. The response is sent as soon as the task answers; a
task process that keeps running afterwards (an interval, a server, an open socket) is killed after
`min(1 s, TASK_TIMEOUT_MS)`, so output after the response only shows up in the server log. Request
bodies above `MAX_BODY_BYTES` (default 10 MB) are answered with `413`. See `docs/architecture.md`
for the wire formats.

Examples are available under:

- `examples/hello`
- `examples/weather`
- `examples/demo`
- `examples/hello-js`

Important policy: files in `examples/` are intentionally left as user-facing reference scripts and
keep direct package imports (no dependency mapping enforced there).

## Tab handler mode

Tab mode allows external WebSocket clients to answer requests for
`<name>.<FUNCTIONS_SUBDOMAIN>.<base-domain>` when there is no local task `<name>`.

Reference client: `client/client.ts`, run with `deno task client`. It reads the same `.env` as the
server and is configured with:

| Variable          | Default                                                | Purpose                                      |
| ----------------- | ------------------------------------------------------ | -------------------------------------------- |
| `DENOTASK_WS_URL` | `ws://denotask.localhost:4505/ws`                      | WebSocket endpoint of the server             |
| `TAB_NAME`        | `hello-tab`                                            | tab to register                              |
| `TAB_TOKEN`       | first entry of `TAB_TOKENS` (else of `ADMIN_API_KEYS`) | bearer token, sent as `Authorization` header |

The client connects to `/ws` with a token from `TAB_TOKENS` and sends a registration message:

```json
{
  "type": "registerHandler",
  "tab": "hello-tab"
}
```

The name must be a lowercase DNS label (`a-z`, `0-9`, `-`). Registration is rejected when a task
folder or another handler already uses the name; the server then closes the connection with code
`1008` and the reason as close reason. After registration, incoming HTTP requests to
`hello-tab.<FUNCTIONS_SUBDOMAIN>.<base-domain>` are forwarded over WebSocket and must be answered
with a matching `requestId`. Requests and responses use the same format as tasks (headers, base64
bodies, response headers), and clients may send
`{ "type": "console", "requestId", "level", "args" }` packets that show up in `/logs`; the
`requestId` becomes the trace id only for a request the client is handling, else the line has no
trace. A dead connection is closed by the server after about 30 s without a pong; until then its tab
is still taken, so the CLI clients and the browser tabs and proxies of the web UI retry an
`a handler already exists` rejection with backoff for up to 3 minutes (CLI:
`waiting for tab name
to become free`, web UI: "waiting for name") instead of stopping.

## Tab proxy (CLI)

`client/proxy.ts` publishes a local HTTP server (a dev server, an API, ...) as a tab: it registers
the tab on `/ws` and forwards every request 1:1 to the target with `fetch`.

```sh
deno task proxy --target http://localhost:3000 --tab my-app
# -> http://my-app.denotask.localhost:4505/ is served by http://localhost:3000/
```

| Flag / variable             | Default                           | Purpose                                        |
| --------------------------- | --------------------------------- | ---------------------------------------------- |
| `--target` / `PROXY_TARGET` | (required)                        | base URL of the local server, may have a path  |
| `--tab` / `TAB_NAME`        | (required)                        | tab to register                                |
| `--url` / `DENOTASK_WS_URL` | `ws://denotask.localhost:4505/ws` | WebSocket endpoint of the server               |
| `TAB_TOKEN`                 | first `TAB_TOKENS` entry          | bearer token (else the first `ADMIN_API_KEYS`) |

Flags win over variables, variables over `.env` (read like `deno task client`). What is forwarded:

- method, path and query (appended to the target URL), all request headers except hop-by-hop ones
  (`connection`, `keep-alive`, `transfer-encoding`, `upgrade`, `te`, `trailer`, `proxy-*`); `host`
  becomes the target's, the original host is sent as `x-forwarded-host` plus `x-forwarded-proto`
- the raw request body (binary safe)
- status, response headers (without hop-by-hop headers, `content-length` and `content-encoding`;
  several `set-cookie` headers are all kept) and the raw response body; redirects are passed
  through, not followed

An unreachable target answers `502`. Every request is printed as `GET /path -> 200 (12 ms)` and also
shows up in the log viewer (`/logs` console event of the tab). Requests are handled concurrently and
are subject to `TASK_TIMEOUT_MS`. After a lost connection the proxy reconnects with backoff (1 s up
to 30 s); a rejected registration (name taken by a task folder, or invalid) exits with code `1` and
the reason, while a name held by another handler is retried for up to 3 minutes. Ctrl+C closes the
connection and frees the tab.

Limitations: no WebSocket or streaming responses (bodies are buffered); repeated request headers
arrive joined by `,` (one value per request header on the wire).

## Tests

`deno task test:e2e` runs `tests/e2e/server.test.ts`, `tests/e2e/admin.test.ts`,
`tests/e2e/proxy.test.ts` and `tests/e2e/tabClient.test.ts` against real servers. It starts
`api/index.ts` with the same permissions as `deno task start` on a free port and generates throwaway
task fixtures under `tests/e2e/.fixtures-*` (removed after the run). It covers:

- routing: unknown subdomains, `/ws` authentication, `/ws` and `/logs` disabled without keys,
  `ADMIN_API_KEYS` on `/ws`
- protocol: headers, any method, text/invalid JSON/binary bodies, base64 responses with headers,
  `Uint8Array` payloads, the `denotask` specifier, `TASK_TIMEOUT_MS`
- `/logs`: authentication, request/console/response events for tasks and tabs, tab list events
- local tasks: JSON and `index.js` tasks, POST bodies, JSON `null` bodies, missing (`404`), throwing
  (`500`), broken (`502`) and hanging (`504`, process killed) tasks, tasks that keep running after
  their response (answered at once, killed after the grace period), `MAX_BODY_BYTES` (`413`), 20
  parallel requests
- tab handlers: neither task nor tab (`404`), names taken by task folders or other handlers, invalid
  names, answers, JSON payloads, responses without payload (`204`, `302`), array header values
  (several `set-cookie`), 50 parallel requests, timeout (`504`), a task folder created later taking
  over, cleanup on disconnect
- trace ids and logging, console packets naming foreign trace ids

`tests/e2e/proxy.test.ts` starts the tab proxy (with the permissions of `deno task proxy`) in front
of a local test server and checks 1:1 forwarding (method, path, query, headers, text/JSON/binary
bodies both ways, custom headers, several `set-cookie` headers, redirects and `204` without added
content type, `404`), 20 concurrent requests, the local and `/logs` request lines, `502` for an
unreachable target, the `1008` exit, Ctrl+C and reconnecting after a server restart.

`tests/e2e/admin.test.ts` starts the core and the admin server (through `deno task start:admin`) on
the fixtures folder and covers API key authentication, function and file CRUD incl. rename and the 1
MB limit, path traversal and symlink escapes, static files with SPA fallback, the request sender (a
new function answering, edits applying on the next request, binary bodies) and the `/logs` and `/ws`
proxies (tab registration with an admin key, the `1008` rejection reason), the security headers of
static files and the launcher's folder checks.

`tests/e2e/tabClient.test.ts` checks that `client/tabClient.ts` waits while a tab name is held by
another handler, gives up after the wait time and stops at once on other rejections.

The suite connects to `*.localhost` names, which resolve out of the box on macOS and with
`systemd-resolved`. It needs no `.env` and does not touch `examples/`.

Load scripts for a manually started server (`deno task start`):

- `scripts/loadtest-task.js` load script for local function route checks (`deno task loadtest:task`)
- `scripts/loadtest-tab.js` load script for tab route checks (`deno task loadtest:tab`)

## Security model

denotask relies on Deno permission flags for spawned task processes.

Local task process is started with:

- `--allow-net`
- `--allow-read=<task-folder>,<handler.ts>,<types.ts>`
- `--config=api/task-config.json` (maps `denotask`, no lock file)

Server runtime itself requires additional permissions to start processes and read environment
variables. The core never writes files; the admin server is the only process with write access,
limited to `LOCAL_TASK_DIR`.

Browser tab projects run in a Web Worker on the origin of the admin UI, together with their esm.sh
dependencies. The worker cannot read `localStorage` (where the UI stores the API key), and a
bootstrap hides `indexedDB`, `Worker` and `SharedWorker` before the tab code runs, so it cannot open
the browser's `denotask` IndexedDB (all tab projects and proxy definitions) or start an unhardened
nested worker. This is hardening, not a sandbox: the code still runs on the UI origin and can send
same-origin requests to the admin server. Only run tab code and packages you trust.

## Known limitations

- Single in-memory server process with no shared state across instances
- Tab handlers are in-memory registrations and reset on restart
- Tab tokens are shared secrets without per-tab rights; any valid token may register any free name

## Architecture documentation

Detailed internal design, message contracts, and runtime sequences are documented in:

- `docs/architecture.md`
