import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import type { StoredCharacterRevision } from '../../application/ports/character-library-store.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import { openDatabase } from './open-database.ts';

const migrationsDirectory = resolve('src/infrastructure/database/migrations');
const alice = { characterId: 'alice', residentGeneration: 2 };
const bob = { characterId: 'bob', residentGeneration: 3 };
const claimDefaults = {
  pluginDigest: 'digest-1',
  participants: [alice, bob],
  localDay: '2026-04-01',
  now: 1_700_000_000_000,
};

function makeCard(id: string, revision = 1): StoredCharacterRevision {
  return {
    summary: {
      characterId: id,
      revision,
      name: `角色-${id}`,
      description: `公开简介-${id}`,
      version: '1',
      avatar: null,
      cover: null,
      builtin: false,
    },
    runtime: {
      system: `系统设定-${id}`,
      soul: `公开性格-${id}`,
      voiceExamples: `公开语气-${id}`,
      worldbook: [],
    },
    archive: new Uint8Array(),
  };
}

async function createFixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-town-events-db-'));
  const options = { databasePath: join(directory, 'data.sqlite'), migrationsDirectory };
  let database = await openDatabase(options);
  t.after(async () => {
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  });
  database.store.initializeCharacterLibrary(
    [BLANK_CHARACTER_ID, 'alice', 'bob'].map((id) => makeCard(id)),
  );
  return {
    get store() {
      return database.store;
    },
    reserve(eventKey: string, input: Partial<typeof claimDefaults> = {}) {
      const claim = database.store.claimTownEventPolish({ eventKey, ...claimDefaults, ...input });
      if (claim.status !== 'claimed') assert.fail(`Expected reservation, got ${claim.status}`);
      return claim;
    },
    async restart() {
      database.close();
      database = await openDatabase(options);
    },
  };
}

test('0114_town_events 默认关闭、每日润色上限默认 3 且支持持久化更新', async (t) => {
  const f = await createFixture(t);
  assert.deepEqual(f.store.getTownEventSettings(), {
    enabled: false,
    dailyPolishLimit: 3,
    revision: 0,
  });

  const enabled = f.store.updateTownEventSettings({ enabled: true, dailyPolishLimit: 5 });
  assert.deepEqual(enabled, { enabled: true, dailyPolishLimit: 5, revision: 1 });

  await f.restart();
  assert.deepEqual(f.store.getTownEventSettings(), {
    enabled: true,
    dailyPolishLimit: 5,
    revision: 1,
  });
});

test('发送记录迁移保留旧任务和文案，并为可能已发送的任务登记发送日', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(await readFile(join(migrationsDirectory, '0114_town_events.sql'), 'utf8'));
  const insert = db.prepare(
    `INSERT INTO town_event_polish_jobs
     (id, event_key, plugin_digest, participant_stamps, local_day, state, polished_text, created_at)
     VALUES (?, ?, 'digest-1', '[]', ?, ?, ?, 0)`,
  );
  const oldJobs = [
    ['claimed', null, claimDefaults.localDay],
    ['no-model', null, null],
    ['polished', '旧版润色文案', claimDefaults.localDay],
    ['skip', null, claimDefaults.localDay],
  ] as const;
  for (const [state, text] of oldJobs) {
    insert.run(state, state, claimDefaults.localDay, state, text);
  }

  db.exec(await readFile(join(migrationsDirectory, '0115_event_polish_dispatch.sql'), 'utf8'));
  const actual = db
    .prepare('SELECT state, polished_text, dispatch_day FROM town_event_polish_jobs ORDER BY state')
    .all()
    .map(({ state, polished_text, dispatch_day }) => [state, polished_text, dispatch_day]);
  assert.deepEqual(actual, oldJobs);
});

test('润色意图占位遵循默认关闭、每日配额硬上限、eventKey 幂等与空白角色拦截', async (t) => {
  const f = await createFixture(t);
  assert.deepEqual(f.store.claimTownEventPolish({ ...claimDefaults, eventKey: 'k-disabled' }), {
    status: 'disabled',
  });

  f.store.updateTownEventSettings({ enabled: true, dailyPolishLimit: 1 });
  assert.deepEqual(
    f.store.claimTownEventPolish({
      ...claimDefaults,
      eventKey: 'k-blank',
      participants: [{ characterId: BLANK_CHARACTER_ID, residentGeneration: 1 }],
    }),
    { status: 'invalid-resident' },
  );
  assert.deepEqual(
    f.store.claimTownEventPolish({
      ...claimDefaults,
      eventKey: 'k-missing',
      participants: [alice, { characterId: 'ghost', residentGeneration: 1 }],
    }),
    { status: 'invalid-resident' },
  );

  const first = f.reserve('k-1');
  assert.equal(first.participants.length, 2);

  // 配额已满（1/1），新 eventKey 被拦截
  assert.deepEqual(f.store.claimTownEventPolish({ ...claimDefaults, eventKey: 'k-2' }), {
    status: 'quota-exceeded',
  });

  // 结算为 polished 后，相同 eventKey 幂等返回已有结果且不扣配额
  assert.equal(
    f.store.startTownEventPolishJob({ jobId: first.jobId, localDay: claimDefaults.localDay }),
    'started',
  );
  assert.equal(
    f.store.settleTownEventPolishJob({
      jobId: first.jobId,
      state: 'polished',
      polishedText: '两人在咖啡厅聊了很久。',
    }),
    true,
  );
  assert.deepEqual(
    f.store.claimTownEventPolish({
      ...claimDefaults,
      eventKey: 'k-1',
      participants: [bob, alice, bob],
    }),
    { status: 'existing', state: 'polished', polishedText: '两人在咖啡厅聊了很久。' },
  );
  for (const invalidCache of [
    { pluginDigest: 'updated-digest' },
    { participants: [alice] },
    { participants: [alice, { ...bob, residentGeneration: 4 }] },
  ]) {
    assert.deepEqual(
      f.store.claimTownEventPolish({ ...claimDefaults, ...invalidCache, eventKey: 'k-1' }),
      { status: 'existing', state: 'skip', polishedText: null },
    );
  }
  f.store.updateTownEventSettings({ enabled: false });
  assert.deepEqual(f.store.claimTownEventPolish({ ...claimDefaults, eventKey: 'k-1' }), {
    status: 'disabled',
  });
});

test('跨午夜的润色请求按实际发送日计算配额', async (t) => {
  const f = await createFixture(t);
  f.store.updateTownEventSettings({ enabled: true, dailyPolishLimit: 1 });
  const priorDay = f.reserve('reserved-yesterday');
  const today = '2026-04-02';
  const newDay = f.reserve('reserved-today', { localDay: today });
  assert.equal(
    f.store.startTownEventPolishJob({ jobId: priorDay.jobId, localDay: today }),
    'started',
  );
  assert.equal(
    f.store.startTownEventPolishJob({ jobId: newDay.jobId, localDay: today }),
    'quota-exceeded',
  );
  assert.equal(f.store.settleTownEventPolishJob({ jobId: newDay.jobId, state: 'skip' }), true);
  assert.deepEqual(
    f.store.claimTownEventPolish({ ...claimDefaults, eventKey: 'next-today', localDay: today }),
    { status: 'quota-exceeded' },
  );
  f.reserve('next-tomorrow', { localDay: '2026-04-03' });
});

test('重启后保留发送配额并释放未发送的占位，两类任务均不重放', async (t) => {
  const f = await createFixture(t);
  f.store.updateTownEventSettings({ enabled: true, dailyPolishLimit: 2 });
  const { jobId } = f.reserve('k-interrupted');
  assert.equal(
    f.store.startTownEventPolishJob({ jobId, localDay: claimDefaults.localDay }),
    'started',
  );
  f.reserve('k-waiting');

  await f.restart();
  assert.equal(f.store.recoverTownEventPolishJobs(), 2);
  assert.equal(f.store.recoverTownEventPolishJobs(), 0);

  assert.deepEqual(f.store.claimTownEventPolish({ ...claimDefaults, eventKey: 'k-interrupted' }), {
    status: 'existing',
    state: 'unknown',
    polishedText: null,
  });
  assert.deepEqual(f.store.claimTownEventPolish({ ...claimDefaults, eventKey: 'k-waiting' }), {
    status: 'existing',
    state: 'skip',
    polishedText: null,
  });
  f.reserve('k-after-restart');
  assert.deepEqual(f.store.claimTownEventPolish({ ...claimDefaults, eventKey: 'k-no-quota' }), {
    status: 'quota-exceeded',
  });
});

test('润色失败同样计入当日配额，避免换 eventKey 反复调用模型', async (t) => {
  const f = await createFixture(t);
  f.store.updateTownEventSettings({ enabled: true, dailyPolishLimit: 1 });
  const { jobId } = f.reserve('k-failed');
  assert.equal(
    f.store.startTownEventPolishJob({ jobId, localDay: claimDefaults.localDay }),
    'started',
  );
  assert.equal(f.store.settleTownEventPolishJob({ jobId, state: 'failed' }), true);
  assert.deepEqual(f.store.claimTownEventPolish({ ...claimDefaults, eventKey: 'k-next' }), {
    status: 'quota-exceeded',
  });
});

test('关闭再开启后保留已发送配额，丢弃取消任务的文案并释放未发送的占位', async (t) => {
  const f = await createFixture(t);
  f.store.updateTownEventSettings({ enabled: true, dailyPolishLimit: 2 });
  const { jobId } = f.reserve('k-disable');
  f.reserve('k-waiting');
  assert.equal(
    f.store.startTownEventPolishJob({ jobId, localDay: claimDefaults.localDay }),
    'started',
  );

  f.store.updateTownEventSettings({ enabled: false });
  f.store.updateTownEventSettings({ enabled: true });
  assert.equal(
    f.store.settleTownEventPolishJob({ jobId, state: 'polished', polishedText: '已经取消' }),
    false,
  );
  assert.deepEqual(f.store.claimTownEventPolish({ ...claimDefaults, eventKey: 'k-disable' }), {
    status: 'existing',
    state: 'skip',
    polishedText: null,
  });
  f.reserve('k-remaining');
  assert.deepEqual(f.store.claimTownEventPolish({ ...claimDefaults, eventKey: 'k-no-quota' }), {
    status: 'quota-exceeded',
  });
});

test('切换纯模板模式取消未发送任务，已登记发送的任务可以结算', async (t) => {
  const f = await createFixture(t);
  f.store.updateTownEventSettings({ enabled: true, dailyPolishLimit: 2 });
  const sent = f.reserve('sent');
  const waiting = f.reserve('waiting');
  const localDay = claimDefaults.localDay;
  assert.equal(f.store.startTownEventPolishJob({ jobId: sent.jobId, localDay }), 'started');

  f.store.updateTownEventSettings({ dailyPolishLimit: 0 });
  assert.equal(
    f.store.startTownEventPolishJob({ jobId: waiting.jobId, localDay }),
    'quota-exceeded',
  );
  assert.equal(
    f.store.settleTownEventPolishJob({
      jobId: sent.jobId,
      state: 'polished',
      polishedText: '已发送',
    }),
    true,
  );
  f.store.updateTownEventSettings({ dailyPolishLimit: 2 });
  assert.equal(f.store.startTownEventPolishJob({ jobId: waiting.jobId, localDay }), 'disabled');
  f.reserve('next');
});

test('发送和结算都复核角色卡，定向取消保留其他角色的占位', async (t) => {
  const f = await createFixture(t);
  f.store.updateTownEventSettings({ enabled: true, dailyPolishLimit: 4 });
  const doomed = f.reserve('about-bob');
  const queued = f.reserve('queued-bob');
  f.reserve('cancel-bob');
  const unaffected = f.reserve('alice', { participants: [alice] });
  const localDay = claimDefaults.localDay;
  assert.equal(f.store.startTownEventPolishJob({ jobId: doomed.jobId, localDay }), 'started');

  f.store.deleteCharacter('bob');
  assert.equal(
    f.store.startTownEventPolishJob({ jobId: queued.jobId, localDay }),
    'invalid-resident',
  );
  assert.equal(
    f.store.settleTownEventPolishJob({
      jobId: doomed.jobId,
      state: 'polished',
      polishedText: '角色已删除',
    }),
    false,
  );
  assert.equal(f.store.skipClaimedTownEventPolishJobs({ characterId: 'bob' }), 2);
  assert.equal(f.store.startTownEventPolishJob({ jobId: unaffected.jobId, localDay }), 'started');
  assert.deepEqual(f.store.claimTownEventPolish({ ...claimDefaults, eventKey: 'about-bob' }), {
    status: 'existing',
    state: 'skip',
    polishedText: null,
  });
});
