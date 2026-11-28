import { Callback, HttpStatus, WsTaskRequest } from '../types.ts';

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
client.onmessage = onMessage;
async function onMessage(event: MessageEvent<string>) {
  let requestId: string | undefined;
  try {
    const { id, request } = JSON.parse(event.data) as WsTaskRequest;
    requestId = id;
    if (!requestHandlerFunction) {
      throw new Error('No request handler was registered!');
    }
    try {
      request.url = new URL(request.url);
    } catch {
      throw new Error('Failed to parse request!');
    }

    const response = await requestHandlerFunction(request);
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
    client.close();
  }
}
