import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createUsageStatsRepositories } from './usage-stats.ts';
import { createUsageStatsService } from '../../application/usage-stats/usage-stats-service.ts';
import type { UsageBucket } from '../../application/ports/usage-store.ts';
import { pluginToolName, pluginToolNamespace } from '../../harness/ports/plugin-tool-name.ts';

const migrationsDirectory = join(import.meta.dirname, 'migrations');
const DAY_MS = 86_400_000;

/** 只建聚合依赖的表：与 0007 冻结结构一致，再追加 0021 的用量列。 */
async function createSchema(databasePath: string): Promise<DatabaseSync> {
  const base = await readFile(join(migrationsDirectory, '0007_model_attempts.sql'), 'utf8');
  const upgrade = await readFile(join(migrationsDirectory, '0021_usage_stats.sql'), 'utf8');
  const db = new DatabaseSync(databasePath, { enableForeignKeyConstraints: false });
  db.exec(base);
  db.exec(upgrade);
  return db;
}

interface AttemptRow {
  attemptId: string;
  modelId: string | null;
  status: string;
  finishedAt: number;
  inputTokens?: number | null;
  outputTokens?: number | null;
  reasoningTokens?: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
  totalTokens?: number | null;
}

function insertAttempt(db: DatabaseSync, row: AttemptRow): void {
  const payload = JSON.stringify({
    attemptId: row.attemptId,
    runId: `run-${row.attemptId}`,
    sessionId: 'session',
    stepId: `step-${row.attemptId}`,
    stepOrdinal: 0,
    attempt: 1,
    providerId: 'test',
    providerName: 'Test',
    modelId: row.modelId,
    modelName: row.modelId,
    protocol: 'chat-completions',
    status: row.status,
    startedAt: row.finishedAt - 1_000,
    finishedAt: row.finishedAt,
    outputCommitted: row.status === 'succeeded',
    failure: null,
    response: {},
    usage: null,
  });
  db.prepare(
    `INSERT INTO model_attempts(attempt_id,run_id,step_id,step_ordinal,attempt,status,finished_at,payload,response_body,body_cleared_at,started_at,model_id,input_tokens,output_tokens,reasoning_tokens,cache_read_tokens,cache_write_tokens,total_tokens)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    row.attemptId,
    `run-${row.attemptId}`,
    `step-${row.attemptId}`,
    0,
    1,
    row.status,
    row.finishedAt,
    payload,
    null,
    null,
    row.finishedAt - 1_000,
    row.modelId,
    row.inputTokens ?? null,
    row.outputTokens ?? null,
    row.reasoningTokens ?? null,
    row.cacheReadTokens ?? null,
    row.cacheWriteTokens ?? null,
    row.totalTokens ?? null,
  );
}

test('用量聚合按天与模型分桶，token 只计入成功请求', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-usage-stats-'));
  try {
    const db = await createSchema(join(directory, 'limea.sqlite'));
    const now = Date.now();
    const todayIndex = Math.floor(now / DAY_MS);
    // 今天：两个模型各一条成功请求；同天再加一条失败请求。
    insertAttempt(db, {
      attemptId: 'a1',
      modelId: 'model-a',
      status: 'succeeded',
      finishedAt: now,
      inputTokens: 100,
      outputTokens: 40,
      reasoningTokens: 10,
      cacheReadTokens: 60,
      cacheWriteTokens: 20,
      totalTokens: 140,
    });
    insertAttempt(db, {
      attemptId: 'a2',
      modelId: 'model-b',
      status: 'succeeded',
      finishedAt: now,
      inputTokens: 30,
      outputTokens: 12,
      totalTokens: 42,
    });
    insertAttempt(db, {
      attemptId: 'a3',
      modelId: 'model-a',
      status: 'failed',
      finishedAt: now,
      inputTokens: 999,
      totalTokens: 999,
    });
    // 昨天与三天前：一条取消请求（不计失败），一条成功请求。
    insertAttempt(db, {
      attemptId: 'a4',
      modelId: 'model-a',
      status: 'cancelled',
      finishedAt: now - DAY_MS,
      totalTokens: 500,
    });
    insertAttempt(db, {
      attemptId: 'a5',
      modelId: 'model-a',
      status: 'succeeded',
      finishedAt: now - 3 * DAY_MS,
      inputTokens: 50,
      outputTokens: 25,
      totalTokens: 75,
    });
    const repositories = createUsageStatsRepositories(db);
    const buckets = await repositories.queryUsageBuckets(0);
    const byDayModel = new Map(
      buckets.map((bucket) => [`${bucket.dayIndex}/${bucket.modelId}`, bucket]),
    );
    const todayA = byDayModel.get(`${todayIndex}/model-a`);
    assert.ok(todayA);
    // 失败请求不计 token，但计入失败数与请求数。
    assert.equal(todayA.totalTokens, 140);
    assert.equal(todayA.succeededRequests, 1);
    assert.equal(todayA.failedRequests, 1);
    assert.equal(todayA.totalRequests, 2);
    assert.equal(todayA.cacheReadTokens, 60);
    const todayB = byDayModel.get(`${todayIndex}/model-b`);
    assert.ok(todayB);
    assert.equal(todayB.totalTokens, 42);
    const yesterdayA = byDayModel.get(`${todayIndex - 1}/model-a`);
    assert.ok(yesterdayA);
    // 取消请求不计失败，也不计 token。
    assert.equal(yesterdayA.totalTokens, 0);
    assert.equal(yesterdayA.failedRequests, 0);
    assert.equal(yesterdayA.totalRequests, 1);
    const earlierA = byDayModel.get(`${todayIndex - 3}/model-a`);
    assert.ok(earlierA);
    assert.equal(earlierA.totalTokens, 75);
    db.close();
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

function bucket(dayIndex: number, modelId: string | null, totalTokens: number): UsageBucket {
  return {
    dayIndex,
    modelId,
    succeededRequests: 1,
    failedRequests: 0,
    totalRequests: 1,
    inputTokens: totalTokens,
    outputTokens: 0,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens,
  };
}

function statsWithBuckets(buckets: UsageBucket[]) {
  return createUsageStatsService({
    installedPlugins: () => assert.fail('普通用量查询无需插件目录'),
    store: {
      queryUsageBuckets: async () => buckets,
      queryProfileUsage: async () => assert.fail('普通用量查询不读取角色排行'),
    },
  });
}

test('偏爱模型按全量词元合并跨渠道与旧裸标识，保留模型命名空间和版本', async () => {
  const today = Math.floor(Date.now() / DAY_MS);
  const buckets = [
    bucket(today - 800, 'channel-a/gpt-6.2', 40),
    bucket(today, 'channel-b/gpt-6.2', 35),
    bucket(today, 'gpt-6.2', 25),
    { ...bucket(today, 'channel-a/gpt-6.2-mini', 90), succeededRequests: 20, totalRequests: 20 },
    bucket(today, 'channel-b/vendor/gpt-6.2', 60),
    bucket(today, null, 150),
  ];
  const service = statsWithBuckets(buckets);
  const { summary } = await service.appUsage({ range: 'all', timeZone: 'UTC' });
  assert.deepEqual(summary.favoriteModel, {
    modelId: 'gpt-6.2',
    totalTokens: 100,
    share: 100 / 400,
  });

  buckets.push(bucket(today, 'channel-a/vendor/gpt-6.2', 50));
  const { summary: updated } = await service.appUsage({ range: 'all', timeZone: 'UTC' });
  assert.deepEqual(updated.favoriteModel, {
    modelId: 'vendor/gpt-6.2',
    totalTokens: 110,
    share: 110 / 450,
  });
});

test('没有具名用量时不选偏爱模型，同分时按模型标识排序', async () => {
  const today = Math.floor(Date.now() / DAY_MS);
  const buckets = [
    bucket(today, null, 500),
    bucket(today, 'channel/', 10),
    bucket(today, 'empty', 0),
  ];
  const service = statsWithBuckets(buckets);
  assert.equal((await service.appUsage({ range: 'all' })).summary.favoriteModel, null);
  buckets.push(bucket(today, 'channel/z', 20), bucket(today, 'channel/a', 20));
  assert.equal((await service.appUsage({ range: 'all' })).summary.favoriteModel?.modelId, 'a');
});

test('用量快照组装总览、热力图、趋势与占比', async () => {
  const now = Date.now();
  const todayIndex = Math.floor(now / DAY_MS);
  const buckets: UsageBucket[] = [
    bucket(todayIndex, 'model-a', 300),
    bucket(todayIndex, 'model-b', 100),
    bucket(todayIndex - 1, 'model-a', 200),
    // 更早的历史：计入总览，但超出 7d 趋势窗口。
    bucket(todayIndex - 40, 'model-c', 900),
  ];
  const service = statsWithBuckets(buckets);
  const snapshot = await service.appUsage({ range: '7d', timeZone: 'UTC' });
  // 总览按全量历史统计。
  assert.equal(snapshot.summary.totalTokens, 300 + 100 + 200 + 900);
  assert.equal(snapshot.summary.totalRequests, 4);
  assert.equal(snapshot.summary.modelErrorRate, 0);
  assert.equal(snapshot.summary.activeDays, 3);
  assert.equal(snapshot.summary.currentStreakDays, 2);
  assert.equal(snapshot.summary.longestStreakDays, 2);
  assert.equal(snapshot.summary.peakDayTokens, 900);
  assert.equal(snapshot.summary.favoriteModel?.modelId, 'model-c');
  // 趋势只含 7d 窗口内的日期，窗口外日期不逐日展开。
  assert.equal(snapshot.dailyModelUsage.length, 7);
  assert.equal(snapshot.range, '7d');
  const today = snapshot.dailyModelUsage.at(-1);
  assert.ok(today);
  assert.equal(today.models.find((model) => model.modelId === 'model-a')?.totalTokens, 300);
  // 占比在 7d 窗口内计算。
  const models = snapshot.models;
  assert.equal(models[0]?.modelId, 'model-a');
  assert.ok(Math.abs((models[0]?.share ?? 0) - 500 / 600) < 1e-9);
  // 热力图固定 26 周，首列对齐周一。
  assert.equal(snapshot.heatmap.weeks.length, 26);
  assert.ok(snapshot.heatmap.startDate);
  const lastWeek = snapshot.heatmap.weeks.at(-1);
  assert.ok(lastWeek);
  const todayCell = lastWeek.days.find((day) => day?.totalTokens === 400);
  assert.ok(todayCell);
});

test('摘要失败或取消请求的已报告用量按模型和日期合并', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-usage-compact-'));
  try {
    const db = await createSchema(join(directory, 'limea.sqlite'));
    db.exec(await readFile(join(migrationsDirectory, '0034_context_compaction.sql'), 'utf8'));
    const now = Date.now();
    insertAttempt(db, {
      attemptId: 'normal',
      modelId: 'model-a',
      status: 'succeeded',
      finishedAt: now,
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
    });
    db.prepare(
      `INSERT INTO context_compaction_attempts(attempt_id,session_id,run_id,model_id,status,started_at,finished_at,input_tokens,output_tokens,total_tokens)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
    ).run('summary', 'session', 'run-summary', 'model-a', 'succeeded', now, now, 80, 10, 90);
    db.prepare(
      `INSERT INTO context_compaction_attempts(attempt_id,session_id,run_id,model_id,status,started_at,finished_at,input_tokens)
       VALUES(?,?,?,?,?,?,?,?)`,
    ).run('failed', 'session', 'run-failed', 'model-a', 'failed', now, now, 900);
    db.prepare(
      `INSERT INTO context_compaction_attempts(attempt_id,session_id,run_id,model_id,status,started_at,finished_at,input_tokens,output_tokens,total_tokens)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
    ).run('cancelled', 'session', 'run-cancelled', 'model-a', 'cancelled', now, now, 30, 5, 35);
    const [bucket] = createUsageStatsRepositories(db).queryUsageBuckets(0);
    assert.equal(bucket?.totalRequests, 4);
    assert.equal(bucket?.succeededRequests, 2);
    assert.equal(bucket?.failedRequests, 1);
    assert.equal(bucket?.inputTokens, 1110);
    assert.equal(bucket?.outputTokens, 35);
    assert.equal(bucket?.totalTokens, 245);
    db.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('空库快照提供零值与全空热力图', async () => {
  const service = statsWithBuckets([]);
  const snapshot = await service.appUsage({ range: 'all' });
  assert.equal(snapshot.summary.totalTokens, 0);
  assert.equal(snapshot.summary.totalRequests, 0);
  assert.equal(snapshot.summary.favoriteModel, null);
  assert.equal(snapshot.dailyModelUsage.length, 730);
  assert.equal(snapshot.heatmap.weeks.length, 26);
});

test('资料页按运行快照统计前四角色，保留已删除角色并读取最新资料', async (t) => {
  const db = await createSchema(':memory:');
  t.after(() => db.close());
  const repo = createUsageStatsRepositories(db);
  assert.deepEqual(repo.queryProfileUsage(0), { buckets: [], favoriteCharacters: [] });
  db.exec('CREATE TABLE sessions(session_id TEXT PRIMARY KEY)');
  for (const file of [
    '0026_character_library.sql',
    '0027_conversation_characters.sql',
    '0034_context_compaction.sql',
  ]) {
    db.exec(await readFile(join(migrationsDirectory, file), 'utf8'));
  }
  const work = { id: 'work', name: '作品' };
  const avatar = { kind: 'builtin', id: 'limia' };
  db.prepare('INSERT INTO character_library VALUES(?,?)').run('role-a', 2);
  const revision = db.prepare("INSERT INTO character_revisions VALUES(?,?,?,'{}',X'00')");
  revision.run('role-a', 1, JSON.stringify({ name: '旧名字' }));
  revision.run('role-a', 2, JSON.stringify({ name: '新名字', work, avatar }));
  const entries = [
    ['role-a', 1, 50],
    ['role-a', 2, 20],
    ['deleted', 1, 80],
    ['role-b', 1, 40],
    ['role-c', 1, 30],
    ['role-d', 1, 30],
    ['builtin:blank', 1, 800],
    [null, 1, 900],
  ] as const;
  const now = Date.now();
  for (const [index, [characterId, revision, totalTokens]] of entries.entries()) {
    const attemptId = String(index);
    if (characterId)
      db.prepare('INSERT INTO run_characters VALUES(?,?)').run(
        `run-${attemptId}`,
        JSON.stringify({ characterId, revision }),
      );
    insertAttempt(db, {
      attemptId,
      modelId: `model-${index}`,
      status: 'succeeded',
      finishedAt: now,
      totalTokens,
    });
  }
  const summary = db.prepare(`INSERT INTO context_compaction_attempts
    (attempt_id,session_id,run_id,model_id,status,started_at,finished_at,total_tokens)
    VALUES(?,'session','run-0','summary-model',?,?,?,?)`);
  summary.run('charged', 'cancelled', now - 1, now, 20);
  summary.run('unused', 'interrupted', now - 1, now, 1000);

  const profile = repo.queryProfileUsage(0);
  assert.deepEqual(profile.buckets, repo.queryUsageBuckets(0));
  assert.deepEqual(
    profile.favoriteCharacters.map(({ characterId, totalTokens }) => [characterId, totalTokens]),
    [
      ['role-a', 90],
      ['deleted', 80],
      ['role-b', 40],
      ['role-c', 30],
    ],
  );
  assert.deepEqual(profile.favoriteCharacters[0], {
    characterId: 'role-a',
    name: '新名字',
    work,
    avatar,
    totalTokens: 90,
  });
  assert.deepEqual(profile.favoriteCharacters[1], {
    characterId: 'deleted',
    name: null,
    work: null,
    avatar: null,
    totalTokens: 80,
  });
});

test('插件榜按开始执行的次数合并各工具，首用、停用与卸载都保留', async (t) => {
  const db = await createSchema(':memory:');
  t.after(() => db.close());
  const repo = createUsageStatsRepositories(db);
  const service = createUsageStatsService({
    store: {
      queryUsageBuckets: async (offset) => repo.queryUsageBuckets(offset),
      queryProfileUsage: async (offset, include) => repo.queryProfileUsage(offset, include),
    },
    installedPlugins: () => [
      { id: 'one', name: '插件一', iconUrl: 'limea-plugin://fixture/icon.png' },
    ],
  });
  const profile = () => service.appUsage({ range: 'all', includeProfileRankings: true });
  assert.deepEqual((await profile()).pluginUsage, []);
  db.exec(
    'CREATE TABLE tool_executions (execution_id TEXT PRIMARY KEY, name TEXT, started_at INTEGER, status TEXT, result_json TEXT)',
  );
  const add = db.prepare('INSERT INTO tool_executions VALUES(?,?,?,?,?)');
  const first = pluginToolName('one', 'search');
  add.run('denied', first, null, 'failed', null);
  add.run('cancelled-in-queue', first, null, 'cancelled', null);
  add.run('builtin', 'Read', 1, 'succeeded', '{}');
  assert.deepEqual((await profile()).pluginUsage, []);
  add.run('running', first, 5, 'running', null);
  const [only] = (await profile()).pluginUsage!;
  assert.equal(only?.calls, 1);
  assert.equal(only?.name, '插件一');
  assert.equal(only?.iconUrl, 'limea-plugin://fixture/icon.png');
  db.prepare(
    "UPDATE tool_executions SET status='succeeded', result_json=? WHERE execution_id='running'",
  ).run(JSON.stringify({ pluginId: 'one' }));
  add.run('failed', pluginToolName('one', 'write'), 6, 'failed', null);
  add.run('cancelled-late', first, 7, 'cancelled', null);
  for (const id of ['two', 'three', 'four', 'five', 'six']) {
    add.run(id, pluginToolName(id, 'read'), 8, 'succeeded', JSON.stringify({ pluginId: id }));
  }
  add.run('uninstalled', pluginToolName('removed', 'read'), 8, 'failed', null);
  const ranking = (await profile()).pluginUsage!;
  assert.equal(ranking.length, 7);
  assert.deepEqual(ranking[0], { ...only, calls: 3 });
  assert.deepEqual(
    ranking.slice(1).map((plugin) => plugin.namespace),
    ['two', 'three', 'four', 'five', 'six', 'removed'].map(pluginToolNamespace).sort(),
  );
  assert.equal(
    ranking.find((plugin) => plugin.namespace === pluginToolNamespace('two'))?.name,
    'two',
  );
  assert.equal(
    ranking.find((plugin) => plugin.namespace === pluginToolNamespace('removed'))?.name,
    null,
  );
  assert.equal(
    (await service.appUsage({ range: 'all', includeFavoriteCharacters: true })).pluginUsage,
    undefined,
  );
  assert.equal((await service.appUsage({ range: 'all' })).pluginUsage, undefined);
});
