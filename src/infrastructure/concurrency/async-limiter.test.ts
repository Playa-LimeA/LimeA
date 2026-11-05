import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLimiter } from './async-limiter.ts';
import { CompressionLimiter } from '../images/dsh/compression-limiter.ts';

test('two active slots and FIFO waiting survive queued cancellation', async () => {
  const limiter = new AsyncLimiter(2);
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const events: string[] = [];
  const a = limiter.run(async () => {
    events.push('a');
    await first.promise;
  });
  const b = limiter.run(async () => {
    events.push('b');
    await second.promise;
  });
  const controller = new AbortController();
  const cancelled = limiter.run(async () => {
    events.push('cancelled');
  }, controller.signal);
  const cancellation = assert.rejects(cancelled, /cancel-queued/);
  const d = limiter.run(async () => {
    events.push('d');
  });
  const e = limiter.run(async () => {
    events.push('e');
  });
  await Promise.resolve();
  assert.deepEqual(events, ['a', 'b']);
  controller.abort(new Error('cancel-queued'));
  await cancellation;
  assert.deepEqual(events, ['a', 'b']);
  first.resolve();
  await Promise.all([a, d, e]);
  assert.deepEqual(events, ['a', 'b', 'd', 'e']);
  second.resolve();
  await b;
});
test('active cancellation does not free its slot before the task settles', async () => {
  const limiter = new AsyncLimiter(1);
  const pending = Promise.withResolvers<void>();
  const controller = new AbortController();
  const first = limiter.run(() => pending.promise, controller.signal);
  let secondStarted = false;
  const second = limiter.run(async () => {
    secondStarted = true;
  });
  controller.abort(new Error('active-cancel'));
  await Promise.resolve();
  assert.equal(secondStarted, false);
  pending.resolve();
  await Promise.all([first, second]);
  assert.equal(secondStarted, true);
});
test('image compatibility preserves rejection normalization and releases failed slots', async () => {
  const limiter = new CompressionLimiter(1);
  const failure = new Error('same-error');
  await assert.rejects(
    limiter.run(async () => {
      throw failure;
    }),
    (error) => error === failure,
  );
  await assert.rejects(
    limiter.run(async () => {
      throw 'native-failure';
    }),
    (error: Error & { cause?: unknown }) =>
      error.message === 'Image compression task rejected with a non-Error value.' &&
      error.cause === 'native-failure',
  );
  assert.equal(await limiter.run(async () => 42), 42);
});
