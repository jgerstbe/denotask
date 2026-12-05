import { assert, assertEquals, assertStringIncludes } from '@std/assert';
import { connectTab } from '../../client/tabClient.ts';
import {
  BEARER_TOKEN,
  connectTabClient,
  createTaskFixtures,
  FUNCTIONS_SUBDOMAIN,
  startServer,
  waitFor,
} from './helpers.ts';

Deno.test({
  name: 'e2e: tab client waits while the tab name is taken',
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const taskDir = await createTaskFixtures();
    const server = await startServer(taskDir);
    // A query in the URL is kept, the token is added as another parameter.
    const wsUrl = `ws://${FUNCTIONS_SUBDOMAIN}.localhost:${server.port}/ws?client=e2e`;
    const errors: string[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => errors.push(args.join(' '));
    try {
      await t.step('retries until the old handler is gone, then registers', async () => {
        const holder = await connectTabClient(server, 'busy', () => undefined);
        const client = connectTab({
          wsUrl,
          tab: 'busy',
          token: BEARER_TOKEN,
          nameWaitMs: 20_000,
          onRequest: () => ({ status: 200, mime: 'text/plain', payload: 'new handler' }),
        });
        try {
          await waitFor(() =>
            errors.some((e) => e.includes('waiting for tab name to become free'))
          );
          await holder.close();
          let body = '';
          await waitForAsync(async () => {
            const response = await fetch(server.url(`busy.${FUNCTIONS_SUBDOMAIN}`));
            body = await response.text();
            return response.status === 200;
          }, 10_000);
          assertEquals(body, 'new handler');
        } finally {
          client.close();
          assertEquals(await client.done, 0);
        }
      });

      await t.step('gives up after nameWaitMs while the tab stays taken', async () => {
        const holder = await connectTabClient(server, 'taken', () => undefined);
        try {
          const started = Date.now();
          const client = connectTab({
            wsUrl,
            tab: 'taken',
            token: BEARER_TOKEN,
            nameWaitMs: 1500,
            onRequest: () => ({ status: 200 }),
          });
          assertEquals(await client.done, 1);
          assert(Date.now() - started >= 1500);
          assert(errors.some((e) => e.includes('Registration rejected: ')));
          assertStringIncludes(errors.join('\n'), 'a handler already exists');
        } finally {
          await holder.close();
        }
      });

      await t.step('other rejections stop at once', async () => {
        const client = connectTab({
          wsUrl,
          tab: 'echo', // a task folder
          token: BEARER_TOKEN,
          onRequest: () => ({ status: 200 }),
        });
        assertEquals(await client.done, 1);
        assertStringIncludes(errors.at(-1)!, 'a task with this name already exists');
      });
    } finally {
      console.error = originalError;
      await server.stop();
      await Deno.remove(taskDir, { recursive: true });
    }
  },
});

async function waitForAsync(check: () => Promise<boolean>, timeoutMs: number) {
  const start = Date.now();
  while (!(await check())) {
    if (Date.now() - start > timeoutMs) throw new Error('waitForAsync timed out');
    await new Promise((r) => setTimeout(r, 100));
  }
}
