import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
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
    for (let i = 0; i < MEMORY_LIMITS.batchSources; i++) finish(begin());
  };
  const claim = (
    resolution:
      { status: 'resolved'; fingerprint: string } | { status: 'unavailable'; code: string } = {
      status: 'resolved',
      fingerprint,
    },
  ) =>
    db.store.claimMemoryJob({
      now: Date.now(),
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
    assert.equal(f.claim(), null);
    const other = [f.begin(), f.begin()];
    for (const run of other) f.finish(run);
    const job = f.claim()!;
    assert.deepEqual(
      job.sources.map((s) => s.runId).sort(),
      [parent.runId, next.runId, ...other.map((run) => run.runId)].sort(),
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

test('three turns survive idle scans and restart; the fourth triggers exactly one batch', async (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const f = await fixture();
  try {
    f.enable();
    for (let i = 0; i < 3; i++) {
      f.finish(f.begin());
      now += 86400_000;
      assert.equal(f.claim(), null);
    }
    await f.restart();
    assert.equal(f.claim(), null);
    f.finish(f.begin());
    const job = f.claim()!;
    assert.equal(job.sources.length, 4);
    f.publish(job);
    assert.equal(f.claim(), null);
  } finally {
    await f.close();
  }
});

test('source registration skips an admitted run when its learning epoch changed', async () => {
  const f = await fixture();
  try {
    f.enable();
    const run = f.begin();
    const bucket = f.db.store.getMemoryOverview().buckets[0]!;
    const settingsRevision = f.db.store.getMemorySettings().revision;
    const receipt = f.db.store.mutateMemory({
      op: 'add',
      requestKey: 'cutoff-before-completion',
      bucketId: bucket.bucketId,
      expectedVersion: bucket.version,
      text: '手动保留的偏好',
    });
    assert.equal(receipt.epoch, bucket.epoch + 1);
    assert.equal(f.db.store.getMemorySettings().revision, settingsRevision);
    assert.deepEqual(f.db.store.getMemoryOverview().skipped, []);
    f.finish(run);
    const skipped = f.db.store.getMemoryOverview().skipped;
    assert.equal(skipped.length, 1);
    assert.equal(skipped[0]!.reason, 'manual_cutoff');
    assert.equal(skipped[0]!.count, 1);
    assert.equal(f.claim(), null);
    f.batch();
    const job = f.claim()!;
    assert.equal(job.epoch, receipt.epoch);
    assert.ok(job.sources.every((source) => source.runId !== run.runId));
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
    for (let i = 0; i < 3; i++) f.finish(f.begin());
    assert.equal(f.claim(), null);
    assert.equal(f.db.store.getMemoryOverview().jobs.length, 0);
    f.finish(f.begin());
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

test('explicit retry after an automatic publication rebases sources without refunding attempts', async () => {
  const f = await fixture();
  try {
    f.enable();
    f.batch();
    const old = f.claim()!,
      attempt = f.start(old);
    f.db.store.settleMemoryAttempt({
      attemptId: attempt.attemptId,
      requestHash: attempt.hash,
      status: 'failed',
      usage,
    });
    f.batch();
    const newer = f.claim()!;
    f.publish(newer);
    f.batch();
    const uncertain = f.claim()!,
      pending = f.start(uncertain);
    f.db.store.settleMemoryAttempt({
      attemptId: pending.attemptId,
      requestHash: pending.hash,
      status: 'unknown',
    });
    assert.throws(
      () =>
        f.db.store.retryMemoryJob({
          requestKey: 'rebase-while-unknown',
          jobId: old.jobId,
          expectedState: 'failed',
          acknowledgeUnknown: false,
        }),
      code('memory-version-conflict'),
    );
    f.db.store.dismissMemoryJob({
      requestKey: 'resolve-unknown',
      jobId: uncertain.jobId,
      expectedState: 'unknown',
    });
    await f.restart();
    f.db.store.retryMemoryJob({
      requestKey: 'rebase',
      jobId: old.jobId,
      expectedState: 'failed',
      acknowledgeUnknown: false,
    });
    const next = f.claim()!;
    assert.notEqual(next.jobId, old.jobId);
    assert.equal(next.base.length, 1);
    assert.equal(f.db.store.getMemoryJob({ jobId: old.jobId }).state, 'stale');
    assert.equal(f.db.store.getMemoryOverview().usage[0]?.reservedCalls, 3);
    assert.deepEqual(
      next.sources.map((s) => s.sourceId),
      old.sources.map((s) => s.sourceId),
    );
    f.publish(next, {
      keepIds: next.base.map((e) => e.entryId),
      replace: [],
      add: [],
      dropIds: [],
    });
    assert.equal(f.db.store.getMemoryOverview().usage[0]?.reservedCalls, 4);
  } finally {
    await f.close();
  }
});

test('manual lock, edit and unlock preserve historical provenance across subsequent rewrites', async () => {
  const f = await fixture();
  try {
    f.enable();
    f.batch();
    const first = f.claim()!;
    f.publish(first);
    const original = first.sources.map((s) => s.sourceId);
    for (const op of ['lock', 'edit', 'unlock'] as const) {
      const bucket = f.db.store.getMemoryOverview().buckets[0]!,
        entry = bucket.entries[0]!;
      f.db.store.mutateMemory({
        requestKey: op,
        bucketId: bucket.bucketId,
        expectedVersion: bucket.version,
        op,
        target: { entryId: entry.entryId, revision: entry.revision },
        ...(op === 'edit' ? { text: '用户手动修正的偏好' } : {}),
      });
      const current = f.db.store.getMemoryOverview().buckets[0]!.entries[0]!;
      const graph = f.db.store.getMemoryProvenance({
        bucketId: bucket.bucketId,
        entryId: current.entryId,
        revision: current.revision,
      });
      assert.ok(
        original.every((id) =>
          graph.nodes.some((n) => n.type === 'source' && n.data['source_id'] === id),
        ),
      );
      assert.ok(
        graph.nodes.some(
          (n) => n.type === 'manual' && n.data['prior_revision_relation'] === 'history',
        ),
      );
      assert.equal(JSON.stringify(graph).includes('用户偏好简洁回答'), false);
    }
    f.batch();
    const second = f.claim()!;
    f.publish(second, {
      keepIds: [],
      replace: [
        {
          entryId: second.base[0]!.entryId,
          text: '整理后的最新偏好',
          classification: 'preference',
        },
      ],
      add: [],
      dropIds: [],
    });
    const bucket = f.db.store.getMemoryOverview().buckets[0]!,
      entry = bucket.entries[0]!;
    const graph = f.db.store.getMemoryProvenance({
      bucketId: bucket.bucketId,
      entryId: entry.entryId,
      revision: entry.revision,
    });
    assert.ok(
      original.every((id) =>
        graph.nodes.some((n) => n.type === 'source' && n.data['source_id'] === id),
      ),
    );
    f.db.store.cleanMemory({ now: Date.now() + 91 * 86400_000 });
    assert.deepEqual(
      f.db.store
        .getMemoryProvenance({
          bucketId: bucket.bucketId,
          entryId: entry.entryId,
          revision: entry.revision,
        })
        .nodes.map((n) => n.key),
      graph.nodes.map((n) => n.key),
    );
  } finally {
    await f.close();
  }
});
test('usage above both former daily limits allows new requests and survives cleanup', async () => {
  const f = await fixture();
  try {
    f.enable();
    for (let i = 0; i < 22; i++) {
      f.batch();
      const job = f.claim()!,
        attempt = f.start(job);
      if (i === 0) assert.equal(f.db.store.getMemoryOverview().usage[0]?.chargedUnits, 0);
      f.db.store.settleMemoryAttempt({
        attemptId: attempt.attemptId,
        requestHash: attempt.hash,
        status: 'succeeded',
        usage: { ...usage, inputTokens: 6000, totalTokens: 6010 },
        result: { keepIds: [], replace: [], add: [], dropIds: [] },
      });
      f.db.store.publishMemoryJob(job);
    }
    f.db.store.cleanMemory({ now: Date.now() + 91 * 86400_000 });
    const day = f.db.store.getMemoryOverview().usage[0]!;
    assert.equal(day.reservedCalls, 22);
    assert.equal(day.knownTokens, 22 * 6010);
    assert.equal(day.unknownAttempts, 0);
  } finally {
    await f.close();
  }
});

test('turns deferred by size count only once across new turns and restart', async (t) => {
  for (const limit of ['source bytes', 'model window']) {
    await t.test(limit, async () => {
      const f = await fixture();
      try {
        f.enable();
        const complete = () =>
          f.finish(f.begin(limit === 'source bytes' ? 'x'.repeat(9000) : 'short'));
        for (let i = 0; i < 4; i++) complete();
        let first = f.claim()!;
        if (limit === 'model window')
          first = f.db.store.trimMemoryJob({ ...first, sourceCount: 1 });
        assert.equal(first.sources.length, 1);
        await f.restart();
        const recovered = f.claim()!;
        assert.equal(recovered.jobId, first.jobId);
        f.publish(recovered);
        for (let i = 0; i < 3; i++) {
          complete();
          assert.equal(f.claim(), null);
        }
        complete();
        const second = f.claim()!;
        assert.ok(second.sources.some((source) => ['r1', 'r2', 'r3', 'r4'].includes(source.runId)));
        f.publish(second);
        assert.equal(f.claim(), null);
        assert.equal(f.db.store.getMemoryOverview().usage[0]?.reservedCalls, 2);
      } finally {
        await f.close();
      }
    });
  }
});

test('upgrade regroups an unsent single-turn job and ignores legacy daily reservations', async () => {
  const f = await fixture();
  try {
    f.enable();
    f.batch();
    const job = f.claim()!;
    f.db.store.trimMemoryJob({ ...job, sourceCount: 1 });
    const legacy = new DatabaseSync(f.options.databasePath);
    try {
      legacy.exec(
        "UPDATE memory_sources SET reason=NULL; DELETE FROM memory_sources WHERE state='pending';",
      );
      legacy
        .prepare("UPDATE memory_jobs SET error_code='memory-quota-exhausted' WHERE job_id=?")
        .run(job.jobId);
      legacy
        .prepare(
          'INSERT INTO memory_quota_days(day,reserved_calls,charged_units,updated_at) VALUES(?,20,100000,?)',
        )
        .run(new Date().toISOString().slice(0, 10), Date.now());
    } finally {
      legacy.close();
    }
    await f.restart();
    assert.equal(f.claim(), null);
    for (let i = 0; i < 3; i++) f.finish(f.begin());
    const next = f.claim()!;
    assert.notEqual(next.jobId, job.jobId);
    assert.equal(next.sources.length, 4);
    f.publish(next);
    assert.equal(f.db.store.getMemoryOverview().usage[0]?.reservedCalls, 21);
  } finally {
    await f.close();
  }
});

test('partial known usage charges a lower bound and late completion supplements it only once', async () => {
  const f = await fixture();
  try {
    f.enable();
    f.batch();
    const job = f.claim()!,
      attempt = f.start(job);
    f.db.store.settleMemoryAttempt({
      attemptId: attempt.attemptId,
      requestHash: attempt.hash,
      status: 'unknown',
      usage: { ...usage, inputTokens: 17000, outputTokens: null, totalTokens: null },
    });
    let day = f.db.store.getMemoryOverview().usage[0]!;
    assert.equal(day.knownTokens, 17000);
    assert.equal(day.chargedUnits, 17000);
    assert.equal(day.unknownAttempts, 1);
    const complete = {
      attemptId: attempt.attemptId,
      requestHash: attempt.hash,
      status: 'succeeded' as const,
      usage: { ...usage, inputTokens: 17000, outputTokens: 1000, totalTokens: 18000 },
    };
    f.db.store.settleMemoryAttempt(complete);
    f.db.store.settleMemoryAttempt(complete);
    day = f.db.store.getMemoryOverview().usage[0]!;
    assert.equal(day.knownTokens, 18000);
    assert.equal(day.chargedUnits, 18000);
    assert.equal(day.unknownAttempts, 0);
    assert.equal(f.db.store.getMemoryJob({ jobId: job.jobId }).state, 'unknown');
  } finally {
    await f.close();
  }
});

test('sources expiring after claim retire the old job and release fresh sources without blocking the queue', async (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  for (const boundary of ['claim', 'send'] as const) {
    const f = await fixture();
    try {
      f.enable();
      for (let i = 0; i < 2; i++) f.finish(f.begin());
      now += MEMORY_LIMITS.expiryMs - 60000;
      for (let i = 0; i < 2; i++) f.finish(f.begin());
      const old = f.db.store.claimMemoryJob({
        now,
        expectedSettingsRevision: f.db.store.getMemorySettings().revision,
        selection,
        resolution: { status: 'resolved', fingerprint },
      })!;
      assert.equal(old.sources.length, 4);
      const valid = old.sources.slice(2).map((s) => s.sourceId),
        expired = old.sources.slice(0, 2).map((s) => s.sourceId);
      now += 120000;
      f.batch();
      if (boundary === 'send') assert.throws(() => f.start(old), code('memory-source-stale'));
      const next = f.claim()!;
      assert.notEqual(next.jobId, old.jobId);
      assert.equal(f.db.store.getMemoryJob({ jobId: old.jobId }).state, 'stale');
      assert.ok(next.sources.every((s) => !expired.includes(s.sourceId)));
      assert.ok(valid.every((id) => next.sources.some((s) => s.sourceId === id)));
      assert.equal(f.db.store.getMemoryOverview().usage.length, 0);
      f.publish(next);
    } finally {
      await f.close();
    }
  }
});

test('private archive use excludes the whole run even when the assistant repeats it in visible text', async () => {
  const f = await fixture();
  try {
    f.enable();
    f.db.store.registerWorkspace({
      workspaceId: 'archive-work',
      root: 'E:\\archive-work',
      kind: 'project',
      selected: false,
    });
    for (const id of ['private', 'ordinary', 'ordinary-2', 'ordinary-3', 'ordinary-4']) {
      f.db.store.createSession({ sessionId: id, title: id });
      f.db.store.beginRun({
        sessionId: id,
        runId: id,
        requestKey: id,
        inputMessageId: `in-${id}`,
        outputMessageId: `out-${id}`,
        content: '整理工作约定',
        workspaceId: 'archive-work',
        workspaceRoot: 'E:\\archive-work',
        permissionMode: 'request',
      });
      if (id === 'private') {
        f.db.store.beginModelStep({ runId: id, stepId: 'step', ordinal: 0 });
        f.db.store.beginTool({
          name: 'ContextArchive',
          executionId: 'archive-tool',
          runId: id,
          stepId: 'step',
          callId: 'call',
          messageId: `out-${id}`,
          partId: 'part',
          ordinal: 0,
          revision: 1,
          parts: [
            {
              partId: 'part',
              kind: 'tool',
              ordinal: 0,
              text: '{}',
              state: 'complete',
              startedAt: Date.now(),
              endedAt: Date.now(),
              tool: {
                executionId: 'archive-tool',
                stepId: 'step',
                callId: 'call',
                name: 'ContextArchive',
                status: 'input-streaming',
                inputText: '{}',
                startedAt: null,
                finishedAt: null,
              },
            },
          ],
        });
        f.db.store.finishModelStep('step');
        f.db.store.queueTool({ executionId: 'archive-tool', input: { action: 'list' } });
        f.db.store.claimTool('archive-tool');
        f.db.store.finishTool({
          executionId: 'archive-tool',
          status: 'succeeded',
          result: { type: 'context-archive', action: 'list', summary: '项目私有流程 X' },
        });
      }
      const prior = f.db.store.getMessage(`out-${id}`)!;
      const content = id === 'private' ? '私有归档逐字复述：项目私有流程 X' : '公开约定';
      f.db.store.finishRun({
        runId: id,
        revision: prior.revision + 1,
        status: 'completed',
        parts: [
          ...prior.parts,
          {
            partId: `text-${id}`,
            kind: 'text',
            ordinal: prior.parts.length,
            text: content,
            state: 'complete',
            startedAt: Date.now(),
            endedAt: Date.now(),
          },
        ],
      });
    }
    for (let n = 0; n < 4; n++) {
      const job = f.claim();
      if (!job) break;
      assert.ok(job.sources.every((s) => s.runId !== 'private'));
      assert.equal(JSON.stringify(job.sources).includes('私有流程 X'), false);
      if (job.sources.length)
        f.publish(job, {
          keepIds: [],
          replace: [],
          add: [{ text: '公开约定', classification: 'fact' }],
          dropIds: [],
        });
    }
    assert.ok(
      f.db.store.getMemoryOverview().skipped.some((s) => s.reason === 'private_archive_used'),
    );
    const snapshot = f.db.store.getMemorySnapshot({ runId: 'ordinary' });
    assert.equal(JSON.stringify(snapshot.buckets).includes('私有流程 X'), false);
  } finally {
    await f.close();
  }
});
test('real bindings isolate workspace and character scopes, blank roles and automation never learn', async () => {
  const f = await fixture();
  try {
    f.db.store.initializeCharacterLibrary(
      ['builtin:blank', 'card:one', 'card:two'].map((characterId) => ({
        summary: {
          characterId,
          revision: 1,
          name: characterId,
          description: '',
          version: '1',
          avatar: null,
          cover: null,
          builtin: characterId === 'builtin:blank',
        },
        runtime: { worldbook: [] },
        archive: new Uint8Array(),
      })),
    );
    f.db.store.registerWorkspace({
      workspaceId: 'one',
      root: 'E:\\memory-one',
      kind: 'project',
      selected: false,
    });
    f.db.store.registerWorkspace({
      workspaceId: 'two',
      root: 'E:\\memory-two',
      kind: 'project',
      selected: false,
    });
    f.enable();
    for (const [prefix, mode, workspaceId, characterId] of [
      ['1', 'work', 'one', 'card:one'],
      ['2', 'work', 'two', 'card:two'],
      ['3', 'chat', 'one', 'card:one'],
      ['4', 'learn', 'two', 'builtin:blank'],
    ] as const) {
      for (let n = 0; n < 4; n++) {
        const i = prefix + '-' + n;
        f.db.store.createSession({ sessionId: i, title: i, conversationMode: mode });
        f.db.store.beginRun({
          sessionId: i,
          runId: i,
          requestKey: i,
          inputMessageId: `user-${i}`,
          outputMessageId: `assistant-${i}`,
          content: '请叫我小明',
          workspaceId,
          workspaceRoot: `E:\\memory-${workspaceId}`,
          characterId,
          permissionMode: 'request',
          conversationMode: mode,
        });
        const scopes = f.db.store.getMemorySnapshot({ runId: i }).buckets;
        assert.deepEqual(
          scopes.filter((b) => b.kind === 'workspace').map((b) => b.scopeKey),
          mode === 'work' ? [workspaceId] : [],
        );
        assert.deepEqual(
          scopes.filter((b) => b.kind === 'character').map((b) => b.scopeKey),
          characterId === 'builtin:blank' ? [] : [characterId],
        );
        f.db.store.finishRun({
          runId: i,
          revision: 1,
          status: 'completed',
          content: '助手声称用户是一位医生',
        });
      }
    }
    f.db.store.createSession({ sessionId: 'automation', title: 'auto' });
    f.db.store.beginRun({
      sessionId: 'automation',
      runId: 'automation',
      requestKey: 'automation',
      inputMessageId: 'auto-in',
      outputMessageId: 'auto-out',
      origin: 'automation',
      content: 'do not learn',
    });
    f.db.store.finishRun({
      runId: 'automation',
      revision: 1,
      status: 'completed',
      content: 'done',
    });
    assert.equal(f.db.store.getMemorySnapshot({ runId: 'automation' }).buckets.length, 0);
    assert.throws(() =>
      f.db.store.ensureMemoryBucket({ kind: 'character', scopeKey: 'builtin:blank' }),
    );
    const failed = f.begin();
    f.db.store.finishRun({
      runId: failed.runId,
      revision: 1,
      status: 'failed',
      content: 'do not learn',
    });
    const counts = { profile: 0, character: 0, workspace: 0 };
    for (let n = 0; n < 10; n++) {
      const job = f.claim();
      if (!job) break;
      counts[job.kind]++;
      assert.equal(job.sources.length, 4);
      if (job.kind === 'workspace')
        assert.equal(new Set(job.sources.map((s) => s.runId.split('-')[0])).size, 1);
      for (const source of job.sources) {
        assert.notEqual(source.runId, 'automation');
        assert.notEqual(source.runId, failed.runId);
        if (job.kind !== 'workspace') assert.ok(source.records.every((r) => r.category === 'user'));
        if (job.kind === 'character') assert.match(source.runId, /^3-/);
      }
      f.db.store.skipMemoryJob({ ...job, reason: 'test_done' });
    }
    assert.deepEqual(counts, { profile: 4, character: 1, workspace: 2 });
  } finally {
    await f.close();
  }
});
