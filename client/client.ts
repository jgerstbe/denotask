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

const ws = new WebSocket(`${WS_URL}?bearerToken=${encodeURIComponent(TAB_TOKEN)}`);
ws.onopen = () =>
  ws.send(JSON.stringify({
    'type': 'registerHandler',
    'tab': TAB_NAME,
  }));
ws.onmessage = (m) => {
  try {
    const { requestId, request } = JSON.parse(m.data);
    const name = getName(request.url);
    console.log('Got message', requestId, request, name);
    return ws.send(JSON.stringify({
      requestId,
      response: {
        mime: 'text/plain',
        status: 200,
        payload: 'hello from the ws client ' + name + ' ' + requestId,
      },
    }));
  } catch {
    console.log('could not parse message', m.data);
  }
};
ws.onclose = () => console.log('Exited');

function getName(url: string) {
  const u = new URL(url);
  return u.searchParams.get('name');
}
