import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDatabase } from './open-database.ts';
import {
  emptyModelResponse,
  type ModelAttempt,
  type SaveModelRetryState,
} from '../../shared/contracts/model-attempts.ts';
import type { ChatMessagePart } from '../../shared/contracts/chat.ts';

async function fixture(
  action: (f: {
    store: Awaited<ReturnType<typeof openDatabase>>['store'];
    attempt: ModelAttempt;
    part: ChatMessagePart;
    waiting: SaveModelRetryState;
    reopen: () => Promise<Awaited<ReturnType<typeof openDatabase>>>;
  }) => Promise<void>,
) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-recovery-db-'));
  const config = {
    databasePath: join(directory, 'test.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  };
  const db = await openDatabase(config);
  try {
    const store = db.store;
    store.createSession({ sessionId: 'session', title: 'recovery' });
    store.beginRun({
      sessionId: 'session',
      runId: 'run',
      requestKey: 'first',
      inputMessageId: 'in',
      outputMessageId: 'out',
      content: '任务',
    });
    const initial: ModelAttempt = {
      attemptId: 'attempt',
      runId: 'run',
      sessionId: 'session',
      stepId: 'step',
      stepOrdinal: 0,
      attempt: 1,
      maxAttempts: 3,
      providerId: 'test',
      providerName: 'test',
      modelId: 'model',
      modelName: 'model',
      protocol: 'anthropic',
      status: 'requesting',
      startedAt: 1,
      finishedAt: null,
      outputCommitted: false,
      reasoningRecoveryAllowed: true,
      failure: null,
      response: emptyModelResponse(),
      usage: null,
    };
    store.saveModelAttempt(initial);
    const attempt = store.saveModelAttempt({
      ...initial,
      status: 'failed',
      finishedAt: 2,
      outputCommitted: true,
      outputKind: 'reasoning',
      failure: {
        phase: 'stream',
        category: 'network',
        retryable: true,
        providerCode: null,
        message: 'connection closed',
      },
    });
    const waiting: SaveModelRetryState = {
      runId: 'run',
      stepId: 'step',
      attemptId: 'attempt',
      attempt: 1,
      maxAttempts: 3,
      state: 'waiting',
      category: 'network',
      statusCode: null,
      stopReason: null,
      nextAttemptAt: Date.now() + 10,
    };
    store.saveModelRetryState({ ...waiting, state: 'requesting', nextAttemptAt: null });
    const part: ChatMessagePart = {
      partId: 'reasoning',
      kind: 'reasoning',
      ordinal: 0,
      text: '失败思考',
      state: 'complete',
      startedAt: 1,
      endedAt: 2,
      attemptId: 'attempt',
    };
    store.saveOutput({ runId: 'run', revision: 1, parts: [part] });
    await action({ store, attempt, part, waiting, reopen: () => openDatabase(config) });
  } finally {
    db.close();
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-recovery-db-'))));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test('恢复保存不改写终态思考和失败尝试，不能伪造排除或追加旧尝试分块', async () =>
  fixture(async ({ store, attempt, part, waiting }) => {
    assert.throws(() =>
      store.saveOutput({ runId: 'run', revision: 2, parts: [{ ...part, recoveryExcluded: true }] }),
    );
    store.recoverModelAttempt({
      runId: 'run',
      attemptId: 'attempt',
      revision: 2,
      parts: [part],
      retryState: waiting,
    });
    const recovered = store.getMessage('out')!.parts[0]!;
    assert.deepEqual(recovered, { ...part, recoveryExcluded: true });
    assert.deepEqual(
      store.getModelAttempt({ sessionId: 'session', attemptId: 'attempt' }),
      attempt,
    );
    assert.throws(() =>
      store.saveOutput({ runId: 'run', revision: 3, parts: [{ ...recovered, state: 'failed' }] }),
    );
    assert.throws(() =>
      store.saveOutput({
        runId: 'run',
        revision: 3,
        parts: [recovered, { ...recovered, partId: 'forged', ordinal: 1 }],
      }),
    );
    assert.throws(() => store.saveOutput({ runId: 'run', revision: 3, parts: [part] }));
  }));

test('恢复事务校验失败时，快照和等待计划均不前进', async () =>
  fixture(async ({ store, part, waiting }) => {
    assert.throws(() =>
      store.recoverModelAttempt({
        runId: 'run',
        attemptId: 'attempt',
        revision: 2,
        parts: [{ ...part, attemptId: 'another-attempt' }],
        retryState: waiting,
      }),
    );
    assert.throws(() =>
      store.recoverModelAttempt({
        runId: 'run',
        attemptId: 'attempt',
        revision: 2,
        parts: [part],
        retryState: { ...waiting, attempt: 2 },
      }),
    );
    assert.equal(store.getMessage('out')!.revision, 1);
    assert.equal(store.getMessage('out')!.parts[0]!.recoveryExcluded, undefined);
    assert.equal(store.getModelRetryState('run')!.state, 'requesting');
  }));

test('恢复确认后重启保留隔离事实，等待计划标为中断且不新增尝试', async () =>
  fixture(async ({ store, part, waiting, reopen }) => {
    store.recoverModelAttempt({
      runId: 'run',
      attemptId: 'attempt',
      revision: 2,
      parts: [part],
      retryState: waiting,
    });
    const reopened = await reopen();
    try {
      assert.equal(reopened.store.getMessage('out')!.parts[0]!.recoveryExcluded, true);
      assert.equal(reopened.store.getModelRetryState('run')!.state, 'interrupted');
      assert.equal(reopened.store.getRun('run')!.status, 'interrupted');
      assert.equal(
        reopened.store.listModelAttempts({ sessionId: 'session', runId: 'run' }).length,
        1,
      );
    } finally {
      reopened.close();
    }
  }));

test('归档不把已隔离思考作为本轮有效材料，保留后续正文', async () =>
  fixture(async ({ store, part, waiting }) => {
    store.recoverModelAttempt({
      runId: 'run',
      attemptId: 'attempt',
      revision: 2,
      parts: [part],
      retryState: waiting,
    });
    const parts = store.getMessage('out')!.parts;
    parts.push({
      partId: 'text',
      kind: 'text',
      ordinal: 1,
      text: '确认结果',
      state: 'complete',
      startedAt: 3,
      endedAt: 4,
    });
    store.finishRun({ runId: 'run', revision: 3, parts, status: 'completed' });
    store.beginRun({
      sessionId: 'session',
      runId: 'next',
      requestKey: 'next',
      inputMessageId: 'next-in',
      outputMessageId: 'next-out',
      content: '继续',
    });
    let job = store.prepareContextArchive({
      runId: 'next',
      throughSequence: 2,
      expectedThroughSequence: 0,
      ruleVersion: 'test',
    });
    while (job.status === 'freezing')
      job = store.freezeContextArchive({
        runId: 'next',
        jobId: job.jobId,
        generation: job.generation,
      });
    const chunks = store.listContextArchiveChunks({
      runId: 'next',
      jobId: job.jobId,
      generation: job.generation,
      limit: 32,
    }).items;
    assert.ok(chunks.every((c) => c.origin.partId !== 'reasoning'));
    assert.ok(chunks.some((c) => c.text === '确认结果'));
    assert.equal(store.getMessage('out')!.parts[0]!.text, '失败思考');
  }));
