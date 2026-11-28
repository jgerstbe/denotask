import { type Ctx, Evt } from 'evt';
import { DenotaskRequest, DenotaskResponse, HttpStatus } from '../types.ts';
import { z } from 'zod';

const clientConnectionEvent = z.object({
  clientId: z.string(),
  type: z.union([z.literal('CONNECTED'), z.literal('DISCONNECTED')]),
});

export type ClientConnectionEvent = z.infer<typeof clientConnectionEvent>;

export class WebSocketServer {
  private clients: Map<string, WebSocketClient> = new Map();
  // Map<tabPrefix, clientId>
  private handlers: Map<string, string> = new Map();
  // Map<uuid, key>
  private clientRegistrationList: Map<string, string> = new Map();
  readonly clientEventBus = Evt.create<ClientConnectionEvent>();
  readonly host: string;
  private readonly isNameTaken: (name: string) => Promise<boolean>;

  constructor(
    host: string,
    isNameTaken: (name: string) => Promise<boolean> = () => Promise.resolve(false),
  ) {
    this.host = host;
    this.isNameTaken = isNameTaken;
  }

  private addClient(socket: WebSocket, uuid?: string): WebSocketClient {
    if (!uuid) uuid = crypto.randomUUID();
    if (this.clients.has(uuid)) throw new Error('This UUID already exists!');
    const bus = Evt.create<WsTask>();
    const wsc: WebSocketClient = {
      id: uuid,
      socket,
      bus,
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
    const { response, socket } = Deno.upgradeWebSocket(request);
    const client = this.addClient(socket);
    this.attachClientHandler(client);
    return response;
  }

  public upgradeAndHandleIpc(request: Request, clientId: string, key: string) {
    const announcementKey = this.clientRegistrationList.get(clientId);
    if (!announcementKey) throw Error(`ClientId ${clientId} was not announced.`);
    const isNotAuthenticated = announcementKey !== key;
    if (isNotAuthenticated) throw Error(`Authentication failed for clientId ${clientId}.`);

    this.clientRegistrationList.delete(clientId);
    const { response, socket } = Deno.upgradeWebSocket(request);
    const client = this.addClient(socket, clientId);
    client.socket.onmessage = (ev) => {
      let messageBody: WsTask;
      try {
        messageBody = JSON.parse(ev.data);
        // i can not use the returned value here at the moment as the custom request/response object will be empty
        // therefore i still use messageBody
        WsTaskSchema.parse(messageBody);
      } catch {
        const msg = `[${client.id}] Error while parsing messageBody: ${ev.data}`;
        safeWebsocketSend(client.socket, msg);
        return console.error(msg);
      }
      client.bus.post(messageBody);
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
      let messageBody: WsTask;
      try {
        messageBody = JSON.parse(ev.data);
        // i can not use the returned value here at the moment as the custom request/response object will be empty
        // therefore i still use messageBody
        WsTaskSchema.parse(messageBody);
      } catch {
        const msg = `[${client.id}] Error while parsing messageBody: ${ev.data}`;
        safeWebsocketSend(client.socket, msg);
        return console.error(msg);
      }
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

  private async registerTabHandler(client: WebSocketClient, tab: string) {
    const reject = (reason: string) => {
      const msg = `[${client.id}] Could not register handler for tab ${tab}: ${reason}`;
      safeWebsocketSend(client.socket, msg);
      console.error(msg);
      // A client without a tab is of no use, so it does not stay connected (1008 policy violation).
      client.socket.close(
        1008,
        `Could not register handler for tab ${tab}: ${reason}`.slice(0, 120),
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
    safeWebsocketSend(client.socket, `[${client.id}] Successfully set as handler for tab ${tab}`);
    console.log(`[TAB] ${client.id} registered as handler for tab ${tab}`);
  }

  public announceClient() {
    const clientId = crypto.randomUUID();
    const key = crypto.randomUUID();
    this.clientRegistrationList.set(clientId, key);
    return { clientId, key };
  }

  public getHandlingClient(tabUrl: string) {
    return this.handlers.get(tabUrl);
  }
}

const TAB_NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

const WebSocketClient = z.object({
  id: z.string(),
  socket: z.custom<WebSocket>(),
  bus: z.custom<Evt<WsTask>>(),
});

type WebSocketClient = z.infer<typeof WebSocketClient>;

const WsTaskRequestSchema = z.object({
  requestId: z.string(),
  request: z.custom<DenotaskRequest>(), // TODO DenotaskRequestSchema;
});
type WsTaskRequest = z.infer<typeof WsTaskRequestSchema>;

const WsTaskResponseSchema = z.object({
  requestId: z.string(),
  response: z.custom<DenotaskResponse>(), // DenotaskResponseSchema;
});
type WsTaskResponse = z.infer<typeof WsTaskResponseSchema>;

const WsLifeCycleEventSchema = z.object({
  type: z.union([z.literal('OPEN'), z.literal('CLOSE')]),
});
type WsLifeCycleEvent = z.infer<typeof WsLifeCycleEventSchema>;

const WsRegisterTabHandlerSchema = z.object({
  type: z.literal('registerHandler'),
  tab: z.string(),
});
type WsRegisterTabHandler = z.infer<typeof WsRegisterTabHandlerSchema>;

const WsTaskSchema = z.union([
  WsTaskRequestSchema,
  WsTaskResponseSchema,
  WsLifeCycleEventSchema,
  WsRegisterTabHandlerSchema,
]);
type WsTask = z.infer<typeof WsTaskSchema>;

export async function sendReceiveTask(
  server: WebSocketServer,
  taskUrl: string,
  clientId: string,
  denotaskRequest: DenotaskRequest,
  requestId: string = crypto.randomUUID(),
) {
  const denotaskResponse = await new Promise<WsTaskResponse>((resolve, reject) => {
    const request: WsTaskRequest = {
      requestId: requestId,
      request: denotaskRequest,
    };
    server.sendToClient(clientId, request);

    const ctx = server.onClientMessage(clientId, (data: WsTaskResponse) => {
      if (data.requestId !== requestId) return;
      (ctx as Ctx<void>).done();
      clearTimeout(timeout);
      resolve(data);
    });

    // TODO should we return erros as json?
    const timeout = setTimeout(() => {
      console.warn(`[TAB ${taskUrl}] ${requestId} timed out after 5000 ms`);
      const error = new Error('No response received from upstream handler.');
      (ctx as Ctx<void>).abort(error);
      reject({
        status: HttpStatus.GATEWAY_TIMEOUT,
        payload: error.message,
      });
    }, 5000);
  });

  return denotaskResponse;
}

function safeWebsocketSend(socket: WebSocket, payload: unknown) {
  try {
    socket.send(JSON.stringify(payload));
  } catch (e) {
    console.error(`[safeWebsocketSend] Function failed with error ${e} and payload`, payload);
  }
}
