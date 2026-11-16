import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createModelAttemptRepositories } from './model-attempts.ts';

const migrationsDirectory = join(import.meta.dirname, 'migrations');

/** 只建查询依赖的表：0007 冻结结构 + 0021 用量列，外加最小运行归属表。 */
async function createSchema(databasePath: string): Promise<DatabaseSync> {
  const db = new DatabaseSync(databasePath, { enableForeignKeyConstraints: false });
  db.exec(await readFile(join(migrationsDirectory, '0007_model_attempts.sql'), 'utf8'));
  db.exec(await readFile(join(migrationsDirectory, '0021_usage_stats.sql'), 'utf8'));
  db.exec('CREATE TABLE IF NOT EXISTS runs (run_id TEXT PRIMARY KEY, session_id TEXT NOT NULL)');
  return db;
}

let sequence = 0;
function insertAttempt(
  db: DatabaseSync,
  row: {
    sessionId: string;
    modelId: string;
    status?: string;
    input: number;
    read?: number | null;
    write?: number | null;
  },
): void {
  const id = `a${++sequence}`;
  const runId = `run-${id}`;
  db.prepare('INSERT INTO runs(run_id,session_id) VALUES(?,?)').run(runId, row.sessionId);
  db.prepare(
    `INSERT INTO model_attempts(attempt_id,run_id,step_id,step_ordinal,attempt,status,finished_at,payload,started_at,model_id,input_tokens,cache_read_tokens,cache_write_tokens)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    runId,
    `step-${id}`,
    0,
    1,
    row.status ?? 'succeeded',
    1_000,
    '{}',
    500,
    row.modelId,
    row.input,
    row.read ?? null,
    row.write ?? null,
  );
}

test('会话缓存用量只统计本会话成功请求，并排除从未报告正数缓存用量的模型', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-session-cache-'));
  const db = await createSchema(join(directory, 'limea.sqlite'));
  try {
    const repositories = createModelAttemptRepositories(db, (action) => action());
    // 不上报缓存（SDK 补 0）的渠道：整段对话没有正数缓存用量，不显示。
    insertAttempt(db, { sessionId: 'plain', modelId: 'deepseek', input: 800, read: 0, write: 0 });
    insertAttempt(db, { sessionId: 'plain', modelId: 'deepseek', input: 900 });
    assert.equal(repositories.getSessionCacheUsage({ sessionId: 'plain' }), null);

    // 首次只写入、尚未读取：显示 0%。
    insertAttempt(db, { sessionId: 'first', modelId: 'claude', input: 1_000, read: 0, write: 900 });
    assert.deepEqual(repositories.getSessionCacheUsage({ sessionId: 'first' }), {
      inputTokens: 1_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 900,
    });

    // 混合渠道：先用不报告缓存的模型，再用官方 Anthropic；前者不进分母。
    insertAttempt(db, { sessionId: 'mixed', modelId: 'deepseek', input: 5_000, read: 0, write: 0 });
    insertAttempt(db, { sessionId: 'mixed', modelId: 'claude', input: 1_000, read: 0, write: 900 });
    insertAttempt(db, {
      sessionId: 'mixed',
      modelId: 'claude',
      input: 1_100,
      read: 900,
      write: 150,
    });
    // 开过缓存的模型里读写都为 0 的请求（低于最小缓存长度）仍算未命中。
    insertAttempt(db, { sessionId: 'mixed', modelId: 'claude', input: 100, read: 0, write: 0 });
    // 失败请求和其他会话都不计入。
    insertAttempt(db, {
      sessionId: 'mixed',
      modelId: 'claude',
      status: 'failed',
      input: 9_999,
      read: 9_000,
    });
    insertAttempt(db, { sessionId: 'other', modelId: 'claude', input: 7_000, read: 7_000 });
    assert.deepEqual(repositories.getSessionCacheUsage({ sessionId: 'mixed' }), {
      inputTokens: 2_200,
      cacheReadTokens: 900,
      cacheWriteTokens: 1_050,
    });
    assert.equal(repositories.getSessionCacheUsage({ sessionId: 'missing' }), null);
  } finally {
    db.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
