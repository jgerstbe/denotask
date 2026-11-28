# denotask architecture

This document explains the internal runtime flow of the server-side denotask system.

## Scope

Included:

- HTTP entrypoint and routing
- Local task execution pipeline
- Tab handler WebSocket pipeline
- IPC handshake between server and spawned task runtime
- Data contracts and response normalization

## Core components

### 1. HTTP and route orchestration

File: `api/index.ts`

Responsibilities:

- Loads environment variables via `dotenv`
- Creates and starts the HTTP listener
- Interprets host/path to decide runtime branch
- Builds normalized `DenotaskRequest` object
- Delegates to:
  - `handleLocalTask` for `<name>.<FUNCTIONS_SUBDOMAIN>` when `<LOCAL_TASK_DIR>/<name>` exists or no
    tab handler is registered for `<name>`
  - `handleTabTask` for `<name>.<FUNCTIONS_SUBDOMAIN>` when a tab handler is registered and there is
    no task folder
- Exposes and protects `/ws` endpoint for generic WebSocket clients
- Exposes IPC upgrade path `/ws?clientId=<id>&key=<key>` for spawned local task runtimes

### 2. Local task executor

File: `api/handleTask.ts`

Responsibilities:

- Resolves task folder from `<LOCAL_TASK_DIR>/<taskUrl>`
- Resolves entrypoint in this order:
  1. `index.ts`
  2. `index.js`
- Announces temporary IPC client credentials via `WebSocketServer.announceClient`
- Spawns task process with `deno run`
- Waits for WebSocket client connection and matching task response
- Applies a 5000 ms timeout to the whole task lifecycle and kills the task process on timeout
- Fails fast with `502` when the task process exits without responding
- Logs task stdout, stderr and non-zero exit codes after the request
- Normalizes payload to string and sets response content type
- Adds `X-DENOTASK-TRACE-ID` header

### 3. Tab task forwarder

File: `api/handleTab.ts`

Responsibilities:

- Looks up registered tab handler client ID from in-memory map
- Uses `sendReceiveTask` to forward request over WebSocket
- Converts non-string payloads to JSON string
- Writes HTTP response to caller, including the `X-DENOTASK-TRACE-ID` header

### 4. WebSocket lifecycle and routing hub

File: `api/WebSocketServer.ts`

Responsibilities:

- Manages connected clients in memory
- Emits client connection events using `Evt`
- Stores tab-to-client registrations; rejects names that are not a lowercase DNS label, belong to a
  task folder or are already taken, and closes a rejected client's socket with code `1008`
- Stores one-time IPC registration credentials for spawned task runtimes
- Parses and validates incoming WebSocket messages with `zod`
- Routes messages to per-client event buses

### 5. Task-side runtime bridge

File: `api/handler.ts`

Responsibilities:

- Provides `handleRequest` API used by task scripts
- Connects spawned task process to server IPC endpoint
- Receives task request from server
- Rehydrates `request.url` into `URL`
- Executes registered task callback
- Sends structured response back to server
- Closes socket after single request lifecycle

### 6. Shared contracts

File: `types.ts`

Key types:

- `DenotaskRequest`
- `DenotaskResponse`
- `SimpleDenotaskResponse`
- `WsTaskRequest`
- `WsTaskResponse`
- `HttpStatus` enum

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
  L-->>S: build HTTP response
  S-->>C: status headers payload
```

## Flow B: Tab handler execution

```mermaid
sequenceDiagram
  participant C as HTTP Client
  participant S as denotask Server api/index.ts
  participant T as handleTabTask
  participant W as WebSocketServer
  participant X as External WS Handler client.ts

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

## Message contracts

WebSocket union currently includes:

- Request packet:
  - `requestId`
  - `request`
- Response packet:
  - `requestId`
  - `response`
- Lifecycle packet:
  - `type` as `OPEN` or `CLOSE`
- Tab registration packet:
  - `type` as `registerHandler`
  - `tab`

Validation is performed by `WsTaskSchema` in `WebSocketServer.ts`.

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

### Authentication boundaries

- `/ws` route accepts the bearer tokens from `TAB_TOKENS` (header or `bearerToken` query parameter)
  and answers `503` when `TAB_TOKENS` is not set
- IPC route uses one-time `clientId` and `key` pair from `announceClient`

## State model

All mutable runtime state is in-memory:

- `clients` map for active sockets
- `handlers` map for tab registrations
- `clientRegistrationList` map for one-time IPC auth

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
| Tab handler disconnected while routing      | `503`  |
| `/ws` without `TAB_TOKENS` configured       | `503`  |
| Task or tab handler does not answer in 5 s  | `504`  |

Other behavior:

- Invalid WebSocket payloads are logged and rejected
- The server logs one line per request (`METHOD host/path -> status (ms)`); internal IPC upgrades
  from task processes are not logged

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
- add configurable timeout and retry strategies
- add structured error payload schema
- add observability hooks for metrics and tracing
