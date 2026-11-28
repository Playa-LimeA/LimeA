import assert from 'node:assert/strict';
import test from 'node:test';
import { createTownRunAccess } from './town-run-access.ts';

const context = { runId: 'run', sessionId: 'session', mode: 'chat' as const };
const state = { scene: 'home', point: 'home_idle', activity: 'idle', updatedAt: Date.now() };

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
