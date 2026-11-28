import type { Ctx } from 'evt';
import { resolve } from '@std/path';
import { ClientConnectionEvent, WebSocketServer } from './WebSocketServer.ts';
import { DenotaskRequest, HttpStatus, SimpleDenotaskResponse, WsTaskResponse } from '../types.ts';

const TASK_TIMEOUT_MS = 5000;

export async function handleLocalTask(
  wss: WebSocketServer,
  denotaskRequest: DenotaskRequest,
  LOCAL_TASK_DIR: string,
  taskUrl: string,
) {
  const requestId = crypto.randomUUID();
  const traceHeader = { 'X-DENOTASK-TRACE-ID': requestId };

  try {
    const scriptFolderPath = resolve(Deno.cwd(), LOCAL_TASK_DIR, taskUrl);
    const libScriptPath = resolve(Deno.cwd(), 'api/handler.ts');
    const typesPath = resolve(Deno.cwd(), 'types.ts');
    const scriptPath = await findEntrypoint(scriptFolderPath);
    if (!scriptPath) {
      return new Response('Not Found', { status: HttpStatus.NOT_FOUND, headers: traceHeader });
    }

    const { clientId, key } = wss.announceClient();
    const child = new Deno.Command('deno', {
      args: [
        'run',
        '--allow-net',
        `--allow-read=${scriptFolderPath},${libScriptPath},${typesPath}`,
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
          wss.sendToClient(clientId, {
            id: requestId,
            request: denotaskRequest,
          });
        }) as Ctx<void>;

        // The timeout covers the whole lifecycle, including a task that never connects.
        timeout = setTimeout(() => rej(new TaskTimeoutError()), TASK_TIMEOUT_MS);
        // A task process that exits without answering fails fast instead of waiting for the timeout.
        output.then(() => rej(new TaskExitedError()), rej);
      });

      if (typeof (denotaskResponse.payload) !== 'string') {
        denotaskResponse.mime = 'application/json';
        denotaskResponse.payload = JSON.stringify(denotaskResponse.payload);
      }

      return new Response(denotaskResponse.payload as undefined, {
        status: denotaskResponse.status,
        headers: {
          'Content-Type': denotaskResponse.mime || 'text/html',
          ...traceHeader,
        },
      });
    } catch (error) {
      if (error instanceof TaskTimeoutError) {
        console.warn(`[TASK ${taskUrl}] ${requestId} timed out after ${TASK_TIMEOUT_MS} ms`);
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
      throw error;
    } finally {
      clearTimeout(timeout);
      connectCtx?.done();
      responseCtx?.done();
      const { code, stdout, stderr } = await output;
      logTaskOutput(taskUrl, code, stdout, stderr);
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
) {
  const out = decoder.decode(stdout).trim();
  const err = decoder.decode(stderr).trim();
  if (out) console.log(`[TASK ${taskUrl}] stdout:\n${out}`);
  if (err) console.error(`[TASK ${taskUrl}] stderr:\n${err}`);
  if (code !== 0) console.error(`[TASK ${taskUrl}] exited with code ${code}`);
}
