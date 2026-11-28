# AGENTS

## API runtime structure

The API runtime currently stays in `api/` with this minimal layout:

- `api/index.ts` - HTTP entrypoint and routing
- `api/handleTask.ts` - local task execution path
- `api/handleTab.ts` - tab handler routing path
- `api/WebSocketServer.ts` - WS connection and message hub
- `api/handler.ts` - task-side bridge used by user task scripts
- `types.ts` - shared request and response contracts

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
- `pkgx deno task check`
- `pkgx deno task lint`
- `pkgx deno task test`
- `pkgx deno task test:e2e`
