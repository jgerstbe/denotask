import { LogEvent } from '../types.ts';
import { wsUpgradeOptions } from './protocol.ts';

/** A subscriber with more unsent data than this is too slow and gets disconnected. */
export const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;

/** The parts of a WebSocket the hub uses. */
export type LogSocket = Pick<
  WebSocket,
  'readyState' | 'bufferedAmount' | 'send' | 'close' | 'onopen' | 'onclose' | 'onerror'
>;

/**
 * Live log stream behind `/logs`: broadcasts JSON events to all subscribers. Nothing is kept
 * except the current tab list, which every new subscriber receives right after `hello`.
 */
export class LogHub {
  private subscribers = new Set<LogSocket>();
  private tabs: string[] = [];

  /** False when nobody listens, so callers can skip building expensive events. */
  get active() {
    return this.subscribers.size > 0;
  }

  subscribe(request: Request): Response {
    const { response, socket } = Deno.upgradeWebSocket(request, wsUpgradeOptions(request));
    this.attach(socket);
    return response;
  }

  /** Adds `socket` as subscriber once it is open. */
  attach(socket: LogSocket) {
    socket.onopen = () => {
      this.subscribers.add(socket);
      send(socket, { type: 'hello', ts: Date.now() });
      send(socket, { type: 'tabs', tabs: this.tabs });
    };
    socket.onclose = () => this.subscribers.delete(socket);
    socket.onerror = () => this.subscribers.delete(socket);
  }

  publish(event: LogEvent) {
    if (!this.active) return;
    const data = JSON.stringify(event);
    for (const socket of this.subscribers) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      // A client that does not keep up would make the server buffer without limit.
      if (socket.bufferedAmount > MAX_BUFFERED_BYTES) {
        this.subscribers.delete(socket);
        try {
          socket.close(1008, 'log subscriber too slow');
        } catch {
          // already closing
        }
        continue;
      }
      try {
        socket.send(data);
      } catch {
        this.subscribers.delete(socket);
      }
    }
  }

  setTabs(tabs: Iterable<string>) {
    this.tabs = [...tabs].sort();
    this.publish({ type: 'tabs', tabs: this.tabs });
  }
}

function send(socket: LogSocket, event: LogEvent) {
  try {
    socket.send(JSON.stringify(event));
  } catch {
    // closed meanwhile
  }
}
