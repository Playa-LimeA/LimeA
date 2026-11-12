import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { openDatabase } from './open-database.ts';
import { createDatabaseClient } from './client.ts';
import { memoryHash } from './memory-common.ts';
import {
  MEMORY_LIMITS,
  memoryRequestSchema,
  type MemoryJob,
  type MemoryDraft,
} from '../../shared/contracts/memory.ts';
import type { StorageError } from './errors.ts';

const fingerprint = 'a'.repeat(64),
  selection = { profileId: 'test', offeringId: 'test-model' };
const code = (expected: string) => (e: unknown) => (e as StorageError).detail?.code === expected;
const usage = {
  inputTokens: 30,
  outputTokens: 10,
  totalTokens: 40,
  reasoningTokens: null,
  cacheReadTokens: null,
  cacheWriteTokens: null,
};
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'limea-memory-'));
  const options = {
    databasePath: join(directory, 'memory.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  };
  let db = await openDatabase(options),
    n = 0;
  const begin = (content = '我喜欢简洁回答') => {
    const id = String(++n);
    db.store.createSession({ sessionId: `s${id}`, title: 'memory' });
    return db.store.beginRun({
      sessionId: `s${id}`,
      runId: `r${id}`,
      requestKey: `k${id}`,
      inputMessageId: `i${id}`,
      outputMessageId: `o${id}`,
      content,
    });
  };
  const finish = (run: ReturnType<typeof begin>) =>
    db.store.finishRun({ runId: run.runId, revision: 1, content: '收到', status: 'completed' });
  const enable = () =>
    db.store.updateMemorySettings({
      requestKey: randomUUID(),
      expectedRevision: db.store.getMemorySettings().revision,
      enabled: true,
      profileEnabled: true,
      workspaceEnabled: true,
      characterEnabled: true,
      pluginsEnabled: false,
      modelSelection: selection,
      fingerprint,
    });
  const batch = () => {
    for (let i = 0; i < 5; i++) finish(begin());
  };
  const claim = (
    resolution:
      { status: 'resolved'; fingerprint: string } | { status: 'unavailable'; code: string } = {
      status: 'resolved',
      fingerprint,
    },
  ) =>
    db.store.claimMemoryJob({
      now: Date.now() + 700_000,
      expectedSettingsRevision: db.store.getMemorySettings().revision,
      selection,
      resolution,
    });
  const start = (job: MemoryJob) => {
    const request =
      job.request ??
      memoryRequestSchema.parse({
        prompt: JSON.stringify({ base: job.base, sources: job.sources }),
        maxOutputTokens: 1024,
        maxOutputBytes: 8192,
        timeoutMs: 60000,
        contextSummary: true,
        allowToolCalls: false,
        rulesVersion: 1,
        modelFingerprint: fingerprint,
        sourceIds: job.sources.map((s) => s.sourceId),
        baseRevisions: job.base.map((e) => ({ entryId: e.entryId, revision: e.revision })),
        estimatedInputTokens: 100,
        contextWindow: 131072,
      });
    return {
      ...db.store.startMemoryAttempt({ ...job, request, requestHash: memoryHash(request) }),
      hash: memoryHash(request),
    };
  };
  const draft = (job: MemoryJob, text = '用户偏好简洁回答'): MemoryDraft => ({
    keepIds: job.base.filter((e) => !e.locked).map((e) => e.entryId),
    replace: [],
    add: [{ text, classification: 'preference' }],
    dropIds: [],
  });
  const publish = (job: MemoryJob, result = draft(job)) => {
    const attempt = start(job);
    db.store.settleMemoryAttempt({
      attemptId: attempt.attemptId,
      requestHash: attempt.hash,
      status: 'succeeded',
      result,
      usage,
    });
    db.store.publishMemoryJob(job);
    return attempt;
  };
  return {
    get db() {
      return db;
    },
    options,
    begin,
    finish,
    enable,
    batch,
    claim,
    start,
    draft,
    publish,
    async restart() {
      db.close();
      db = await openDatabase(options);
    },
    async close() {
      db.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test('side chats never learn before turn-reference registration or after restart; branches learn only new runs', async () => {
  const f = await fixture();
  try {
    f.enable();
    const parent = f.begin('历史偏好');
    f.finish(parent);
    f.db.store.ensureSideChat({
      parentSessionId: parent.sessionId,
      sideSessionId: 'side',
      title: 'side',
    });
    const runIn = (sessionId: string, id: string) =>
      f.db.store.beginRun({
        sessionId,
        runId: id,
        requestKey: id,
        inputMessageId: `${id}-in`,
        outputMessageId: `${id}-out`,
        content: `只来自新运行 ${id}`,
      });
    for (const id of ['side-first', 'side-restarted']) {
      if (id === 'side-restarted') await f.restart();
      const run = runIn('side', id);
      assert.deepEqual(f.db.store.getMemorySnapshot({ runId: run.runId }).buckets, []);
      f.finish(run);
    }
    const branch = f.db.store.createConversationBranch({
      sessionId: parent.sessionId,
      messageId: parent.outputMessageId,
      branchSessionId: 'branch',
      title: 'branch',
    });
    const inherited = f.db.store
      .listMessages({ sessionId: branch.sessionId, limit: 100 })
      .items.at(-1)!;
    f.db.store.createConversationBranch({
      sessionId: branch.sessionId,
      messageId: inherited.messageId,
      branchSessionId: 'branch-again',
      title: 'branch again',
    });
    const next = runIn('branch-again', 'new-branch-run');
    f.finish(next);
    const job = f.claim()!;
    assert.deepEqual(
      job.sources.map((s) => s.runId),
      [parent.runId, next.runId],
    );
    assert.equal(f.db.store.getMemoryOverview().usage.length, 0);
    assert.equal(JSON.stringify(job.sources).includes('side-first'), false);
    assert.equal(job.sources.filter((s) => s.runId === next.runId).length, 1);
  } finally {
    await f.close();
  }
});

test('memory defaults off; admission and completion capture scopes without replaying old runs', async () => {
  const f = await fixture();
  try {
    assert.equal(f.db.store.getMemorySettings().enabled, false);
    const old = f.begin();
    f.enable();
    f.finish(old);
    assert.equal(f.claim(), null);
    f.batch();
    const job = f.claim()!;
    assert.equal(job.sources.length, 4);
    assert.equal(job.kind, 'profile');
    assert.equal(f.db.store.getMemorySnapshot({ runId: old.runId }).buckets.length, 1);
    f.publish(job);
    assert.equal(f.db.store.getMemoryOverview().buckets[0]!.entries[0]!.text, '用户偏好简洁回答');
  } finally {
    await f.close();
  }
});
test('human cutoff invalidates unrelated old sources, admitted running runs, and late results atomically', async () => {
  const f = await fixture();
  try {
    f.enable();
    f.batch();
    const first = f.claim()!;
    f.publish(first);
    const before = f.db.store.getMemoryOverview().buckets[0]!,
      target = before.entries[0]!;
    const running = f.begin('我仍然喜欢简洁回答');
    f.batch();
    const pending = f.claim()!;
    const attempt = f.start(pending);
    const receipt = f.db.store.mutateMemory({
      requestKey: 'delete',
      bucketId: before.bucketId,
      expectedVersion: before.version,
      target: { entryId: target.entryId, revision: target.revision },
      op: 'delete',
    });
    assert.equal(receipt.epoch, before.epoch + 1);
    f.finish(running);
    f.db.store.settleMemoryAttempt({
      attemptId: attempt.attemptId,
      requestHash: attempt.hash,
      status: 'succeeded',
      result: f.draft(pending),
      usage,
    });
    f.db.store.publishMemoryJob(pending);
    await f.restart();
    assert.equal(f.db.store.getMemoryOverview().buckets[0]!.entries.length, 0);
    assert.equal(f.claim(), null);
    assert.equal(f.db.store.getMemoryOverview().usage[0]!.reservedCalls, 2);
    f.batch();
    assert.ok(f.claim());
  } finally {
    await f.close();
  }
});
test('rolling rewrites inherit baseline provenance; invalid model identifiers roll publication back', async () => {
  const f = await fixture();
  try {
    f.enable();
    f.batch();
    const first = f.claim()!;
    f.publish(first);
    f.batch();
    const second = f.claim()!,
      old = second.base[0]!;
    f.publish(second, {
      keepIds: [],
      replace: [
        { entryId: old.entryId, text: '用户通常希望简洁回答', classification: 'preference' },
      ],
      add: [],
      dropIds: [],
    });
    const entry = f.db.store.getMemoryOverview().buckets[0]!.entries[0]!;
    assert.equal(entry.entryId, old.entryId);
    assert.equal(entry.revision, 2);
    const graph = f.db.store.getMemoryProvenance({
      bucketId: second.bucketId,
      entryId: entry.entryId,
      revision: 2,
    });
    assert.ok(graph.nodes.some((n) => n.type === 'job' && n.data['job_id'] === first.jobId));
    assert.ok(graph.nodes.filter((n) => n.type === 'source').length >= 5);
    f.batch();
    const third = f.claim()!,
      attempt = f.start(third);
    f.db.store.settleMemoryAttempt({
      attemptId: attempt.attemptId,
      requestHash: attempt.hash,
      status: 'succeeded',
      result: { keepIds: ['forged'], replace: [], add: [], dropIds: [] },
      usage,
    });
    assert.throws(() => f.db.store.publishMemoryJob(third), code('memory-output-invalid'));
    assert.equal(f.db.store.getMemoryOverview().buckets[0]!.entries[0]!.revision, 2);
  } finally {
    await f.close();
  }
});
test('restart marks sent requests unknown; frozen failed request survives and retries identically', async () => {
  const f = await fixture();
  try {
    f.enable();
    f.batch();
    let job = f.claim()!;
    const a = f.start(job);
    await f.restart();
    assert.equal(f.db.store.getMemoryJob({ jobId: job.jobId }).state, 'unknown');
    assert.equal(f.claim(), null);
    assert.throws(
      () =>
        f.db.store.retryMemoryJob({
          requestKey: 'bad',
          jobId: job.jobId,
          expectedState: 'unknown',
          acknowledgeUnknown: false,
        }),
      code('memory-attempt-unknown'),
    );
    f.db.store.retryMemoryJob({
      requestKey: 'retry',
      jobId: job.jobId,
      expectedState: 'unknown',
      acknowledgeUnknown: true,
    });
    job = f.claim()!;
    const b = f.start(job);
    assert.deepEqual(b.request, a.request);
    f.db.store.settleMemoryAttempt({
      attemptId: b.attemptId,
      requestHash: b.hash,
      status: 'failed',
      usage,
      errorCode: 'test',
    });
    await f.restart();
    f.db.store.retryMemoryJob({
      requestKey: 'retry-2',
      jobId: job.jobId,
      expectedState: 'failed',
      acknowledgeUnknown: false,
    });
    const c = f.start(f.claim()!);
    assert.deepEqual(c.request, a.request);
    f.db.store.settleMemoryAttempt({
      attemptId: c.attemptId,
      requestHash: c.hash,
      status: 'failed',
      usage,
    });
    assert.throws(
      () =>
        f.db.store.retryMemoryJob({
          requestKey: 'retry-3',
          jobId: job.jobId,
          expectedState: 'failed',
          acknowledgeUnknown: false,
        }),
      code('memory-source-stale'),
    );
    assert.equal(f.db.store.getMemoryOverview().usage[0]!.reservedCalls, 3);
  } finally {
    await f.close();
  }
});
test('connection failure is durable and same-fingerprint recovery charges no attempt', async () => {
  const f = await fixture();
  try {
    f.enable();
    f.batch();
    let job = f.claim({ status: 'unavailable', code: 'model-not-configured' })!;
    assert.equal(job.state, 'blocked_connection');
    assert.equal(job.sources.length, 0);
    await f.restart();
    job = f.db.store.resumeBlockedMemoryJob({
      ...job,
      resolution: { status: 'resolved', fingerprint },
    });
    assert.equal(job.state, 'queued');
    assert.equal(job.sources.length, 4);
    assert.equal(job.attempts, 0);
    assert.equal(f.db.store.getMemoryOverview().usage.length, 0);
    f.publish(job);
  } finally {
    await f.close();
  }
});
test('purge preserves in-flight billing but cannot resurrect buckets on late completion', async () => {
  const f = await fixture();
  try {
    f.enable();
    f.batch();
    const job = f.claim()!,
      attempt = f.start(job);
    f.db.store.purgeMemory({ requestKey: 'purge', expectedRevision: 1 });
    f.db.store.settleMemoryAttempt({
      attemptId: attempt.attemptId,
      requestHash: attempt.hash,
      status: 'succeeded',
      result: f.draft(job),
      usage,
    });
    const overview = f.db.store.getMemoryOverview();
    assert.equal(overview.buckets.length, 0);
    assert.equal(overview.settings.enabled, false);
    assert.equal(overview.usage[0]!.knownTokens, 40);
    assert.equal(overview.usage[0]!.reservedCalls, 1);
    f.enable();
    f.batch();
    const newJob = f.claim()!;
    assert.notEqual(newJob.bucketId, job.bucketId);
    assert.equal(f.db.store.getMemoryOverview().usage[0]!.reservedCalls, 1);
  } finally {
    await f.close();
  }
});
test('manual operation idempotence compares original parameters; code-point caps and export fence hold', async () => {
  const f = await fixture();
  try {
    f.enable();
    const bucket = f.db.store.ensureMemoryBucket({ kind: 'profile', scopeKey: 'global' });
    const input = {
      requestKey: 'add',
      bucketId: bucket.bucketId,
      expectedVersion: bucket.version,
      op: 'add' as const,
      text: '😀'.repeat(400),
    };
    const result = f.db.store.mutateMemory(input);
    assert.deepEqual(f.db.store.mutateMemory(input), result);
    assert.throws(
      () => f.db.store.mutateMemory({ ...input, text: '不同正文' }),
      code('memory-version-conflict'),
    );
    assert.throws(
      () =>
        f.db.store.mutateMemory({
          ...input,
          requestKey: 'over',
          expectedVersion: result.version,
          text: 'x',
        }),
      code('memory-capacity-exceeded'),
    );
    const settings = f.db.store.getMemorySettings(),
      page = f.db.store.exportMemoryPage({ dataRevision: settings.dataRevision });
    assert.ok(page.cursor);
    f.db.store.mutateMemory({
      requestKey: 'clear',
      bucketId: bucket.bucketId,
      expectedVersion: result.version,
      op: 'reset',
    });
    assert.throws(
      () =>
        f.db.store.exportMemoryPage({ dataRevision: settings.dataRevision, cursor: page.cursor! }),
      code('memory-version-conflict'),
    );
  } finally {
    await f.close();
  }
});
test('oversize sources skip without requests; database worker exposes only typed memory methods', async () => {
  const f = await fixture();
  try {
    f.enable();
    f.finish(f.begin('界'.repeat(MEMORY_LIMITS.sourceBytes)));
    f.batch();
    const job = f.claim()!;
    assert.ok(job.sources.every((s) => s.records[0]!.text.length < 1000));
    assert.ok(f.db.store.getMemoryOverview().skipped.some((s) => s.reason === 'source_too_large'));
    f.db.close();
    const client = createDatabaseClient({
      ...f.options,
      workerPath: resolve('out/storage/infrastructure/database/worker.js'),
    });
    try {
      await client.ready;
      assert.equal((await client.store.getMemorySettings()).enabled, true);
      assert.equal((await client.store.getMemoryOverview()).usage.length, 0);
    } finally {
      await client.close();
    }
  } finally {
    await f.close();
  }
});
