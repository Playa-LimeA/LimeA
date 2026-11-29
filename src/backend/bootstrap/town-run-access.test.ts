import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { createPluginToolRegistry, pluginToolName } from '../../plugins/backend/tool-registry.ts';
import { pluginManifestSchema } from '../../shared/contracts/plugin-manifest.ts';
import { createTownRunAccess } from './town-run-access.ts';

const context = { runId: 'run', sessionId: 'session', mode: 'chat' as const };
const state = { scene: 'home', point: 'home_idle', activity: 'idle', updatedAt: Date.now() };
const townToolManifest = pluginManifestSchema.parse({
  id: 'chat.town',
  name: '陪伴小镇',
  version: '0.2.0',
  apiVersion: 13,
  hostVersion: '>=0.1.0',
  entry: 'backend.mjs',
  permissions: ['character:town-state', 'character:town-residents'],
  tools: [
    {
      id: 'visit',
      name: '前往地点',
      description: 'Visit a place in town',
      access: 'local',
      modes: ['chat'],
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
  ],
});

test('入住代次只能在本轮首次探测时绑定，退住与重新入住使旧运行失效', async () => {
  let generation: number | null = 1;
  const access = createTownRunAccess({
    installation: () => ({ key: 'installation:hash', residency: true }),
    role: async () => 'role-a',
    read: async () => (generation ? { ...state, residentGeneration: generation } : null),
  });
  assert.deepEqual(await access.actor(context), { characterId: 'role-a', residentGeneration: 1 });
  assert.deepEqual(await access.prompt(context, 'role-a'), { state });
  generation = null;
  assert.equal(await access.actor(context), null);
  assert.equal(await access.prompt(context, 'role-a'), undefined);
  generation = 2;
  assert.equal(await access.actor(context), null);
  assert.equal(await access.prompt(context, 'role-a'), undefined);
  assert.deepEqual(await access.actor({ ...context, runId: 'new-run' }), {
    characterId: 'role-a',
    residentGeneration: 2,
  });
});

test('无住客的新插件隐藏所有小镇提示，旧状态接口保留原有提示行为', async () => {
  let residency = true;
  let resident = false;
  const access = createTownRunAccess({
    installation: () => ({ key: 'installation:hash', residency }),
    role: async () => 'role-a',
    read: async () => (resident ? { ...state, residentGeneration: 1 } : null),
  });
  assert.equal(await access.prompt(context, 'role-a'), undefined);
  resident = true;
  assert.equal(await access.actor(context), null);
  assert.equal(await access.prompt(context, 'role-a'), undefined);
  residency = false;
  resident = false;
  assert.deepEqual(await access.prompt({ ...context, runId: 'legacy' }, 'role-a'), { state: null });
  assert.equal(await access.actor({ ...context, runId: 'legacy' }), null);
});

test('首次探测读取状态 300ms 超时后本轮锁定为无住客，之后入住也拿不到提示和工具', async (t) => {
  const timeouts: number[] = [];
  const controllers: AbortController[] = [];
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    timeouts.push(ms);
    const controller = new AbortController();
    controllers.push(controller);
    return controller.signal;
  });

  let resident = false;
  let readCalls = 0;
  let onReadStarted: (() => void) | undefined;
  const readStarted = new Promise<void>((resolveStarted) => {
    onReadStarted = resolveStarted;
  });

  const access = createTownRunAccess({
    installation: () => ({ key: 'installation:hash', residency: true }),
    role: async () => 'role-a',
    read: () => {
      readCalls++;
      if (readCalls === 1) {
        onReadStarted?.();
        return new Promise(() => {});
      }
      return Promise.resolve(resident ? { ...state, residentGeneration: 1 } : null);
    },
  });

  const firstProbe = access.prompt(context, 'role-a');
  await readStarted;
  assert.deepEqual(timeouts, [300]);
  controllers[0]!.abort(
    new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
  );

  assert.equal(await firstProbe, undefined);

  // 之后角色入住，同一轮仍锁定为 null，不再读取，也拿不到提示和工具授权
  resident = true;
  assert.equal(await access.prompt(context, 'role-a'), undefined);
  assert.equal(await access.actor(context), null);
  assert.equal(readCalls, 1);

  const registry = createPluginToolRegistry(undefined, access.actor);
  registry.facade(townToolManifest, () => true).register('visit', async () => ({ ok: true }));
  assert.deepEqual(registry.definitions(context), []);

  // 新的一轮可以重新探测并正常授权
  assert.deepEqual(await access.actor({ ...context, runId: 'next-run' }), {
    characterId: 'role-a',
    residentGeneration: 1,
  });
});

test('首次探测成功后执行工具前复核 300ms 超时，拒绝执行工具', async (t) => {
  const timeouts: number[] = [];
  const controllers: AbortController[] = [];
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    timeouts.push(ms);
    const controller = new AbortController();
    controllers.push(controller);
    return controller.signal;
  });

  let hangNextRead = false;
  let onHungReadStarted: (() => void) | undefined;
  const hungReadStarted = new Promise<void>((resolveStarted) => {
    onHungReadStarted = resolveStarted;
  });

  const access = createTownRunAccess({
    installation: () => ({ key: 'installation:hash', residency: true }),
    role: async () => 'role-a',
    read: () => {
      if (hangNextRead) {
        onHungReadStarted?.();
        return new Promise(() => {});
      }
      return Promise.resolve({ ...state, residentGeneration: 1 });
    },
  });

  const actor = await access.actor(context);
  assert.deepEqual(actor, { characterId: 'role-a', residentGeneration: 1 });
  assert.deepEqual(timeouts, [300]);

  let executed = 0;
  const registry = createPluginToolRegistry(undefined, access.actor);
  registry
    .facade(townToolManifest, () => true)
    .register('visit', async () => {
      executed++;
      return { ok: true };
    });
  const tool = registry
    .definitions(context, actor)
    .find((definition) => definition.name === pluginToolName(townToolManifest.id, 'visit'))!;
  assert.ok(tool);

  hangNextRead = true;
  const execution = tool.execute(
    {},
    {
      workspaceRoot: resolve('.'),
      ...context,
      conversationMode: 'chat',
      executionId: 'execution-timeout',
      signal: new AbortController().signal,
    },
  );
  await hungReadStarted;
  assert.deepEqual(timeouts, [300, 300]);
  controllers[1]!.abort(
    new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
  );

  await assert.rejects(execution, /plugin-tool-unavailable/);
  assert.equal(executed, 0);
});
