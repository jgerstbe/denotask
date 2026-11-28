import { load as loadDotenv } from '@std/dotenv';

// Uses the same .env as the server: TAB_TOKEN, or else the first entry of TAB_TOKENS.
const dotenv = await loadDotenv();
const env = (key: string) => Deno.env.get(key) ?? dotenv[key];

const WS_URL = env('DENOTASK_WS_URL') || 'ws://denotask.localhost:4505/ws';
const TAB_NAME = env('TAB_NAME') || 'hello-tab';
const TAB_TOKEN = env('TAB_TOKEN') || env('TAB_TOKENS')?.split(',')[0]?.trim();
if (!TAB_TOKEN) {
  console.error('Set TAB_TOKEN (or TAB_TOKENS in .env) to the bearer token of the server.');
  Deno.exit(1);
}

type TabRequest = {
  requestId: string;
  request: { url: string; method: string; body?: unknown };
};

let registered = false;

const ws = new WebSocket(`${WS_URL}?bearerToken=${encodeURIComponent(TAB_TOKEN)}`);
ws.onopen = () =>
  ws.send(JSON.stringify({
    'type': 'registerHandler',
    'tab': TAB_NAME,
  }));

ws.onmessage = (m) => {
  let message: unknown;
  try {
    message = JSON.parse(m.data);
  } catch {
    return console.error('Could not parse message', m.data);
  }

  // Plain strings are status messages from the server.
  if (typeof message === 'string') {
    if (message.includes('Successfully set as handler')) {
      registered = true;
      const host = new URL(WS_URL).host;
      const scheme = WS_URL.startsWith('wss:') ? 'https' : 'http';
      console.log(`Registered as tab ${TAB_NAME}: ${scheme}://${TAB_NAME}.${host}/`);
    } else if (!message.startsWith('You are Client') && !message.includes('Could not register')) {
      // A failed registration is reported by the close event.
      console.log(`[server] ${message}`);
    }
    return;
  }

  const { requestId, request } = message as TabRequest;
  if (!requestId || !request?.url) return console.error('Unexpected message', message);

  const url = new URL(request.url);
  console.log(`${request.method} ${url.pathname}${url.search} (${requestId})`);
  ws.send(JSON.stringify({
    requestId,
    response: {
      mime: 'text/plain',
      status: 200,
      payload: 'hello from the ws client ' + url.searchParams.get('name') + ' ' + requestId,
    },
  }));
};

ws.onerror = () => {}; // the close event below reports the reason

ws.onclose = (event) => {
  // WebSockets do not expose the HTTP status of a failed upgrade, so a 401/403/503 looks the same.
  const reason = event.reason ||
    (registered
      ? 'connection lost'
      : 'connection failed (wrong TAB_TOKEN, wrong DENOTASK_WS_URL or tabs disabled on the server)');
  console.error(`Disconnected (${event.code}): ${reason}`);
  Deno.exit(registered && event.code === 1000 ? 0 : 1);
};

// Ctrl+C closes the connection, so the server frees the tab right away.
Deno.addSignalListener('SIGINT', () => {
  ws.close(1000, 'client stopped');
});
