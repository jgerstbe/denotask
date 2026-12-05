import { assertEquals } from '@std/assert';
import { LogHub, type LogSocket, MAX_BUFFERED_BYTES } from '../../api/LogHub.ts';

function fakeSocket() {
  const socket = {
    readyState: WebSocket.CONNECTING as number,
    bufferedAmount: 0,
    sent: [] as string[],
    closed: undefined as number | undefined,
    onopen: null,
    onclose: null,
    onerror: null,
    send(data: string) {
      this.sent.push(data);
    },
    close(code?: number) {
      this.closed = code;
      this.readyState = WebSocket.CLOSING;
    },
  };
  return socket;
}

function open(hub: LogHub, socket: ReturnType<typeof fakeSocket>) {
  hub.attach(socket as unknown as LogSocket);
  socket.readyState = WebSocket.OPEN;
  (socket.onopen as unknown as () => void)();
}

Deno.test('LogHub disconnects subscribers that do not keep up', () => {
  const hub = new LogHub();
  const fast = fakeSocket();
  const slow = fakeSocket();
  open(hub, fast);
  open(hub, slow);
  assertEquals(fast.sent.length, 2); // hello + tabs

  slow.bufferedAmount = MAX_BUFFERED_BYTES + 1;
  hub.setTabs(['a']);
  assertEquals(fast.sent.length, 3);
  assertEquals(slow.sent.length, 2);
  assertEquals(slow.closed, 1008);

  // The slow one is gone for good.
  slow.bufferedAmount = 0;
  hub.setTabs(['b']);
  assertEquals(slow.sent.length, 2);
  assertEquals(fast.sent.length, 4);
  assertEquals(hub.active, true);
});
