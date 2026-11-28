import { WebSocketServer } from './WebSocketServer.ts';
import { sendReceiveTask } from './WebSocketServer.ts';
import { DenotaskRequest, HttpStatus } from '../types.ts';

type ErrorWithResponse = {
  status: number;
  payload: string;
};

export function isErrorWithResponse(error: unknown): error is ErrorWithResponse {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as Record<string, unknown>;
  return typeof candidate.status === 'number' && typeof candidate.payload === 'string';
}

export async function handleTabTask(
  wss: WebSocketServer,
  denotaskRequest: DenotaskRequest,
  taskUrl: string,
) {
  const requestId = crypto.randomUUID();
  const traceHeader = { 'X-DENOTASK-TRACE-ID': requestId };

  try {
    const clientId = wss.getHandlingClient(taskUrl);
    if (!clientId) {
      // The handler disconnected between routing and this lookup.
      return new Response(`No handler registered for tab "${taskUrl}".`, {
        status: HttpStatus.SERVICE_UNAVAILABLE,
        headers: traceHeader,
      });
    }

    const wsTaskResponse = await sendReceiveTask(
      wss,
      taskUrl,
      clientId,
      denotaskRequest,
      requestId,
    );
    const denotaskResponse = wsTaskResponse.response;

    if (typeof (denotaskResponse.payload) !== 'string') {
      denotaskResponse.mime = 'application/json';
      denotaskResponse.payload = JSON.stringify(denotaskResponse.payload);
    }

    return new Response(denotaskResponse.payload as undefined, {
      status: denotaskResponse.status,
      headers: {
        'Content-Type': denotaskResponse.mime || 'text/plain',
        ...traceHeader,
      },
    });
  } catch (error) {
    if (isErrorWithResponse(error)) {
      return new Response(error.payload, { status: error.status, headers: traceHeader });
    }
    console.error(`[TAB ${taskUrl}] ${requestId} failed:`, error);
    return new Response('Internal Server Error', {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      headers: traceHeader,
    });
  }
}
