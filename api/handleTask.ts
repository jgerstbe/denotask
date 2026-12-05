import type { Ctx } from 'evt';
import { resolve } from '@std/path';
import { ClientConnectionEvent, WebSocketServer } from './WebSocketServer.ts';
import {
  HttpStatus,
  SimpleDenotaskResponse,
  WireRequest,
  WsTaskRequest,
  WsTaskResponse,
} from '../types.ts';
import { toHttpResponse } from './protocol.ts';

const API_DIR = import.meta.dirname!;
const LIB_SCRIPT_PATH = resolve(API_DIR, 'handler.ts');
const TYPES_PATH = resolve(API_DIR, '../types.ts');
// Maps the `denotask` specifier to api/handler.ts for task code anywhere on disk.
const TASK_CONFIG_PATH = resolve(API_DIR, 'task-config.json');
/** How long a task process may keep running after its response (capped by the task timeout). */
export const TASK_GRACE_MS = 1000;

export async function handleLocalTask(
  wss: WebSocketServer,
  wireRequest: WireRequest,
  LOCAL_TASK_DIR: string,
  taskUrl: string,
  { traceId = crypto.randomUUID(), timeoutMs = 5000 }: { traceId?: string; timeoutMs?: number } =
    {},
) {
  const requestId = traceId;
  const traceHeader = { 'X-DENOTASK-TRACE-ID': requestId };

  try {
    const scriptFolderPath = resolve(Deno.cwd(), LOCAL_TASK_DIR, taskUrl);
    const scriptPath = await findEntrypoint(scriptFolderPath);
    if (!scriptPath) {
      return new Response('Not Found', { status: HttpStatus.NOT_FOUND, headers: traceHeader });
    }

    const { clientId, key } = wss.announceClient(taskUrl, requestId);
    const child = new Deno.Command('deno', {
      args: [
        'run',
        `--config=${TASK_CONFIG_PATH}`,
        '--allow-net',
        `--allow-read=${scriptFolderPath},${LIB_SCRIPT_PATH},${TYPES_PATH}`,
        scriptPath,
        clientId,
        key,
        wss.host,
        scriptFolderPath,
      ],
      stdin: 'null',
      stdout: 'piped',
      stderr: 'piped',
    }).spawn();
    const output = child.output();
    let exited = false;
    let killedAfterResponse = false;
    // Output is logged once the process is gone, without holding the HTTP response.
    output.then(({ code, stdout, stderr }) => {
      exited = true;
      logTaskOutput(taskUrl, code, stdout, stderr, killedAfterResponse);
    }).catch((error) => {
      exited = true;
      console.error(`[TASK ${taskUrl}] ${requestId} could not read the task output:`, error);
    });

    let connectCtx: Ctx<void> | undefined;
    let responseCtx: Ctx<void> | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;

    try {
      const denotaskResponse = await new Promise<SimpleDenotaskResponse>((res, rej) => {
        connectCtx = wss.onClientEvent((data: ClientConnectionEvent) => {
          if (data.clientId !== clientId || data.type !== 'CONNECTED') return;
          responseCtx = wss.onClientMessage(clientId, (response: WsTaskResponse) => {
            if (response.requestId !== requestId) return;
            res(response.response);
          }) as Ctx<void>;
          const packet: WsTaskRequest = { id: requestId, request: wireRequest };
          wss.sendToClient(clientId, packet);
        }) as Ctx<void>;

        // The timeout covers the whole lifecycle, including a task that never connects.
        timeout = setTimeout(() => rej(new TaskTimeoutError()), timeoutMs);
        // A task process that exits without answering fails fast instead of waiting for the timeout.
        output.then(() => rej(new TaskExitedError()), rej);
      });

      // A task that answered but keeps running (an interval, a server, an open socket) gets a
      // short grace period to finish on its own, then it is killed. The response does not wait.
      const graceMs = Math.min(TASK_GRACE_MS, timeoutMs);
      setTimeout(() => {
        if (exited) return;
        killedAfterResponse = true;
        killQuietly(child);
      }, graceMs);

      return toHttpResponse(denotaskResponse, requestId, 'text/html; charset=utf-8');
    } catch (error) {
      if (error instanceof TaskTimeoutError) {
        console.warn(`[TASK ${taskUrl}] ${requestId} timed out after ${timeoutMs} ms`);
        killQuietly(child);
        return new Response('No response received from task.', {
          status: HttpStatus.GATEWAY_TIMEOUT,
          headers: traceHeader,
        });
      }
      if (error instanceof TaskExitedError) {
        console.error(`[TASK ${taskUrl}] ${requestId} exited without sending a response`);
        return new Response('Task exited without sending a response.', {
          status: HttpStatus.BAD_GATEWAY,
          headers: traceHeader,
        });
      }
      killQuietly(child);
      throw error;
    } finally {
      clearTimeout(timeout);
      wss.revokeClient(clientId);
      connectCtx?.done();
      responseCtx?.done();
    }
  } catch (error) {
    console.error(`[TASK ${taskUrl}] ${requestId} failed:`, error);
    return new Response('Internal Server Error', {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      headers: traceHeader,
    });
  }
}

/** True when `<LOCAL_TASK_DIR>/<name>` is a folder. */
export async function taskExists(LOCAL_TASK_DIR: string, name: string) {
  try {
    return (await Deno.stat(resolve(Deno.cwd(), LOCAL_TASK_DIR, name))).isDirectory;
  } catch {
    return false;
  }
}

class TaskTimeoutError extends Error {}
class TaskExitedError extends Error {}

function killQuietly(child: Deno.ChildProcess) {
  try {
    child.kill('SIGKILL');
  } catch {
    // process already exited
  }
}

async function findEntrypoint(scriptFolderPath: string) {
  for (const file of ['index.ts', 'index.js']) {
    const candidate = resolve(scriptFolderPath, file);
    try {
      if ((await Deno.stat(candidate)).isFile) return candidate;
    } catch {
      // try next candidate
    }
  }
  return undefined;
}

const decoder = new TextDecoder();

function logTaskOutput(
  taskUrl: string,
  code: number,
  stdout: Uint8Array,
  stderr: Uint8Array,
  killedAfterResponse: boolean,
) {
  const out = decoder.decode(stdout).trim();
  const err = decoder.decode(stderr).trim();
  if (out) console.log(`[TASK ${taskUrl}] stdout:\n${out}`);
  if (err) console.error(`[TASK ${taskUrl}] stderr:\n${err}`);
  if (killedAfterResponse) {
    console.warn(`[TASK ${taskUrl}] was still running after its response and was killed`);
  } else if (code !== 0) console.error(`[TASK ${taskUrl}] exited with code ${code}`);
}
