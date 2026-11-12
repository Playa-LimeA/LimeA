import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createMemoryService } from './memory-service.ts';
import { memoryConnectionFingerprint } from './memory-request.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import type { MemoryStore } from '../ports/memory-store.ts';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
const connection = {
  offeringId: 'test-model',
  apiKey: 'not-sent-to-storage',
  protocol: 'chat-completions' as const,
  contextWindow: 32000,
};
async function fixture(model: ModelDriver) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-memory-service-'));
  const db = await openDatabase({
    databasePath: join(directory, 'test.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  const store = Object.fromEntries(
    Object.entries(db.store).map(([key, value]) => [
      key,
      async (...args: unknown[]) => (value as (...a: unknown[]) => unknown)(...args),
    ]),
  ) as unknown as MemoryStore;
  const service = createMemoryService({
    store,
    resolveConnection: async () => connection,
    createModel: async () => model,
    now: () => Date.now() + 700000,
  });
  await service.api.saveSettings({
    requestKey: 'enable',
    expectedRevision: 0,
    enabled: true,
    profileEnabled: true,
    workspaceEnabled: true,
    characterEnabled: true,
    pluginsEnabled: false,
    modelSelection: { profileId: 'test', offeringId: 'test-model' },
  });
  for (let i = 0; i < 5; i++) {
    db.store.createSession({ sessionId: `s${i}`, title: 'memory' });
    db.store.beginRun({
      sessionId: `s${i}`,
      runId: `r${i}`,
      requestKey: `k${i}`,
      inputMessageId: `i${i}`,
      outputMessageId: `o${i}`,
      content: '请用简体中文',
    });
    db.store.finishRun({ runId: `r${i}`, revision: 1, status: 'completed', content: '收到' });
  }
  return {
    db,
    service,
    async close() {
      await service.dispose();
      db.close();
      assert.ok(resolve(directory).startsWith(resolve(tmpdir())));
      await rm(directory, { recursive: true, force: true });
    },
  };
}
test('service persists the exact paid request before sending, publishes once and excludes secrets', async () => {
  let calls = 0;
  const f = await fixture({
    contextWindow: 32000,
    async *stream(input) {
      calls++;
      assert.equal(input.contextSummary, true);
      assert.equal(input.allowToolCalls, false);
      const job = f.db.store.getMemoryOverview().jobs[0]!;
      assert.equal(job.state, 'requesting');
      const stored = f.db.store.getMemoryJob({ jobId: job.jobId }).request!;
      assert.equal(stored.prompt, input.messages[0]!.content);
      assert.equal(stored.prompt.includes(connection.apiKey), false);
      yield {
        type: 'text-delta',
        delta: JSON.stringify({
          keepIds: [],
          replace: [],
          dropIds: [],
          add: [{ text: '偏好简体中文', classification: 'preference' }],
        }),
      };
      yield {
        type: 'finish',
        finishReason: 'stop',
        usage: {
          inputTokens: 12,
          outputTokens: 8,
          totalTokens: 20,
          reasoningTokens: null,
          cacheReadTokens: null,
          cacheWriteTokens: null,
        },
      };
    },
  });
  try {
    f.service.start();
    await f.service.run();
    assert.equal(calls, 1);
    const view = await f.service.api.getOverview();
    assert.equal(view.buckets[0]?.entries[0]?.text, '偏好简体中文');
    assert.equal(view.usage[0]?.knownTokens, 20);
    assert.equal(view.jobs[0]?.state, 'published');
  } finally {
    await f.close();
  }
});
test('an incomplete response becomes unknown and cannot automatically resend; explicit acknowledgement permits retry', async () => {
  let calls = 0;
  const f = await fixture({
    contextWindow: 32000,
    async *stream() {
      calls++;
      yield { type: 'error', code: 'request-failed', retryable: true };
    },
  });
  try {
    f.service.start();
    await f.service.run();
    await f.service.run();
    assert.equal(calls, 1);
    const job = (await f.service.api.getOverview()).jobs[0]!;
    assert.equal(job.state, 'unknown');
    await assert.rejects(
      f.service.api.retry({
        requestKey: 'no',
        jobId: job.jobId,
        expectedState: 'unknown',
        acknowledgeUnknown: false,
      }),
    );
    await f.service.api.retry({
      requestKey: 'yes',
      jobId: job.jobId,
      expectedState: 'unknown',
      acknowledgeUnknown: true,
    });
    await f.service.run();
    assert.equal(calls, 2);
  } finally {
    await f.close();
  }
});
test('invalid completed output is a visible failure with usage; huge streamed output is bounded', async () => {
  for (const text of [
    '{"keepIds":["forged"],"replace":[],"add":[],"dropIds":[]}',
    'x'.repeat(9000),
  ]) {
    let calls = 0;
    const f = await fixture({
      contextWindow: 32000,
      async *stream() {
        calls++;
        yield { type: 'text-delta', delta: text };
        yield { type: 'finish', finishReason: 'stop' };
      },
    });
    try {
      f.service.start();
      await f.service.run();
      const view = await f.service.api.getOverview();
      assert.equal(view.buckets[0]?.entries.length, 0);
      assert.equal(view.jobs[0]?.state, text.length > 8192 ? 'unknown' : 'failed');
      assert.equal(calls, 1);
    } finally {
      await f.close();
    }
  }
  assert.equal(
    memoryConnectionFingerprint(connection),
    memoryConnectionFingerprint({ ...connection, apiKey: 'rotated-secret' }),
  );
  assert.notEqual(
    memoryConnectionFingerprint(connection),
    memoryConnectionFingerprint({ ...connection, baseURL: 'https://changed.example' }),
  );
});
