import { assertEquals } from '@std/assert';

Deno.test('deno.json defines required runtime tasks', async () => {
  const raw = await Deno.readTextFile('deno.json');
  const config = JSON.parse(raw) as {
    tasks?: Record<string, string>;
  };

  assertEquals(typeof config.tasks?.start, 'string');
  assertEquals(typeof config.tasks?.check, 'string');
  assertEquals(typeof config.tasks?.lint, 'string');
  assertEquals(typeof config.tasks?.test, 'string');
});
