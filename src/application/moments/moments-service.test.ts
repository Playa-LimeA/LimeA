import assert from 'node:assert/strict';
import test from 'node:test';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import type { MomentJob, MomentsStore } from '../ports/moments-store.ts';
import { createMomentsService } from './moments-service.ts';

const job: MomentJob = {
  id: 'one-opportunity',
  action: 'post',
  actor: { id: 'clockmaker', name: '阿七' },
  description: '修表匠',
  runtime: { worldbook: [] },
  cardRevision: 1,
  memories: ['一起看过老钟'],
  target: null,
  contextPosts: [],
};
function setup(model: ModelDriver | null, admission?: 'daily-cap') {
  const queue = [job];
  const results: Parameters<MomentsStore['settleMomentAction']>[0][] = [];
  let valid = true;
  let recoveries = 0;
  let resolutions = 0;
  const service = createMomentsService({
    store: {
      recoverMomentActions: async () => {
        recoveries++;
      },
      claimMomentAction: async () => queue.shift() ?? null,
      validateMomentAction: async () => valid,
      beginMomentInvocation: async () => admission ?? (valid ? 'ready' : 'stale'),
      settleMomentAction: async (result) => {
        results.push(result);
      },
      momentsRequest: async (request) => {
        if (request.op === 'enable') valid = request.enabled;
        return {
          enabled: valid,
          characterInteractionEnabled: null,
          pace: 'regular',
          members: {},
          posts: [],
          revision: 1,
          status: 'ready',
          nextBefore: null,
        };
      },
    },
    currentModel: async () => {
      resolutions++;
      return model && { model, replyLanguage: 'auto', nickname: '小林' };
    },
    onError: () => assert.fail('unexpected scheduler failure'),
  });
  return {
    service,
    queue,
    results,
    invalidate() {
      valid = false;
    },
    recoveries: () => recoveries,
    resolutions: () => resolutions,
  };
}

test('a comment wakes the scheduler after the current request settles without waiting for a poll', async () => {
  const first = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  let sends = 0;
  const f = setup({
    async *stream() {
      if (++sends === 1) {
        first.resolve();
        await release.promise;
      } else second.resolve();
      yield { type: 'text-delta', delta: '{"publish":true,"text":"修好了。"}' };
      yield { type: 'finish', finishReason: 'stop' };
    },
  });
  try {
    await f.service.start();
    await first.promise;
    f.queue.push({ ...job, id: 'comment-opportunity' });
    await f.service.api.request({ op: 'comment', id: 'comment', postId: 'post', text: '@阿七' });
    assert.equal(sends, 1);
    release.resolve();
    await second.promise;
    await f.service.run();
    assert.deepEqual(
      f.results.map((entry) => entry.id),
      [job.id, 'comment-opportunity'],
    );
  } finally {
    release.resolve();
    await f.service.dispose();
  }
});

test('a failed send-time budget check records a daily cap without calling the model', async () => {
  let sent = false;
  const f = setup(
    {
      async *stream() {
        sent = true;
        yield { type: 'finish', finishReason: 'stop' };
      },
    },
    'daily-cap',
  );
  try {
    await f.service.start();
    await f.service.run();
    assert.equal(sent, false);
    assert.deepEqual(f.results, [{ id: job.id, outcome: 'failed', errorCode: 'daily-cap' }]);
  } finally {
    await f.service.dispose();
  }
});

test('one active opportunity across overlapping scans, then future empty scans make no model requests', async () => {
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let sends = 0;
  const f = setup({
    async *stream() {
      sends++;
      entered.resolve();
      await finish.promise;
      yield { type: 'text-delta', delta: '{"publish":true,"text":"修好了。"}' };
      yield { type: 'finish', finishReason: 'stop' };
    },
  });
  try {
    await Promise.all([f.service.start(), f.service.start()]);
    await entered.promise;
    const scans = Promise.all([f.service.run(), f.service.run()]);
    finish.resolve();
    await scans;
    await f.service.run();
    assert.equal(f.recoveries(), 1);
    assert.equal(f.resolutions(), 1);
    assert.equal(sends, 1);
    assert.deepEqual(f.results, [{ id: job.id, outcome: 'publish', text: '修好了。' }]);
  } finally {
    finish.resolve();
    await f.service.dispose();
  }
});

test('disabled before send, missing model and malformed completed output each consume one opportunity', async () => {
  let sends = 0;
  const broken: ModelDriver = {
    async *stream() {
      sends++;
      yield { type: 'text-delta', delta: 'not a decision' };
      yield { type: 'finish', finishReason: 'stop' };
    },
  };
  for (const outcome of ['no-model', 'failed', 'interrupted']) {
    const f = setup(outcome === 'no-model' ? null : broken);
    if (outcome === 'interrupted') f.invalidate();
    try {
      await f.service.start();
      await f.service.run();
      await f.service.run();
      assert.deepEqual(f.results, [{ id: job.id, outcome }]);
    } finally {
      await f.service.dispose();
    }
  }
  assert.equal(sends, 1);
});

test('turning off during generation aborts a sent request, stores the uncertain outcome and never retries it', async () => {
  const entered = Promise.withResolvers<void>();
  let sends = 0;
  const f = setup({
    async *stream({ signal }) {
      sends++;
      entered.resolve();
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      );
      yield { type: 'aborted', reason: 'cancelled' };
    },
  });
  try {
    await f.service.start();
    await entered.promise;
    const pending = f.service.run();
    assert.equal((await f.service.api.request({ op: 'enable', enabled: false })).enabled, false);
    await pending;
    await f.service.run();
    assert.equal(sends, 1);
    assert.deepEqual(f.results, [{ id: job.id, outcome: 'unknown' }]);
  } finally {
    await f.service.dispose();
  }
});
