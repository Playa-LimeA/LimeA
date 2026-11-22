import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createDatabaseClient } from './client.ts';
import { openDatabase } from './open-database.ts';
import type { StorageError } from './errors.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type {
  ContextArchiveInput,
  ContextArchiveJob,
} from '../../shared/contracts/context-archive.ts';

const migrationsDirectory = resolve('src/infrastructure/database/migrations');
const code = (expected: string) => (error: unknown) =>
  (error as StorageError).detail?.code === expected;

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'limea-compaction-progress-'));
  const options = { databasePath: join(directory, 'progress.sqlite'), migrationsDirectory };
  let db = await openDatabase(options);
  let sequence = 0;
  const begin = (sessionId = 'session') => {
    const n = ++sequence;
    if (!db.store.getSession(sessionId)) db.store.createSession({ sessionId, title: sessionId });
    return db.store.beginRun({
      sessionId,
      runId: `run_${n}`,
      requestKey: `request_${n}`,
      inputMessageId: `user_${n}`,
      outputMessageId: `assistant_${n}`,
      content: '要保留的原始资料',
    });
  };
  const finish = (run: RunRecord, status: 'completed' | 'failed' | 'cancelled' = 'completed') =>
    db.store.finishRun({ runId: run.runId, status, revision: 1, content: '已有回复' });
  const prepare = (sessionId = 'session') => {
    finish(begin(sessionId));
    const run = begin(sessionId);
    let job = db.store.prepareContextArchive({
      runId: run.runId,
      throughSequence: 2,
      expectedThroughSequence: 0,
      ruleVersion: 'progress-test',
    });
    while (job.status === 'freezing')
      job = db.store.freezeContextArchive({
        runId: run.runId,
        jobId: job.jobId,
        generation: job.generation,
      });
    return { run, job };
  };
  const savePage = (
    run: RunRecord,
    job: ContextArchiveJob,
    name: string,
    level: number,
    inputs: ContextArchiveInput[],
  ) => {
    const lease = { runId: run.runId, jobId: job.jobId, generation: job.generation };
    const attemptId = `${name}_attempt`;
    db.store.beginContextArchiveAttempt({
      ...lease,
      attemptId,
      pageId: name,
      title: name,
      level,
      inputs,
      modelId: 'test',
    });
    return db.store.saveContextArchivePage({ ...lease, attemptId, content: `${name}已整理的正文` });
  };
  const saveMaterial = (run: RunRecord, job: ContextArchiveJob) => {
    const chunks = db.store.listContextArchiveChunks({
      runId: run.runId,
      jobId: job.jobId,
      generation: job.generation,
    }).items;
    return savePage(
      run,
      job,
      `${job.jobId}_material`,
      0,
      chunks.map((chunk) => ({
        kind: 'chunk',
        id: chunk.chunkId,
        hash: chunk.hash,
        start: 0,
        end: chunk.text.length,
      })),
    );
  };
  return {
    options,
    get store() {
      return db.store;
    },
    begin,
    finish,
    prepare,
    savePage,
    saveMaterial,
    async reopen() {
      db.close();
      db = await openDatabase(options);
    },
    closeDatabase() {
      db.close();
    },
    async close() {
      db.close();
      assert.ok(
        resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-compaction-progress-'))),
      );
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

test('压缩进度只投影到对应助手消息，重新打开数据库保留中断事实', async () => {
  const f = await fixture();
  try {
    const run = f.begin('A');
    const other = f.begin('B');
    const progress = f.store.beginContextCompactionProgress({
      runId: run.runId,
      operationId: 'op',
    });
    assert.equal(progress.revision, 1);
    assert.deepEqual(f.store.getMessage(run.outputMessageId)?.contextCompaction, progress);
    assert.equal(f.store.getMessage(run.inputMessageId)?.contextCompaction, undefined);
    assert.equal(f.store.getMessage(other.outputMessageId)?.contextCompaction, undefined);
    assert.equal(f.store.getMessage(run.outputMessageId)?.revision, 0);
    await f.reopen();
    const restored = f.store.getMessage(run.outputMessageId)?.contextCompaction;
    assert.equal(restored?.status, 'interrupted');
    assert.equal(restored?.revision, progress.revision + 1);
    assert.equal(restored?.phase, 'preparing');
    await f.reopen();
    assert.deepEqual(f.store.getMessage(run.outputMessageId)?.contextCompaction, restored);
  } finally {
    await f.close();
  }
});

test('每次压缩有独立身份，旧任务回包与进度回退被拒绝', async () => {
  const f = await fixture();
  try {
    const run = f.begin();
    const first = f.store.beginContextCompactionProgress({
      runId: run.runId,
      operationId: 'first',
    });
    assert.deepEqual(
      f.store.beginContextCompactionProgress({ runId: run.runId, operationId: 'first' }),
      first,
    );
    const next = f.store.beginContextCompactionProgress({ runId: run.runId, operationId: 'next' });
    const input = {
      runId: run.runId,
      operationId: 'next',
      status: 'running' as const,
      phase: 'freezing' as const,
      completedBatches: 0,
      reusedBatches: 0,
    };
    assert.equal(next.revision, 2);
    assert.throws(
      () => f.store.updateContextCompactionProgress({ ...input, operationId: 'first' }),
      code('context-compaction-progress-conflict'),
    );
    const updated = f.store.updateContextCompactionProgress(input);
    assert.equal(updated.revision, 3);
    assert.deepEqual(f.store.updateContextCompactionProgress(input), updated);
    assert.throws(
      () => f.store.updateContextCompactionProgress({ ...input, phase: 'preparing' }),
      code('context-compaction-progress-conflict'),
    );
    f.store.updateContextCompactionProgress({ ...input, status: 'failed' });
    assert.throws(
      () => f.store.updateContextCompactionProgress(input),
      code('context-compaction-progress-conflict'),
    );
    f.finish(run, 'failed');
    assert.throws(
      () => f.store.beginContextCompactionProgress({ runId: run.runId, operationId: 'late' }),
      code('run-finished'),
    );
  } finally {
    await f.close();
  }
});

test('批次必须有已保存页面依据，跨会话任务与提前完成被拒绝', async () => {
  const f = await fixture();
  try {
    const a = f.prepare('A');
    const b = f.prepare('B');
    f.store.beginContextCompactionProgress({ runId: a.run.runId, operationId: 'op' });
    const input = {
      runId: a.run.runId,
      operationId: 'op',
      status: 'running' as const,
      phase: 'material' as const,
      completedBatches: 0,
      reusedBatches: 0,
      jobId: a.job.jobId,
    };
    assert.throws(
      () => f.store.updateContextCompactionProgress({ ...input, jobId: b.job.jobId }),
      code('context-compaction-progress-scope'),
    );
    assert.throws(
      () => f.store.updateContextCompactionProgress({ ...input, completedBatches: 1 }),
      code('context-compaction-progress-conflict'),
    );
    assert.throws(
      () => f.store.updateContextCompactionProgress({ ...input, status: 'completed' }),
      code('context-compaction-progress-unpublished'),
    );
    f.saveMaterial(a.run, a.job);
    const saved = f.store.updateContextCompactionProgress({
      ...input,
      completedBatches: 1,
      reusedBatches: 1,
    });
    assert.equal(saved.completedBatches, 1);
    assert.throws(
      () => f.store.updateContextCompactionProgress(input),
      code('context-compaction-progress-conflict'),
    );
    assert.throws(
      () =>
        f.store.updateContextCompactionProgress({
          ...input,
          completedBatches: 1,
          reusedBatches: 2,
        }),
      code('context-compaction-progress-conflict'),
    );
  } finally {
    await f.close();
  }
});

test('归档发布与完成进度原子提交，后续取消和重启不能把成功改为中断', async () => {
  const f = await fixture();
  try {
    const { run, job } = f.prepare();
    const leaf = f.saveMaterial(run, job);
    const root = f.savePage(run, job, `${job.jobId}_root`, 1, [
      { kind: 'page', id: leaf.pageId, hash: leaf.hash, start: 0, end: leaf.content.length },
    ]);
    f.store.beginContextCompactionProgress({ runId: run.runId, operationId: 'op' });
    const input = {
      runId: run.runId,
      operationId: 'op',
      status: 'running' as const,
      phase: 'publishing' as const,
      completedBatches: 1,
      reusedBatches: 1,
      jobId: job.jobId,
    };
    const pending = f.store.updateContextCompactionProgress(input);
    const lease = {
      runId: run.runId,
      jobId: job.jobId,
      generation: job.generation,
      rootPageId: root.pageId,
    };
    f.store.publishContextArchive(lease);
    const completed = f.store.getMessage(run.outputMessageId)?.contextCompaction;
    assert.equal(completed?.status, 'completed');
    assert.equal(completed?.completedBatches, 2);
    assert.equal(completed?.revision, pending.revision + 1);
    assert.deepEqual(
      f.store.updateContextCompactionProgress({
        ...input,
        status: 'completed',
        completedBatches: 2,
      }),
      completed,
    );
    f.store.publishContextArchive(lease);
    assert.deepEqual(f.store.getMessage(run.outputMessageId)?.contextCompaction, completed);
    f.finish(run, 'cancelled');
    await f.reopen();
    assert.deepEqual(f.store.getMessage(run.outputMessageId)?.contextCompaction, completed);
  } finally {
    await f.close();
  }
});

test('常规摘要与完成进度原子提交，旧操作不能覆盖当前进度', async () => {
  const f = await fixture();
  try {
    const previous = f.begin();
    f.finish(previous);
    const boundary = f.store.getMessage(previous.outputMessageId)!;
    const run = f.begin();
    const running = f.store.beginContextCompactionProgress({
      runId: run.runId,
      operationId: 'summary-operation',
    });
    const attempt = {
      runId: run.runId,
      sessionId: run.sessionId,
      attemptId: 'summary-attempt',
    };
    f.store.beginContextCompactionAttempt({ ...attempt, modelId: 'test' });
    const summary = {
      ...attempt,
      throughSequence: boundary.sequence,
      expectedThroughSequence: 0,
      summary: '已保存的对话摘要',
    };
    assert.throws(
      () => f.store.saveContextCompaction({ ...summary, progressOperationId: 'old-operation' }),
      code('context-compaction-progress-conflict'),
    );
    assert.equal(f.store.getContextCompaction(run.sessionId), null);
    assert.deepEqual(f.store.getMessage(run.outputMessageId)?.contextCompaction, running);

    const completed = f.store.saveContextCompaction({
      ...summary,
      progressOperationId: running.operationId,
    });
    assert.ok(completed);
    assert.equal(completed.status, 'completed');
    assert.equal(completed.revision, running.revision + 1);
    f.finish(run, 'cancelled');
    await f.reopen();
    assert.equal(f.store.getContextCompaction(run.sessionId)?.summary, summary.summary);
    assert.deepEqual(f.store.getMessage(run.outputMessageId)?.contextCompaction, completed);
  } finally {
    await f.close();
  }
});

for (const [runStatus, expected] of [
  ['cancelled', 'cancelled'],
  ['failed', 'failed'],
  ['completed', 'interrupted'],
] as const) {
  test(`运行${runStatus}时收口尚未结束的压缩为${expected}`, async () => {
    const f = await fixture();
    try {
      const run = f.begin();
      f.store.beginContextCompactionProgress({ runId: run.runId, operationId: 'op' });
      f.finish(run, runStatus);
      const progress = f.store.getMessage(run.outputMessageId)?.contextCompaction;
      assert.equal(progress?.status, expected);
      assert.equal(progress?.revision, 2);
    } finally {
      await f.close();
    }
  });
}

test('正式数据库线程协议支持保存、读取和关闭恢复压缩进度', async () => {
  const f = await fixture();
  let client: ReturnType<typeof createDatabaseClient> | undefined;
  try {
    f.closeDatabase();
    client = createDatabaseClient({
      ...f.options,
      workerPath: resolve('src/infrastructure/database/worker.ts'),
    });
    await client.ready;
    const store = client.store;
    await store.createSession({ sessionId: 'worker_session', title: 'worker' });
    const run = await store.beginRun({
      sessionId: 'worker_session',
      runId: 'worker_run',
      requestKey: 'worker_request',
      inputMessageId: 'worker_user',
      outputMessageId: 'worker_assistant',
      content: '继续',
    });
    await store.beginContextCompactionProgress({
      runId: run.runId,
      operationId: 'worker_operation',
    });
    const progress = await store.updateContextCompactionProgress({
      runId: run.runId,
      operationId: 'worker_operation',
      status: 'running',
      phase: 'freezing',
      completedBatches: 0,
      reusedBatches: 0,
    });
    assert.deepEqual((await store.getMessage(run.outputMessageId))?.contextCompaction, progress);
    await client.close();
    client = undefined;
    await f.reopen();
    assert.equal(f.store.getMessage(run.outputMessageId)?.contextCompaction?.status, 'interrupted');
  } finally {
    await client?.close();
    await f.close();
  }
});

for (const ending of ['cancelled', 'failed', 'interrupted', 'reported-failure'] as const) {
  test(`页面已保存但未上报时，${ending}收口补齐批次且不被后续恢复改写`, async () => {
    const f = await fixture();
    try {
      const { run, job } = f.prepare();
      f.store.beginContextCompactionProgress({ runId: run.runId, operationId: 'original' });
      const input = {
        runId: run.runId,
        operationId: 'original',
        status: 'running' as const,
        phase: 'material' as const,
        completedBatches: 0,
        reusedBatches: 0,
        jobId: job.jobId,
      };
      f.store.updateContextCompactionProgress(input);
      const material = f.saveMaterial(run, job);
      assert.equal(f.store.getMessage(run.outputMessageId)?.contextCompaction?.completedBatches, 0);
      if (ending === 'interrupted') {
        f.store.interruptRuns('process-interrupted');
        await f.reopen();
      } else if (ending === 'reported-failure') {
        const failure = f.store.updateContextCompactionProgress({ ...input, status: 'failed' });
        assert.equal(failure.completedBatches, 1);
        f.finish(run, 'failed');
      } else f.finish(run, ending);
      const snapshot = f.store.getMessage(run.outputMessageId)?.contextCompaction;
      assert.equal(snapshot?.status, ending === 'reported-failure' ? 'failed' : ending);
      assert.equal(snapshot?.completedBatches, 1);
      assert.equal(snapshot?.reusedBatches, 0);
      assert.equal(snapshot?.phase, 'material');

      const resumed = f.begin();
      const resumedJob = f.store.prepareContextArchive({
        runId: resumed.runId,
        throughSequence: 2,
        expectedThroughSequence: 0,
        ruleVersion: 'progress-test',
      });
      assert.equal(resumedJob.jobId, job.jobId);
      f.store.beginContextCompactionProgress({ runId: resumed.runId, operationId: 'resumed' });
      f.store.updateContextCompactionProgress({
        ...input,
        runId: resumed.runId,
        operationId: 'resumed',
        completedBatches: 1,
        reusedBatches: 1,
      });
      f.savePage(resumed, resumedJob, 'resumed_index', 1, [
        {
          kind: 'page',
          id: material.pageId,
          hash: material.hash,
          start: 0,
          end: material.content.length,
        },
      ]);
      f.finish(resumed, 'cancelled');
      assert.equal(
        f.store.getMessage(resumed.outputMessageId)?.contextCompaction?.completedBatches,
        2,
      );
      assert.deepEqual(f.store.getMessage(run.outputMessageId)?.contextCompaction, snapshot);
      await f.reopen();
      assert.deepEqual(f.store.getMessage(run.outputMessageId)?.contextCompaction, snapshot);
    } finally {
      await f.close();
    }
  });
}
