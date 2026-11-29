import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { StoredCharacterRevision } from '../../application/ports/character-library-store.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import { openDatabase } from './open-database.ts';

const migrationsDirectory = resolve('src/infrastructure/database/migrations');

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

test('润色意图占位遵循默认关闭、每日配额硬上限、eventKey 幂等与空白角色拦截', async (t) => {
  const f = await createFixture(t);
  const baseClaim = {
    pluginDigest: 'digest-1',
    participantIds: ['alice', 'bob'],
    localDay: '2026-04-01',
    now: 1_700_000_000_000,
  };

  assert.deepEqual(f.store.claimTownEventPolish({ ...baseClaim, eventKey: 'k-disabled' }), {
    status: 'disabled',
  });

  f.store.updateTownEventSettings({ enabled: true, dailyPolishLimit: 1 });
  assert.deepEqual(
    f.store.claimTownEventPolish({
      ...baseClaim,
      eventKey: 'k-blank',
      participantIds: [BLANK_CHARACTER_ID],
    }),
    { status: 'invalid-resident' },
  );
  assert.deepEqual(
    f.store.claimTownEventPolish({
      ...baseClaim,
      eventKey: 'k-missing',
      participantIds: ['alice', 'ghost'],
    }),
    { status: 'invalid-resident' },
  );

  const first = f.store.claimTownEventPolish({ ...baseClaim, eventKey: 'k-1' });
  assert.equal(first.status, 'claimed');
  if (first.status !== 'claimed') return;
  assert.equal(first.participants.length, 2);
  assert.equal(f.store.validateTownEventPolishJob({ jobId: first.jobId }), true);

  // 配额已满（1/1），新 eventKey 被拦截
  assert.deepEqual(f.store.claimTownEventPolish({ ...baseClaim, eventKey: 'k-2' }), {
    status: 'quota-exceeded',
  });

  // 结算为 polished 后，相同 eventKey 幂等返回已有结果且不扣配额
  f.store.settleTownEventPolishJob({
    jobId: first.jobId,
    state: 'polished',
    polishedText: '两人在咖啡厅聊了很久。',
  });
  assert.deepEqual(f.store.claimTownEventPolish({ ...baseClaim, eventKey: 'k-1' }), {
    status: 'existing',
    state: 'polished',
    polishedText: '两人在咖啡厅聊了很久。',
  });

  // 跨自然日后恢复新配额
  const nextDay = f.store.claimTownEventPolish({
    ...baseClaim,
    eventKey: 'k-next-day',
    localDay: '2026-04-02',
  });
  assert.equal(nextDay.status, 'claimed');
});

test('重启恢复将遗留 claimed 置为 unknown、不重放且继续计入当日配额', async (t) => {
  const f = await createFixture(t);
  f.store.updateTownEventSettings({ enabled: true, dailyPolishLimit: 1 });
  const claimed = f.store.claimTownEventPolish({
    eventKey: 'k-interrupted',
    pluginDigest: 'digest-1',
    participantIds: ['alice'],
    localDay: '2026-04-01',
    now: 1_700_000_000_000,
  });
  assert.equal(claimed.status, 'claimed');

  await f.restart();
  assert.equal(f.store.recoverTownEventPolishJobs(), 1);
  assert.equal(f.store.recoverTownEventPolishJobs(), 0);

  // 同 eventKey 返回 unknown，不重放
  assert.deepEqual(
    f.store.claimTownEventPolish({
      eventKey: 'k-interrupted',
      pluginDigest: 'digest-1',
      participantIds: ['alice'],
      localDay: '2026-04-01',
      now: 1_700_000_001_000,
    }),
    { status: 'existing', state: 'unknown', polishedText: null },
  );

  // unknown 仍然占用当日 1/1 配额
  assert.deepEqual(
    f.store.claimTownEventPolish({
      eventKey: 'k-after-restart',
      pluginDigest: 'digest-1',
      participantIds: ['alice'],
      localDay: '2026-04-01',
      now: 1_700_000_002_000,
    }),
    { status: 'quota-exceeded' },
  );
});

test('润色失败同样计入当日配额，避免换 eventKey 反复调用模型', async (t) => {
  const f = await createFixture(t);
  f.store.updateTownEventSettings({ enabled: true, dailyPolishLimit: 1 });
  const claimed = f.store.claimTownEventPolish({
    eventKey: 'k-failed',
    pluginDigest: 'digest-1',
    participantIds: ['alice'],
    localDay: '2026-04-01',
    now: 1_700_000_000_000,
  });
  assert.equal(claimed.status, 'claimed');
  if (claimed.status !== 'claimed') return;
  f.store.settleTownEventPolishJob({ jobId: claimed.jobId, state: 'failed' });
  assert.deepEqual(
    f.store.claimTownEventPolish({
      eventKey: 'k-next',
      pluginDigest: 'digest-1',
      participantIds: ['alice'],
      localDay: '2026-04-01',
      now: 1_700_000_001_000,
    }),
    { status: 'quota-exceeded' },
  );
});

test('关闭开关或删除角色时使进行中的 claimed 任务失效并标为 skip', async (t) => {
  const f = await createFixture(t);
  f.store.updateTownEventSettings({ enabled: true, dailyPolishLimit: 3 });

  const first = f.store.claimTownEventPolish({
    eventKey: 'k-disable',
    pluginDigest: 'digest-1',
    participantIds: ['alice'],
    localDay: '2026-04-01',
    now: 1_700_000_000_000,
  });
  assert.equal(first.status, 'claimed');
  f.store.updateTownEventSettings({ enabled: false });
  assert.equal(
    f.store.validateTownEventPolishJob({ jobId: first.status === 'claimed' ? first.jobId : '' }),
    false,
  );
  assert.deepEqual(
    f.store.claimTownEventPolish({
      eventKey: 'k-disable',
      pluginDigest: 'digest-1',
      participantIds: ['alice'],
      localDay: '2026-04-01',
      now: 1_700_000_000_000,
    }),
    { status: 'existing', state: 'skip', polishedText: null },
  );

  f.store.updateTownEventSettings({ enabled: true });
  const second = f.store.claimTownEventPolish({
    eventKey: 'k-delete',
    pluginDigest: 'digest-1',
    participantIds: ['alice', 'bob'],
    localDay: '2026-04-01',
    now: 1_700_000_001_000,
  });
  assert.equal(second.status, 'claimed');
  if (second.status !== 'claimed') return;

  f.store.deleteCharacter('bob');
  assert.equal(f.store.validateTownEventPolishJob({ jobId: second.jobId }), false);
  assert.equal(f.store.skipClaimedTownEventPolishJobs({ characterId: 'bob' }), 1);
  assert.deepEqual(
    f.store.claimTownEventPolish({
      eventKey: 'k-delete',
      pluginDigest: 'digest-1',
      participantIds: ['alice', 'bob'],
      localDay: '2026-04-01',
      now: 1_700_000_001_000,
    }),
    { status: 'existing', state: 'skip', polishedText: null },
  );
});
