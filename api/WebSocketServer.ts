import { type Ctx, Evt } from 'evt';
import { HttpStatus, LogTarget, WsTabRequest } from '../types.ts';
import { z } from 'zod';
import type { LogHub } from './LogHub.ts';
import { wsUpgradeOptions } from './protocol.ts';

const clientConnectionEvent = z.object({
  clientId: z.string(),
  type: z.union([z.literal('CONNECTED'), z.literal('DISCONNECTED')]),
});

export type ClientConnectionEvent = z.infer<typeof clientConnectionEvent>;

export class WebSocketServer {
  private clients: Map<string, WebSocketClient> = new Map();
  // Map<tabPrefix, clientId>
  private handlers: Map<string, string> = new Map();
  // Map<uuid, { key, task name, request id }>
  private clientRegistrationList: Map<
    string,
    { key: string; task: string; requestId?: string }
  > = new Map();
  readonly clientEventBus = Evt.create<ClientConnectionEvent>();
  readonly host: string;
  private readonly isNameTaken: (name: string) => Promise<boolean>;
  private readonly logHub?: LogHub;

  constructor(
    host: string,
    isNameTaken: (name: string) => Promise<boolean> = () => Promise.resolve(false),
    logHub?: LogHub,
  ) {
    this.host = host;
    this.isNameTaken = isNameTaken;
    this.logHub = logHub;
  }

  private addClient(socket: WebSocket, uuid?: string, target?: LogTarget): WebSocketClient {
    if (!uuid) uuid = crypto.randomUUID();
    if (this.clients.has(uuid)) throw new Error('This UUID already exists!');
    const bus = Evt.create<WsTask>();
    const wsc: WebSocketClient = {
      id: uuid,
      socket,
      bus,
      target,
      traceIds: new Set(),
    };
    this.clients.set(uuid, wsc);
    socket.onopen = () => this.sendClientConnectedEvent(uuid!);
    return wsc;
  }

  private sendClientConnectedEvent(uuid: string) {
    this.clientEventBus.post({
      clientId: uuid,
      type: 'CONNECTED',
    });
  }

  private removeClient(uuid: string) {
    this.handlers.forEach((value, key) => {
      if (value === uuid) {
        console.log(`[TAB] Removed client ${uuid} as handler for tab ${key}`);
        this.handlers.delete(key);
        this.logHub?.setTabs(this.handlers.keys());
      }
    });
    this.clientEventBus.post({
      clientId: uuid,
      type: 'DISCONNECTED',
    });
    this.clients.delete(uuid);
  }

  // deno-lint-ignore no-explicit-any
  public onClientEvent(callback: any) {
    const ctx = Evt.newCtx();
    this.clientEventBus.attach(ctx, callback);
    return ctx;
  }

  public sendToClient(uuid: string, payload: unknown) {
    const client = this.clients.get(uuid);
    if (!client) return new Error('Could not send, client not found.');
    safeWebsocketSend(client.socket, payload);
  }

  // deno-lint-ignore no-explicit-any
  public onClientMessage(uuid: string, callback: any) {
    const client = this.clients.get(uuid);
    if (!client) return new Error('Client not found.');
    const ctx = Evt.newCtx();
    client.bus.attach(ctx, callback);
    return ctx;
  }

  public upgradeAndHandleWs(request: Request) {
    // Deno pings a silent connection after idleTimeout / 2 and closes it when no pong arrives
    // within another idleTimeout / 2, so a dead tab client frees its tab after about this long.
    const { response, socket } = Deno.upgradeWebSocket(request, {
      idleTimeout: TAB_IDLE_TIMEOUT_S,
      ...wsUpgradeOptions(request),
    });
    const client = this.addClient(socket);
    this.attachClientHandler(client);
    return response;
  }

  public upgradeAndHandleIpc(request: Request, clientId: string, key: string) {
    const announcement = this.clientRegistrationList.get(clientId);
    if (!announcement) throw Error(`ClientId ${clientId} was not announced.`);
    const isNotAuthenticated = announcement.key !== key;
    if (isNotAuthenticated) throw Error(`Authentication failed for clientId ${clientId}.`);

    this.clientRegistrationList.delete(clientId);
    const { response, socket } = Deno.upgradeWebSocket(request);
    const client = this.addClient(socket, clientId, { kind: 'task', name: announcement.task });
    // A task process serves exactly one request, so only that trace id is accepted from it.
    if (announcement.requestId) client.traceIds.add(announcement.requestId);
    client.socket.onmessage = (ev) => {
      const messageBody = this.parseMessage(client, ev.data);
      if (messageBody) client.bus.post(messageBody);
    };
    client.socket.onclose = () => {
      client.bus.post({ type: 'CLOSE' });
      this.removeClient(client.id);
    };
    return response;
  }

  private attachClientHandler(client: WebSocketClient) {
    client.socket.onopen = () => {
      console.log(`[TAB] WS client connected: ${client.id}`);
      safeWebsocketSend(client.socket, `You are Client ${client.id}`);
      client.bus.post({ type: 'OPEN' });
    };
    client.socket.onmessage = (ev) => {
      const messageBody = this.parseMessage(client, ev.data);
      if (!messageBody) return;
      // register as tab handler
      const registering = WsRegisterTabHandlerSchema.safeParse(messageBody);
      if (registering.success) {
        void this.registerTabHandler(client, registering.data.tab);
        return;
      }
      client.bus.post(messageBody);
    };
    client.socket.onclose = (closed) => {
      console.log(
        `[TAB] WS client connection closed for: ${client.id} with Code/Reason ${closed.code} ${closed.reason}`,
      );
      client.bus.post({ type: 'CLOSE' });
      this.removeClient(client.id);
    };
  }

  /**
   * Validates an incoming packet. Console packets are forwarded to the log hub and not posted to
   * the client bus; invalid packets are answered with an error message.
   */
  private parseMessage(client: WebSocketClient, data: unknown): WsTask | undefined {
    let parsed: WsTask;
    try {
      parsed = WsTaskSchema.parse(JSON.parse(String(data)));
    } catch {
      const msg = `[${client.id}] Error while parsing messageBody: ${data}`;
      safeWebsocketSend(client.socket, msg);
      console.error(msg);
      return undefined;
    }
    if ('type' in parsed && parsed.type === 'console') {
      if (client.target) {
        // Only requests this client is (or just was) handling may be named, so a client cannot
        // write into the traces of other functions. Unknown ids give a line without trace.
        const traceId = parsed.requestId && client.traceIds.has(parsed.requestId)
          ? parsed.requestId
          : undefined;
        this.logHub?.publish({
          type: 'console',
          traceId,
          ts: Date.now(),
          target: client.target,
          level: parsed.level,
          args: parsed.args,
        });
      }
      return undefined;
    }
    return parsed;
  }

  private async registerTabHandler(client: WebSocketClient, tab: string) {
    const reject = (reason: string) => {
      const msg = `[${client.id}] Could not register handler for tab ${tab}: ${reason}`;
      safeWebsocketSend(client.socket, msg);
      console.error(msg);
      // A client without a tab is of no use, so it does not stay connected (1008 policy violation).
      // Close reasons are limited to 123 bytes; the reason itself must survive (clients match on
      // it, e.g. "a handler already exists"), so a long tab name is left out instead.
      const full = `Could not register handler for tab ${tab}: ${reason}`;
      client.socket.close(
        1008,
        new TextEncoder().encode(full).length <= 123
          ? full
          : `Could not register handler: ${reason}`.slice(0, 123),
      );
    };
    // Tabs are addressed as <tab>.<FUNCTIONS_SUBDOMAIN>.*, so the name must be a single,
    // lowercase DNS label (hosts are lowercased by URL parsing).
    if (!TAB_NAME.test(tab)) return reject('the name must be a lowercase DNS label');
    // TODO check user rights
    if (await this.isNameTaken(tab)) return reject('a task with this name already exists');
    // Checked after the await, so two clients registering at once cannot both win.
    if (this.handlers.has(tab)) return reject('a handler already exists');
    if (!this.clients.has(client.id)) return; // disconnected meanwhile
    this.handlers.set(tab, client.id);
    client.target = { kind: 'tab', name: tab };
    this.logHub?.setTabs(this.handlers.keys());
    safeWebsocketSend(client.socket, `[${client.id}] Successfully set as handler for tab ${tab}`);
    console.log(`[TAB] ${client.id} registered as handler for tab ${tab}`);
  }

  /** Creates one-time IPC credentials for a task process that handles `requestId` of `task`. */
  public announceClient(task: string, requestId?: string) {
    const clientId = crypto.randomUUID();
    const key = crypto.randomUUID();
    this.clientRegistrationList.set(clientId, { key, task, requestId });
    return { clientId, key };
  }

  /**
   * Marks `requestId` as handled by `clientId`, so its console packets may name it. The returned
   * function ends the request; the id stays valid for a short while after that, for console output
   * that arrives right after the response.
   */
  public trackRequest(clientId: string, requestId: string): () => void {
    const client = this.clients.get(clientId);
    if (!client) return () => {};
    client.traceIds.add(requestId);
    return () => {
      const timer = setTimeout(() => client.traceIds.delete(requestId), TRACE_LINGER_MS);
      Deno.unrefTimer(timer);
    };
  }

  /** Drops IPC credentials of a task process that never connected. */
  public revokeClient(clientId: string) {
    this.clientRegistrationList.delete(clientId);
  }

  public getHandlingClient(tabUrl: string) {
    return this.handlers.get(tabUrl);
  }
}

const TAB_NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
/** WebSocket idle timeout of tab clients in seconds (Deno's default as well, made explicit). */
export const TAB_IDLE_TIMEOUT_S = 30;
/** How long a finished request id is still accepted in console packets of its tab client. */
const TRACE_LINGER_MS = 2000;

type WebSocketClient = {
  id: string;
  socket: WebSocket;
  bus: Evt<WsTask>;
  /** Who this client is in `/logs`: the task of an IPC client, the tab of a tab client. */
  target?: LogTarget;
  /** Request ids this client may name as `traceId` in console packets. */
  traceIds: Set<string>;
};

const WsTaskResponseSchema = z.object({
  requestId: z.string(),
  response: z.object({
    status: z.number().int(),
    mime: z.string().optional(),
    payload: z.unknown().optional(),
    headers: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional(),
    encoding: z.literal('base64').optional(),
  }),
});
type WsTaskResponse = z.infer<typeof WsTaskResponseSchema>;

const WsLifeCycleEventSchema = z.object({
  type: z.union([z.literal('OPEN'), z.literal('CLOSE')]),
});

const WsRegisterTabHandlerSchema = z.object({
  type: z.literal('registerHandler'),
  tab: z.string(),
});

const WsConsoleSchema = z.object({
  type: z.literal('console'),
  requestId: z.string().optional(),
  level: z.enum(['log', 'info', 'warn', 'error', 'debug']),
  args: z.array(z.string()),
});

const WsTaskSchema = z.union([
  WsTaskResponseSchema,
  WsLifeCycleEventSchema,
  WsRegisterTabHandlerSchema,
  WsConsoleSchema,
]);
type WsTask = z.infer<typeof WsTaskSchema>;

export async function sendReceiveTask(
  server: WebSocketServer,
  taskUrl: string,
  clientId: string,
  wireRequest: WsTabRequest['request'],
  requestId: string = crypto.randomUUID(),
  timeoutMs = 5000,
) {
  const endRequest = server.trackRequest(clientId, requestId);
  const denotaskResponse = await new Promise<WsTaskResponse>((resolve, reject) => {
    const request: WsTabRequest = {
      requestId: requestId,
      request: wireRequest,
    };
    server.sendToClient(clientId, request);

    const ctx = server.onClientMessage(clientId, (data: WsTask) => {
      if ('type' in data && data.type === 'CLOSE') {
        // The handler went away, so no answer will come.
        (ctx as Ctx<void>).done();
        clearTimeout(timeout);
        reject({
          status: HttpStatus.BAD_GATEWAY,
          payload: 'Upstream handler disconnected.',
        });
        return;
      }
      if (!('response' in data) || data.requestId !== requestId) return;
      (ctx as Ctx<void>).done();
      clearTimeout(timeout);
      resolve(data);
    });

    // TODO should we return erros as json?
    const timeout = setTimeout(() => {
      console.warn(`[TAB ${taskUrl}] ${requestId} timed out after ${timeoutMs} ms`);
      const error = new Error('No response received from upstream handler.');
      (ctx as Ctx<void>).abort(error);
      reject({
        status: HttpStatus.GATEWAY_TIMEOUT,
        payload: error.message,
      });
    }, timeoutMs);
  }).finally(endRequest);

  return denotaskResponse;
}

function safeWebsocketSend(socket: WebSocket, payload: unknown) {
  try {
    socket.send(JSON.stringify(payload));
  } catch (e) {
    console.error(`[safeWebsocketSend] Function failed with error ${e} and payload`, payload);
  }
}
