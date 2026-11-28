# denotask

denotask is a lightweight Deno-based function runtime that maps incoming subdomains to local task
folders and executes task scripts on demand.

This repository contains the server runtime, a reference tab client and example tasks.

## Features

- Subdomain-based task routing for local scripts
- Support for both `index.ts` and `index.js` task entrypoints
- Isolated task execution using Deno permissions
- Per-request task process execution with timeout handling
- WebSocket-based IPC between the server and spawned task handler runtime
- Additional tab-based WebSocket routing mode for long-lived external handlers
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

| Variable              | Default     | Purpose                                                   |
| --------------------- | ----------- | --------------------------------------------------------- |
| `HOSTNAME`            | `127.0.0.1` | bind address, also used by task processes to connect back |
| `PORT`                | `4505`      | HTTP and WebSocket port                                   |
| `FUNCTIONS_SUBDOMAIN` | `denotask`  | subdomain namespace for local tasks                       |
| `LOCAL_TASK_DIR`      | `examples`  | base folder for task scripts                              |
| `TAB_TOKENS`          | (unset)     | comma separated bearer tokens for tab clients on `/ws`    |

Without `TAB_TOKENS`, `/ws` answers `503` and tab handlers are disabled.

Values from the environment take precedence over `.env`. Other keys in `.env` are ignored.

Example `.env`:

```env
HOSTNAME=0.0.0.0
PORT=4505
FUNCTIONS_SUBDOMAIN='denotask'
LOCAL_TASK_DIR='examples'
TAB_TOKENS='change-me'
```

## Routing and hostname setup

Routing is purely hostname-based. The server looks at the first two labels of the `Host` header:

| Host pattern                      | Route                                                         |
| --------------------------------- | ------------------------------------------------------------- |
| `<name>.<FUNCTIONS_SUBDOMAIN>.*`  | local task in `<LOCAL_TASK_DIR>/<name>/`, else tab `<name>`   |
| `<FUNCTIONS_SUBDOMAIN>.*` + `/ws` | WebSocket endpoint for tab clients (bearer from `TAB_TOKENS`) |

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

Notes:

- `docker-compose.yml` mounts `.env` into `/app/.env`
- `./examples` is mounted read-write to `/app/examples`
- Container entrypoint runs `deno task start`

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
deno run --allow-net --allow-read=./ --allow-run=deno --allow-env=HOSTNAME,PORT,FUNCTIONS_SUBDOMAIN,LOCAL_TASK_DIR,TAB_TOKENS api/index.ts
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

## Authoring a local task

Each task lives under:

`<LOCAL_TASK_DIR>/<task-name>/index.ts` or `index.js`

A task must import and call the shared handler registration from `api/handler.ts`, then return a
response matching the simple denotask response shape.

High-level response fields:

- `status` HTTP status code
- `payload` string or object
- optional `mime` content type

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

| Variable          | Default                           | Purpose                                |
| ----------------- | --------------------------------- | -------------------------------------- |
| `DENOTASK_WS_URL` | `ws://denotask.localhost:4505/ws` | WebSocket endpoint of the server       |
| `TAB_NAME`        | `hello-tab`                       | tab to register                        |
| `TAB_TOKEN`       | first entry of `TAB_TOKENS`       | bearer token, sent as `?bearerToken=…` |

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
with a matching `requestId`.

## Tests

`deno task test:e2e` runs `tests/e2e/server.test.ts` against a real server. It starts `api/index.ts`
with the same permissions as `deno task start` on a free port and generates throwaway task fixtures
under `tests/e2e/.fixtures-*` (removed after the run). It covers:

- routing: unknown subdomains, `/ws` authentication, `/ws` disabled without `TAB_TOKENS`
- local tasks: JSON and `index.js` tasks, POST bodies, missing (`404`), throwing (`500`), broken
  (`502`) and hanging (`504`, process killed) tasks, 20 parallel requests
- tab handlers: neither task nor tab (`404`), names taken by task folders or other handlers, invalid
  names, answers, JSON payloads, 50 parallel requests, timeout (`504`), a task folder created later
  taking over, cleanup on disconnect
- trace ids and logging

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

Server runtime itself requires additional permissions to start processes and read environment
variables.

## Known limitations

- Single in-memory server process with no shared state across instances
- Tab handlers are in-memory registrations and reset on restart
- Fixed request timeout currently set to 5 seconds in task forwarding paths
- Tab tokens are shared secrets without per-tab rights; any valid token may register any free name

## Architecture documentation

Detailed internal design, message contracts, and runtime sequences are documented in:

- `docs/architecture.md`
