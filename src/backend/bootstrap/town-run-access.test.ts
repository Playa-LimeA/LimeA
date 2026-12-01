import assert from 'node:assert/strict';
import test from 'node:test';
import { createTownRunAccess } from './town-run-access.ts';

const context = { runId: 'run', sessionId: 'session', mode: 'chat' as const };
const state = { scene: 'home', point: 'home_idle', activity: 'idle', updatedAt: Date.now() };
const virtualClock = { mode: 'virtual', at: new Date(2026, 10, 29, 18, 15).getTime() };
const recentEvents = ['刚和两位住客打过招呼。'];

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

test('普通聊天组合新增场景、小镇时钟与近期事件，工具授权无需读时钟', async () => {
  const expandedState = {
    ...state,
    scene: 'electronics_store',
    point: 'demo_counter',
    activity: 'trying_electronics',
  };
  const realClock = { mode: 'real', at: new Date(2026, 10, 29, 9, 15).getTime() };
  let clock = realClock;
  let clockReads = 0;
  let resident = true;
  const access = createTownRunAccess({
    installation: () => ({ key: 'installation:hash', residency: true, events: true }),
    role: async () => 'role-a',
    read: async () => (resident ? { ...expandedState, residentGeneration: 1, recentEvents } : null),
    readClock: async () => {
      clockReads++;
      return clock;
    },
    eventsEnabled: async () => true,
  });

  assert.deepEqual(await access.actor(context), { characterId: 'role-a', residentGeneration: 1 });
  assert.equal(clockReads, 0);
  assert.deepEqual(await access.prompt(context, 'role-a'), {
    state: expandedState,
    clock: realClock,
    recentEvents,
  });
  clock = virtualClock;
  assert.deepEqual(await access.prompt({ ...context, runId: 'next' }, 'role-a'), {
    state: expandedState,
    clock: virtualClock,
    recentEvents,
  });
  resident = false;
  assert.equal(await access.prompt({ ...context, runId: 'guest' }, 'role-a'), undefined);
  assert.equal(clockReads, 2);
});

test('时钟或状态不可用时仍保留独立校验通过的提示字段', async () => {
  let missingClock = true;
  let invalidScene = false;
  const access = createTownRunAccess({
    installation: () => ({ key: 'installation:hash', residency: true, events: true }),
    role: async () => 'role-a',
    read: async () => ({
      ...state,
      scene: invalidScene ? 'unsupported_scene' : state.scene,
      residentGeneration: 1,
      recentEvents,
    }),
    readClock: async () => {
      if (missingClock) throw new Error('unknown plugin command');
      return virtualClock;
    },
    eventsEnabled: async () => true,
  });

  assert.deepEqual(await access.prompt(context, 'role-a'), { state, recentEvents });
  missingClock = false;
  invalidScene = true;
  assert.deepEqual(await access.prompt({ ...context, runId: 'next' }, 'role-a'), {
    state: null,
    clock: virtualClock,
    recentEvents,
  });
});

test('时钟读取超时时保留本轮已经确认的位置和事件', async (t) => {
  const keepEventLoop = setTimeout(() => {}, 1_000);
  t.after(() => clearTimeout(keepEventLoop));
  const access = createTownRunAccess({
    installation: () => ({ key: 'installation:hash', residency: true, events: true }),
    role: async () => 'role-a',
    read: async () => ({ ...state, residentGeneration: 1, recentEvents }),
    readClock: () => new Promise(() => {}),
    eventsEnabled: async () => true,
  });
  assert.deepEqual(await access.prompt(context, 'role-a'), { state, recentEvents });
});

test('近期事件受权限和开关限制，非普通聊天不读取小镇数据', async () => {
  let permission = false;
  let enabled = true;
  let reads = 0;
  const access = createTownRunAccess({
    installation: () => ({ key: 'installation:hash', residency: true, events: permission }),
    role: async () => 'role-a',
    read: async () => {
      reads++;
      return { ...state, residentGeneration: 1, recentEvents };
    },
    readClock: async () => virtualClock,
    eventsEnabled: async () => enabled,
  });

  assert.deepEqual(await access.prompt(context, 'role-a'), { state, clock: virtualClock });
  permission = true;
  enabled = false;
  assert.deepEqual(await access.prompt({ ...context, runId: 'disabled' }, 'role-a'), {
    state,
    clock: virtualClock,
  });
  enabled = true;
  assert.equal(await access.prompt({ ...context, mode: 'group' }, 'role-a'), undefined);
  assert.equal(reads, 2);
});

test('读取时钟期间替换同标识和摘要的插件实例也会丢弃本轮上下文', async () => {
  const started = Promise.withResolvers<void>();
  const sample = Promise.withResolvers<unknown>();
  let instance = {};
  const access = createTownRunAccess({
    installation: () => ({ key: 'installation:hash', instance, residency: true, events: true }),
    role: async () => 'role-a',
    read: async () => ({ ...state, residentGeneration: 1, recentEvents }),
    readClock: () => {
      started.resolve();
      return sample.promise;
    },
    eventsEnabled: async () => true,
  });

  const pending = access.prompt(context, 'role-a');
  await started.promise;
  instance = {};
  sample.resolve(virtualClock);
  assert.equal(await pending, undefined);
});
