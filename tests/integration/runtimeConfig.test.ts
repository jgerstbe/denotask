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

Deno.test('server tasks may read every runtime env variable', async () => {
  const config = JSON.parse(await Deno.readTextFile('deno.json')) as {
    tasks: Record<string, string>;
    imports: Record<string, string>;
  };
  for (const task of ['start', 'dev', 'start:inspect']) {
    for (const name of ['TAB_TOKENS', 'ADMIN_API_KEYS', 'TASK_TIMEOUT_MS', 'MAX_BODY_BYTES']) {
      assertEquals(config.tasks[task].includes(name), true, `${task} lacks ${name}`);
    }
  }
  assertEquals(config.imports.denotask, './api/handler.ts');
});

Deno.test('task processes map the denotask specifier to api/handler.ts', async () => {
  const config = JSON.parse(await Deno.readTextFile('api/task-config.json'));
  assertEquals(config.imports.denotask, './handler.ts');
});

Deno.test('admin tasks start the launcher with minimal permissions', async () => {
  const config = JSON.parse(await Deno.readTextFile('deno.json')) as {
    tasks: Record<string, string>;
  };
  for (const task of ['start:admin', 'dev:admin']) {
    const command = config.tasks[task];
    assertEquals(command.includes('admin/launch.ts'), true, `${task} lacks the launcher`);
    // Write access is granted by the launcher to LOCAL_TASK_DIR only.
    assertEquals(command.includes('--allow-write'), false, `${task} grants write access`);
    assertEquals(command.includes('--allow-run=deno'), true, `${task} cannot spawn deno`);
  }
  assertEquals(config.tasks['dev:admin'].endsWith('--watch'), true);
  for (const task of ['fmt', 'lint', 'check']) {
    assertEquals(config.tasks[task].includes(' admin '), true, `${task} lacks admin/`);
  }
});
