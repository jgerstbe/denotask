import { WebSocketServer } from './WebSocketServer.ts';
import { sendReceiveTask } from './WebSocketServer.ts';
import { HttpStatus, WireRequest } from '../types.ts';
import { toHttpResponse } from './protocol.ts';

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
  wireRequest: WireRequest,
  taskUrl: string,
  { traceId = crypto.randomUUID(), timeoutMs = 5000 }: { traceId?: string; timeoutMs?: number } =
    {},
) {
  const requestId = traceId;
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
      wireRequest,
      requestId,
      timeoutMs,
    );
    return toHttpResponse(wsTaskResponse.response, requestId, 'text/plain; charset=utf-8');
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
