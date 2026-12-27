import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import type { CommitGameActionInput, WorldTransfer } from '../../application/ports/game-store.ts';
import { loadMigrations, migrateDatabase } from './migrations.ts';
import { openDatabase } from './open-database.ts';
import { requestDecks } from '../../application/games/ai-wars/decks.ts';
import { gameCenterRequestSchema } from '../../shared/contracts/game-center.ts';
import { buildsFor, ids } from '../../shared/games/ai-wars/catalog.ts';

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
    databasePath,
    get store() {
      return database.store;
    },
    async reopen() {
      database.close();
      database = await openDatabase({ databasePath, migrationsDirectory });
    },
  };
}

test('0139 在旧库追加牌组表，保留其他游戏的存档', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const all = loadMigrations(migrationsDirectory);
  const migrate = (n: string) =>
    migrateDatabase(
      db,
      all.filter((m) => m.id <= n),
      () => undefined,
      async () => undefined,
    );
  await migrate('0138_team_group_generic_plugin_grants');
  db.exec(`INSERT INTO game_matches(match_id,game,rule_version,status,options,sequence,state,created_at,updated_at)
    VALUES ('keep','limea-world',1,'paused','{}',1,'{"day":20}',10,20)`);
  const before = db.prepare('SELECT * FROM game_matches').all();
  await migrate('0139_ai_wars_decks');
  assert.deepEqual(db.prepare('SELECT * FROM game_matches').all(), before);
  assert.deepEqual(db.prepare('SELECT * FROM ai_wars_decks').all(), []);
});

test('自建牌组可存草稿、重启、修改与删除，非法卡表和过期版本不能写入', async (t) => {
  const db = await createFixture(t);
  const store = {
    listAiWarsDecks: async () => db.store.listAiWarsDecks(),
    saveAiWarsDeck: async (deck: Parameters<typeof db.store.saveAiWarsDeck>[0]) =>
      db.store.saveAiWarsDeck(deck),
    deleteAiWarsDeck: async (id: string, v: number) => db.store.deleteAiWarsDeck(id, v),
  };
  const save = {
    action: 'save',
    name: '夜宵食堂',
    hero: 'DeepSeek',
    cards: ['DeepSeek-01'],
  } as const;
  const input = (cards: string[]) => ({ ...save, cards });
  const check = (raw: unknown) =>
    gameCenterRequestSchema.safeParse({ op: 'ai-wars-decks', input: raw }).success;
  assert.ok(check(save));
  assert.ok(!check({ ...save, name: '  ' }));
  assert.ok(!check({ ...save, revision: 1 }));
  assert.ok(!check({ ...save, cards: Array(31).fill('DeepSeek-01') }));
  const cards = ids(buildsFor('DeepSeek')[0]!);
  for (const bad of [
    ['Bonus-01'],
    ['GPT-01'],
    ['Neutral-99'],
    Array<string>(3).fill('DeepSeek-01'),
    [...cards, 'DeepSeek-51'],
  ]) {
    await assert.rejects(requestDecks(store, input(bad)));
  }
  const draft = [...cards.slice(20), 'Neutral-52'];
  const created = await requestDecks(store, input(draft));
  assert.ok(created.op === 'ai-wars-saved');
  await db.reopen();
  assert.deepEqual(db.store.listAiWarsDecks(), [created.deck]);
  const { id, revision } = created.deck;
  const update = {
    ...input([...cards.slice(0, 29), 'DeepSeek-51']),
    name: '正式牌组',
    previous: { id, revision },
  };
  const changed = await requestDecks(store, update);
  assert.ok(changed.op === 'ai-wars-saved');
  assert.equal(changed.deck.revision, 2);
  assert.deepEqual(changed.deck.cards, update.cards);
  assert.equal((await requestDecks(store, update)).op, 'ai-wars-conflict');
  assert.equal(
    (await requestDecks(store, { action: 'delete', id, revision })).op,
    'ai-wars-conflict',
  );
  await db.reopen();
  assert.deepEqual(db.store.listAiWarsDecks(), [changed.deck]);
  assert.equal(
    (await requestDecks(store, { action: 'delete', id, revision: 2 })).op,
    'ai-wars-deleted',
  );
  assert.equal(
    (await requestDecks(store, { ...update, previous: { id, revision: 2 } })).op,
    'ai-wars-conflict',
  );
  assert.deepEqual(db.store.listAiWarsDecks(), []);
});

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

const sale: WorldTransfer = {
  id: 'sale:30:1',
  day: 30,
  from: 'customer:30:1',
  to: 'shop-1.software_v2',
  amount: 4900,
  kind: 'sale',
};
const refund: WorldTransfer = {
  id: 'refund:30:1',
  day: 32,
  from: sale.to,
  to: sale.from,
  amount: sale.amount,
  kind: 'refund',
  reference: sale.id,
};
function marketAction(
  matchId: string,
  worldTransfers: WorldTransfer[],
  expectedSequence = 0,
  clientActionId = 'advance-1',
): CommitGameActionInput {
  return {
    matchId,
    expectedSequence,
    clientActionId,
    seatId: 'u',
    actor: 'user',
    action: { kind: 'advance' },
    events: { receipt: clientActionId },
    state: { closed: true },
    status: 'finished',
    result: { cash: 80000 },
    worldTransfers,
    now: 2,
  };
}

function transfers(path: string, matchId: string) {
  const reader = new DatabaseSync(path, { readOnly: true });
  try {
    return reader
      .prepare(
        `SELECT transfer_id AS id, day, from_account AS "from", to_account AS "to",
           amount, kind, reference, action_sequence AS sequence
         FROM world_transfers WHERE match_id = ? ORDER BY day, transfer_id`,
      )
      .all(matchId)
      .map((row) => ({ ...row }));
  } finally {
    reader.close();
  }
}

const market = {
  game: 'limea-world',
  ruleVersion: 2,
  options: {},
  state: { day: 30 },
  seats,
  now: 1,
};

test('迁移 0135 保留第 1 版对局与历史回执，不补写市场流水', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const migrations = loadMigrations(migrationsDirectory);
  const migrate = (through: string) =>
    migrateDatabase(
      db,
      migrations.filter((item) => item.id <= through),
      () => undefined,
      async () => undefined,
    );
  await migrate('0134_image_generation_protocols');
  db.exec(`
    INSERT INTO game_matches(match_id, game, rule_version, status, options, sequence, state, created_at, updated_at)
    VALUES ('old', 'limea-world', 1, 'paused', '{}', 1, '{"day":20,"cash":92500}', 10, 20);
    INSERT INTO game_actions(match_id, sequence, actor, action, events, client_action_id, created_at)
    VALUES ('old', 1, 'user', '{"kind":"advance"}', '[]', 'old-advance', 20);
  `);
  const snapshot = () => [
    db.prepare('SELECT * FROM game_matches').all(),
    db.prepare('SELECT * FROM game_actions').all(),
  ];
  const before = snapshot();
  await migrate('0135_world_transfers');
  assert.deepEqual(snapshot(), before);
  assert.deepEqual(db.prepare('SELECT * FROM world_transfers').all(), []);
});

test('迁移 0136 保留旧单、退款与索引，升级后可跨月记账与级联删档', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-world-upgrade-'));
  const databasePath = join(directory, 'data.sqlite');
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }));
  const old = new DatabaseSync(databasePath);
  const indexes = (db: DatabaseSync) =>
    db
      .prepare(
        "SELECT name, sql FROM sqlite_schema WHERE type='index' AND tbl_name='world_transfers' AND sql IS NOT NULL ORDER BY name",
      )
      .all();
  let originalIndexes;
  try {
    await migrateDatabase(
      old,
      loadMigrations(migrationsDirectory).filter((item) => item.id <= '0135_world_transfers'),
      () => undefined,
      async () => undefined,
    );
    old.exec(`
      INSERT INTO game_matches(match_id, game, rule_version, status, options, sequence, state, created_at, updated_at)
      VALUES ('old', 'limea-world', 4, 'finished', '{}', 1, '{"day":30,"closed":true}', 10, 20);
      INSERT INTO game_actions(match_id, sequence, actor, action, events, client_action_id, created_at)
      VALUES ('old', 1, 'user', '{"kind":"advance"}', '[]', 'old-advance', 20);
      INSERT INTO world_transfers VALUES
        ('old','sale:30:1',1,30,'buyer','company',4900,'sale',NULL),
        ('old','refund:30:1',1,32,'company','buyer',4900,'refund','sale:30:1');
    `);
    originalIndexes = indexes(old);
  } finally {
    old.close();
  }
  const original = transfers(databasePath, 'old');
  const db = await openDatabase({ databasePath, migrationsDirectory });
  try {
    assert.deepEqual(transfers(databasePath, 'old'), original);
    const reader = new DatabaseSync(databasePath, { readOnly: true });
    try {
      assert.deepEqual(indexes(reader), originalIndexes);
      assert.deepEqual(reader.prepare('PRAGMA foreign_key_check').all(), []);
    } finally {
      reader.close();
    }
    db.store.createGameMatch({ ...market, matchId: 'new', ruleVersion: 4 });
    const secondSale = { ...sale, day: 60, id: 'sale:60:1' };
    const secondRefund = { ...refund, day: 62, id: 'refund:60:1', reference: secondSale.id };
    assert.equal(
      db.store.commitGameAction({
        ...marketAction('new', [secondSale]),
        status: 'active',
        state: { day: 61 },
        result: null,
      }).ok,
      true,
    );
    assert.equal(
      db.store.commitGameAction(marketAction('new', [secondRefund], 1, 'advance-2')).ok,
      true,
    );
    db.store.deleteGameMatch('old');
    assert.deepEqual(transfers(databasePath, 'old'), []);
    assert.deepEqual(transfers(databasePath, 'new'), [
      { ...secondSale, reference: null, sequence: 1 },
      { ...secondRefund, sequence: 2 },
    ]);
  } finally {
    db.close();
  }
});

test('澄湾第 30 天销售和清算退款同批提交，重启重试返回原回执，删档只清本局流水', async (t) => {
  const f = await createFixture(t);
  for (const matchId of ['a', 'b']) {
    f.store.createGameMatch({ ...market, matchId });
    // 同批的写入顺序不应改变原单关联。
    assert.deepEqual(f.store.commitGameAction(marketAction(matchId, [refund, sale])), {
      ok: true,
      sequence: 1,
    });
  }
  await f.reopen();
  const retry = marketAction('a', [{ ...sale, id: 'retry' }]);
  assert.deepEqual(f.store.commitGameAction(retry), {
    ok: false,
    reason: 'duplicate',
    sequence: 1,
    events: { receipt: 'advance-1' },
  });
  assert.deepEqual(f.store.commitGameAction({ ...retry, clientActionId: 'stale' }), {
    ok: false,
    reason: 'conflict',
    sequence: 1,
  });
  const expected = [
    { ...sale, reference: null, sequence: 1 },
    { ...refund, sequence: 1 },
  ];
  assert.deepEqual(transfers(f.databasePath, 'a'), expected);
  assert.deepEqual(f.store.getGameMatch('a')?.state, { closed: true });
  f.store.deleteGameMatch('a');
  assert.deepEqual(transfers(f.databasePath, 'a'), []);
  assert.deepEqual(transfers(f.databasePath, 'b'), expected);
});

test('澄湾跨局引用、重复流水和二次退款均回滚整个动作，原动作编号可重试', async (t) => {
  const { store, databasePath } = await createFixture(t);
  for (const matchId of ['a', 'b']) store.createGameMatch({ ...market, matchId });
  store.commitGameAction(marketAction('b', [sale]));
  const before = store.getGameMatch('a');
  for (const batch of [
    [{ ...sale, id: 'different' }, refund],
    [sale, sale],
    [sale, refund, { ...refund, id: 'second-refund' }],
  ]) {
    assert.throws(() => store.commitGameAction(marketAction('a', batch)), /constraint failed/i);
    assert.deepEqual(store.getGameMatch('a'), before);
    assert.equal(store.findGameAction({ matchId: 'a', clientActionId: 'advance-1' }), null);
    assert.deepEqual(transfers(databasePath, 'a'), []);
  }
  assert.deepEqual(store.commitGameAction(marketAction('a', [sale, refund])), {
    ok: true,
    sequence: 1,
  });
  assert.throws(
    () => store.commitGameAction(marketAction('a', [{ ...refund, id: 'retry' }], 1, 'another')),
    /UNIQUE constraint failed/i,
  );
  assert.equal(store.getGameMatch('a')?.sequence, 1);
  assert.equal(transfers(databasePath, 'a').length, 2);
});

test('市场流水仅限第 2 至 4 版，拒绝越界日期、非法金额、无原单退款和超长批次', async (t) => {
  const { store } = await createFixture(t);
  for (const [matchId, game, ruleVersion] of [
    ['legacy', 'limea-world', 1],
    ['future', 'limea-world', 5],
    ['other', 'draw-guess', 2],
  ] as const) {
    store.createGameMatch({ ...market, matchId, game, ruleVersion });
    assert.throws(() => store.commitGameAction(marketAction(matchId, [sale])), /第 2 版/);
    assert.equal(store.getGameMatch(matchId)?.sequence, 0);
  }
  store.createGameMatch({ ...market, matchId: 'a', ruleVersion: 3 });
  for (const change of [
    { day: 0 },
    { day: 33.5 },
    { day: Number.MAX_SAFE_INTEGER + 1 },
    { id: 'a/b' },
    { to: sale.from },
    { amount: 0 },
    { amount: 1.5 },
    { amount: Number.MAX_SAFE_INTEGER + 1 },
    { kind: 'refund' },
    { reference: sale.id },
  ])
    assert.throws(() => store.commitGameAction(marketAction('a', [{ ...sale, ...change }])));
  const batch = Array.from({ length: 5001 }, (_, i) => ({ ...sale, id: 'sale:' + i }));
  assert.throws(() => store.commitGameAction(marketAction('a', batch)));
  assert.equal(store.getGameMatch('a')?.sequence, 0);
  assert.equal(store.commitGameAction(marketAction('a', batch.slice(1))).ok, true);
});

test('经营局按回合序号和总调用数原子占用，重复、过期均不再登记', async (t) => {
  const { store } = await createFixture(t);
  store.createGameMatch({ ...market, matchId: 'd', ruleVersion: 4 });
  const call = {
    callId: 'n1',
    matchId: 'd',
    round: 1,
    seatId: 'analyst-content',
    purpose: 'analysis-content',
    now: 2,
    expected: { sequence: 0, calls: 0 },
  };
  store.beginGameModelCall(call);
  assert.throws(() => store.beginGameModelCall({ ...call, callId: 'n2' }), /game-conflict/);
  assert.equal(store.commitGameAction(marketAction('d', [sale])).ok, true);
  assert.throws(
    () => store.beginGameModelCall({ ...call, callId: 'n3', expected: { sequence: 0, calls: 1 } }),
    /game-conflict/,
  );
  const record = store.getGameMatch('d')!;
  assert.equal(record.modelCalls, 1);
  assert.deepEqual(
    record.modelCallGroups?.map((row) => ({ ...row })),
    [{ round: 1, purpose: 'analysis-content', calls: 1 }],
  );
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

test('迁移 0128 重建 game_model_calls 保留旧记录并允许 1 到 32 字符的新用途', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-games-0128-'));
  const databasePath = join(directory, 'data.sqlite');
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }));

  const before0128 = loadMigrations(migrationsDirectory).filter(
    (item) => item.id <= '0127_game_matches',
  );
  const oldDb = new DatabaseSync(databasePath);
  try {
    oldDb.exec('PRAGMA foreign_keys = ON');
    await migrateDatabase(
      oldDb,
      before0128,
      () => undefined,
      async () => undefined,
    );
    oldDb.exec(`
      INSERT INTO game_matches(match_id, game, rule_version, status, options, sequence, state, result, created_at, updated_at)
      VALUES ('legacy-1', 'draw-guess', 1, 'paused', '{}', 0, '{}', NULL, 10, 10);
      INSERT INTO game_seats(match_id, seat_id, position, kind, character_id, character_revision, display_name)
      VALUES ('legacy-1', 'a', 0, 'character', 'c-a', 1, '小葵');
      INSERT INTO game_model_calls(call_id, match_id, round, seat_id, purpose, status, usage, error_code, created_at, updated_at)
      VALUES ('old-call', 'legacy-1', 0, 'a', 'draw', 'settled', '{"tokens":5}', NULL, 11, 12);
    `);
  } finally {
    oldDb.close();
  }

  const upgraded = await openDatabase({ databasePath, migrationsDirectory });
  try {
    assert.equal(upgraded.store.getGameMatch('legacy-1')?.modelCalls, 1);

    upgraded.store.beginGameModelCall({
      callId: 'uc-describe',
      matchId: 'legacy-1',
      round: 1,
      seatId: 'a',
      purpose: 'describe',
      now: 20,
    });
    upgraded.store.beginGameModelCall({
      callId: 'uc-statement',
      matchId: 'legacy-1',
      round: 1,
      seatId: 'a',
      purpose: 'statement',
      now: 21,
    });
    upgraded.store.beginGameModelCall({
      callId: 'uc-vote',
      matchId: 'legacy-1',
      round: 1,
      seatId: 'a',
      purpose: 'vote',
      now: 22,
    });
    assert.equal(upgraded.store.getGameMatch('legacy-1')?.modelCalls, 4);

    assert.throws(() =>
      upgraded.store.beginGameModelCall({
        callId: 'bad-empty',
        matchId: 'legacy-1',
        round: 1,
        seatId: 'a',
        purpose: '',
        now: 23,
      }),
    );
    assert.throws(() =>
      upgraded.store.beginGameModelCall({
        callId: 'bad-long',
        matchId: 'legacy-1',
        round: 1,
        seatId: 'a',
        purpose: 'a'.repeat(33),
        now: 24,
      }),
    );

    // 外键级联删除仍在生效。
    upgraded.store.deleteGameMatch('legacy-1');
    assert.equal(upgraded.store.getGameMatch('legacy-1'), null);
  } finally {
    upgraded.close();
  }
});

test('迁移 0129 支持保存、查询与删除你画我猜自定义主题题库', async (t) => {
  const fixture = await createFixture(t);
  const words = Array.from({ length: 12 }, (_, i) => ({
    answer: `太空词${i + 1}`,
    category: '科幻',
    difficulty: ((i % 3) + 1) as 1 | 2 | 3,
    aliases: [],
  }));
  fixture.store.createDrawGuessWordBank({
    bankId: 'bank-space',
    name: '太空探索',
    prompt: '科幻与太空探索',
    words,
    now: 500,
  });
  const loaded = fixture.store.getDrawGuessWordBank('bank-space');
  assert.equal(loaded?.name, '太空探索');
  assert.equal(loaded?.wordCount, 12);
  assert.equal(loaded?.words.length, 12);
  assert.equal(fixture.store.listDrawGuessWordBanks().length, 1);

  assert.throws(() =>
    fixture.store.createDrawGuessWordBank({
      bankId: 'bank-too-small',
      name: '太少',
      prompt: '太少',
      words: words.slice(0, 5),
      now: 501,
    }),
  );

  assert.equal(fixture.store.deleteDrawGuessWordBank('bank-space'), true);
  assert.equal(fixture.store.getDrawGuessWordBank('bank-space'), null);
  assert.equal(fixture.store.deleteDrawGuessWordBank('bank-space'), false);
});

test('迁移 0130 支持保存、查询与删除谁是卧底自定义主题词对库', async (t) => {
  const fixture = await createFixture(t);
  const pairs = Array.from({ length: 8 }, (_, i) => ({
    id: `cp${i + 1}`,
    words: [`办公词甲${i + 1}`, `办公词乙${i + 1}`] as const,
    category: '职场',
    difficulty: ((i % 3) + 1) as 1 | 2 | 3,
  }));
  fixture.store.createUndercoverWordBank({
    bankId: 'uc-bank-office',
    name: '职场日常',
    prompt: '职场办公日常',
    pairs,
    now: 600,
  });
  const loaded = fixture.store.getUndercoverWordBank('uc-bank-office');
  assert.equal(loaded?.name, '职场日常');
  assert.equal(loaded?.pairCount, 8);
  assert.equal(loaded?.pairs.length, 8);
  assert.equal(fixture.store.listUndercoverWordBanks().length, 1);

  assert.throws(() =>
    fixture.store.createUndercoverWordBank({
      bankId: 'uc-bank-too-small',
      name: '太少',
      prompt: '太少',
      pairs: pairs.slice(0, 4),
      now: 601,
    }),
  );

  assert.equal(fixture.store.deleteUndercoverWordBank('uc-bank-office'), true);
  assert.equal(fixture.store.getUndercoverWordBank('uc-bank-office'), null);
  assert.equal(fixture.store.deleteUndercoverWordBank('uc-bank-office'), false);
});

test('剧本杀发言与动作同事务提交：序号冲突和重复提交都不写发言，可按环节分页读取', async (t) => {
  const fixture = await createFixture(t);
  const { store } = fixture;
  store.createGameMatch({
    matchId: 'ms',
    game: 'mystery-script',
    ruleVersion: 1,
    options: { script: { id: 'demo', digest: 'a'.repeat(64) } },
    state: {},
    seats,
    now: 1,
  });
  const line = (lineNo: number, stepId = 's1', scope = 'public') => ({
    lineNo,
    stepId,
    scope,
    seatId: 'a',
    kind: 'say' as const,
    addressee: null,
    content: `第 ${lineNo} 句`,
    status: 'shown' as const,
  });
  const commit = (expectedSequence: number, clientActionId: string | null, lines: number[]) =>
    store.commitGameAction({
      matchId: 'ms',
      expectedSequence,
      seatId: 'a',
      actor: 'character',
      action: { op: 'say' },
      events: {},
      clientActionId,
      state: { lines },
      status: 'active',
      mysteryLines: lines.map((no) =>
        line(no, no > 2 ? 's2' : 's1', no === 4 ? 'group:1' : 'public'),
      ),
      now: 2,
    });
  assert.deepEqual(commit(0, 'x', [1, 2]), { ok: true, sequence: 1 });
  assert.equal(commit(0, null, [3]).ok, false);
  assert.equal(commit(1, 'x', [3]).ok, false);
  assert.deepEqual(commit(1, null, [3, 4]), { ok: true, sequence: 2 });
  assert.throws(() => commit(2, null, [4]));
  assert.equal(store.getGameMatch('ms')!.sequence, 2, '发言主键冲突时整次提交回滚');

  const all = store.listMysteryLines({ matchId: 'ms', limit: 10 });
  assert.deepEqual(
    all.map((item) => [item.lineNo, item.actionSequence, item.scope]),
    [
      [1, 1, 'public'],
      [2, 1, 'public'],
      [3, 2, 'public'],
      [4, 2, 'group:1'],
    ],
  );
  assert.deepEqual(
    store.listMysteryLines({ matchId: 'ms', stepIds: ['s2'], limit: 10 }).map((i) => i.lineNo),
    [3, 4],
  );
  assert.deepEqual(
    store.listMysteryLines({ matchId: 'ms', afterLineNo: 1, limit: 2 }).map((i) => i.lineNo),
    [2, 3],
  );
  assert.throws(() =>
    store.commitGameAction({
      matchId: 'ms',
      expectedSequence: 2,
      seatId: null,
      actor: 'system',
      action: {},
      events: {},
      clientActionId: null,
      state: {},
      status: 'active',
      mysteryLines: [{ ...line(5), scope: 'group:x' }],
      now: 3,
    }),
  );
  store.deleteGameMatch('ms');
  assert.equal(store.listMysteryLines({ matchId: 'ms', limit: 10 }).length, 0);
});

test('剧本安装记录：重装恢复已移除版本，引用统计包含已结束对局', async (t) => {
  const fixture = await createFixture(t);
  const { store } = fixture;
  const digest = 'b'.repeat(64);
  const install = {
    scriptId: 'org.limea.scripts.demo',
    digest,
    version: '1.0.0',
    format: 1,
    title: '测试本',
  };
  store.putMysteryScriptInstall({ ...install, source: 'market', installedAt: 1 });
  assert.equal(
    store.setMysteryScriptInstallState({
      scriptId: install.scriptId,
      digest,
      removedAt: 5,
      broken: true,
    }),
    true,
  );
  assert.deepEqual(
    store.listMysteryScriptInstalls().map((item) => [item.removedAt, item.broken]),
    [[5, true]],
  );
  store.putMysteryScriptInstall({ ...install, source: 'import', installedAt: 9 });
  assert.deepEqual(
    store.listMysteryScriptInstalls().map((item) => [item.removedAt, item.broken, item.source]),
    [[null, false, 'import']],
  );
  store.createGameMatch({
    matchId: 'done',
    game: 'mystery-script',
    ruleVersion: 1,
    options: { script: { id: install.scriptId, digest } },
    state: {},
    seats,
    now: 1,
  });
  store.commitGameAction({
    matchId: 'done',
    expectedSequence: 0,
    seatId: null,
    actor: 'system',
    action: {},
    events: {},
    clientActionId: null,
    state: {},
    status: 'finished',
    now: 2,
  });
  assert.deepEqual(store.listReferencedMysteryScriptDigests(), [digest]);
  await fixture.reopen();
  assert.equal(fixture.store.listMysteryScriptInstalls().length, 1);
});
