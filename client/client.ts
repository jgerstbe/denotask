import { connectTab, DEFAULT_WS_URL, loadEnv, resolveToken } from './tabClient.ts';

// Uses the same .env as the server: TAB_TOKEN, else the first entry of TAB_TOKENS or
// ADMIN_API_KEYS.
const env = await loadEnv();

const WS_URL = env('DENOTASK_WS_URL') || DEFAULT_WS_URL;
const TAB_NAME = env('TAB_NAME') || 'hello-tab';
const TAB_TOKEN = resolveToken(env);
if (!TAB_TOKEN) {
  console.error('Set TAB_TOKEN (or TAB_TOKENS in .env) to the bearer token of the server.');
  Deno.exit(1);
}

const client = connectTab({
  wsUrl: WS_URL,
  tab: TAB_NAME,
  token: TAB_TOKEN,
  onRequest: (request, requestId) => {
    const url = new URL(request.url);
    console.log(`${request.method} ${url.pathname}${url.search} (${requestId})`);
    return {
      mime: 'text/plain',
      status: 200,
      payload: 'hello from the ws client ' + url.searchParams.get('name') + ' ' + requestId,
    };
  },
});

// Ctrl+C closes the connection, so the server frees the tab right away.
Deno.addSignalListener('SIGINT', () => client.close());

Deno.exit(await client.done);
