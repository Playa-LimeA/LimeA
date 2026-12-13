import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { openDatabase } from './open-database.ts';

const migrationsDirectory = resolve('src/infrastructure/database/migrations');

async function createFixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-games-db-'));
  const databasePath = join(directory, 'data.sqlite');
  let database = await openDatabase({ databasePath, migrationsDirectory });
  t.after(async () => {
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  });
  return {
    get store() {
      return database.store;
    },
    async reopen() {
      database.close();
      database = await openDatabase({ databasePath, migrationsDirectory });
    },
  };
}

const seats = [
  { seatId: 'u', position: 0, kind: 'user' as const, displayName: '你' },
  {
    seatId: 'a',
    position: 1,
    kind: 'character' as const,
    characterId: 'c-a',
    characterRevision: 3,
    displayName: '小葵',
  },
];

function create(store: { createGameMatch: (input: never) => void }, matchId = 'm1') {
  store.createGameMatch({
    matchId,
    game: 'draw-guess',
    ruleVersion: 1,
    options: { banter: 2 },
    state: { step: 0 },
    seats,
    now: 1,
  } as never);
}

test('对局提交校验期望序号，clientActionId 去重返回第一次的事件', async (t) => {
  const fixture = await createFixture(t);
  const { store } = fixture;
  create(store);
  const commit = (expectedSequence: number, clientActionId: string | null, step: number) =>
    store.commitGameAction({
      matchId: 'm1',
      expectedSequence,
      seatId: 'u',
      actor: 'user',
      action: { op: 'guess' },
      events: [{ step }],
      clientActionId,
      state: { step },
      status: 'active',
      now: 2,
    });
  assert.deepEqual(commit(0, 'x1', 1), { ok: true, sequence: 1 });
  assert.deepEqual(commit(0, 'x2', 2), { ok: false, reason: 'conflict', sequence: 1 });
  assert.deepEqual(commit(1, 'x1', 9), {
    ok: false,
    reason: 'duplicate',
    sequence: 1,
    events: [{ step: 1 }],
  });
  const match = store.getGameMatch('m1');
  assert.equal(match?.sequence, 1);
  assert.deepEqual(match?.state, { step: 1 });
  assert.equal(match?.seats[1]?.characterRevision, 3);
});

test('重启后进行中的对局交给服务暂停，未结束的调用标为未知；画作按段保存', async (t) => {
  const fixture = await createFixture(t);
  create(fixture.store);
  fixture.store.beginGameModelCall({
    callId: 'c1',
    matchId: 'm1',
    round: 0,
    seatId: 'a',
    purpose: 'look',
    now: 2,
  });
  fixture.store.beginGameModelCall({
    callId: 'c2',
    matchId: 'm1',
    round: 0,
    seatId: 'a',
    purpose: 'draw',
    now: 2,
  });
  fixture.store.settleGameModelCall({
    callId: 'c2',
    status: 'settled',
    usage: { tokens: 10 },
    now: 3,
  });
  fixture.store.putGameAsset({
    matchId: 'm1',
    round: 0,
    kind: 'segment',
    segment: 0,
    data: { a: 1 },
    now: 3,
  });
  fixture.store.putGameAsset({
    matchId: 'm1',
    round: 0,
    kind: 'segment',
    segment: 0,
    data: { a: 2 },
    now: 4,
  });
  fixture.store.putGameAsset({
    matchId: 'm1',
    round: 0,
    kind: 'segment',
    segment: 1,
    data: { b: 1 },
    now: 4,
  });
  await fixture.reopen();
  assert.deepEqual(fixture.store.recoverGameMatches(), { matchIds: ['m1'], unknownCalls: 1 });
  assert.deepEqual(
    fixture.store.listGameAssets('m1').map((asset) => asset.data),
    [{ a: 2 }, { b: 1 }],
  );
  assert.equal(fixture.store.getGameMatch('m1')?.modelCalls, 2);
  fixture.store.deleteGameMatch('m1');
  assert.equal(fixture.store.getGameMatch('m1'), null);
  assert.deepEqual(fixture.store.listGameAssets('m1'), []);
});
