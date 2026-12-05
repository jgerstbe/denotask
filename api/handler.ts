import {
  Callback,
  ConsoleLevel,
  DenotaskRequest,
  HttpStatus,
  SimpleDenotaskResponse,
  WsConsolePacket,
  WsTaskRequest,
} from '../types.ts';

// Task code imports everything it needs from the `denotask` specifier.
export { HttpStatus } from '../types.ts';
export type {
  Callback,
  DenotaskRequest,
  DenotaskResponse,
  HttpMethod,
  SimpleDenotaskResponse,
} from '../types.ts';

let requestHandlerFunction: Callback;

export function handleRequest(handler: Callback) {
  requestHandlerFunction = handler;
}

const clientId = Deno.args[0];
const key = Deno.args[1];
const host = Deno.args[2];
export const CWD = Deno.args[3];
if (!clientId || !key) Deno.exit();

const client = new WebSocket(`ws://${host}?clientId=${clientId}&key=${key}`);
let currentRequestId: string | undefined;
const pending: string[] = [];

function sendPacket(packet: unknown) {
  const data = JSON.stringify(packet);
  if (client.readyState === WebSocket.CONNECTING) pending.push(data);
  else if (client.readyState === WebSocket.OPEN) client.send(data);
}

client.onopen = () => {
  for (const data of pending.splice(0)) client.send(data);
};

// console.* still writes to stdout/stderr (logged by the server after exit) and is additionally
// streamed to the server, which forwards it live to /logs until the response is sent.
for (const level of ['log', 'info', 'warn', 'error', 'debug'] as ConsoleLevel[]) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => {
    original(...args);
    try {
      const packet: WsConsolePacket = {
        type: 'console',
        requestId: currentRequestId,
        level,
        args: args.map((arg) => typeof arg === 'string' ? arg : Deno.inspect(arg)),
      };
      sendPacket(packet);
    } catch {
      // never let logging break the task
    }
  };
}

client.onmessage = onMessage;
async function onMessage(event: MessageEvent<string>) {
  let requestId: string | undefined;
  try {
    const { id, request: wire } = JSON.parse(event.data) as WsTaskRequest;
    requestId = id;
    currentRequestId = id;
    if (!requestHandlerFunction) {
      throw new Error('No request handler was registered!');
    }
    let request: DenotaskRequest;
    try {
      request = {
        ...wire,
        body: wire.body,
        url: new URL(wire.url),
        headers: new Headers(wire.headers ?? {}),
      };
    } catch {
      throw new Error('Failed to parse request!');
    }

    const response = encodeBinaryPayload(await requestHandlerFunction(request));
    client.send(JSON.stringify({
      requestId,
      response,
    }));
  } catch (error) {
    // Details go to stderr (logged by the server); the caller only gets a generic 500.
    console.error('Task failed:', error);
    if (requestId) {
      client.send(JSON.stringify({
        requestId,
        response: { status: HttpStatus.INTERNAL_SERVER_ERROR, payload: 'Task failed.' },
      }));
    }
  } finally {
    // Closing right away lets a task without pending work exit at once (an open WebSocket would
    // keep the process alive until the server kills it). Console output after this point is not
    // streamed to /logs; it still reaches stdout/stderr, which the server logs after the process
    // ended (or was killed after the grace period).
    client.close();
  }
}

/** Binary payloads (`Uint8Array`, `ArrayBuffer`) are sent as base64. */
function encodeBinaryPayload(response: SimpleDenotaskResponse): SimpleDenotaskResponse {
  const { payload } = response;
  if (payload instanceof Uint8Array) {
    return { ...response, payload: payload.toBase64(), encoding: 'base64' };
  }
  if (payload instanceof ArrayBuffer) {
    return { ...response, payload: new Uint8Array(payload).toBase64(), encoding: 'base64' };
  }
  return response;
}
