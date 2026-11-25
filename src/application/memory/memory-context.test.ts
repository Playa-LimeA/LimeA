import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryContext } from './memory-context.ts';
import type { MemoryStore } from '../ports/memory-store.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { PrepareModelContext } from '../../harness/ports/model-driver.ts';
import type { MemoryBucket, MemorySettings } from '../../shared/contracts/memory.ts';
import type { MemoryPluginCollector } from '../../shared/contracts/plugin-memory.ts';
const settings = { enabled: true, pluginsEnabled: true } as MemorySettings;
const bucket: MemoryBucket = {
  bucketId: 'private-bucket',
  kind: 'profile',
  scopeKey: 'global',
  epoch: 2,
  version: 3,
  leaseGeneration: 4,
  enabled: true,
  entries: [
    {
      entryId: 'auto',
      revision: 1,
      text: 'automatic preference',
      locked: false,
      classification: 'preference',
      position: 0,
      updatedAt: 0,
    },
    {
      entryId: 'manual',
      revision: 2,
      text: 'manual preference',
      locked: true,
      classification: 'preference',
      position: 1,
      updatedAt: 0,
    },
  ],
};
const input: Parameters<PrepareModelContext>[0] = {
  messages: [{ role: 'user', content: 'question' }],
  instructions: 'system',
  profileInstruction: 'deterministic profile',
  tools: [],
  contextWindow: 32000,
  outputReserve: 1024,
  signal: new AbortController().signal,
  estimate: async () => 1000,
};
function prepare(plugins?: MemoryPluginCollector) {
  const store: Pick<MemoryStore, 'getMemorySnapshot'> = {
    getMemorySnapshot: async () => ({ settings, buckets: [bucket] }),
  };
  return createMemoryContext({ store, ...(plugins ? { plugins } : {}) })(
    { runId: 'run', sessionId: 'normal-session', conversationMode: 'work' } as RunRecord,
    'step',
  );
}
test('plugin suppression covers only automatic memory and receipts contain only injected revisions', async () => {
  let calls = 0;
  const result = await prepare({
    isActive: () => true,
    collect: async (request) => {
      calls++;
      assert.equal(JSON.stringify(request).includes('private-bucket'), false);
      assert.equal('messages' in request, false);
      return [
        {
          pluginId: 'plugin',
          generation: 'activation',
          source: 'profile',
          text: 'external',
          suppress: true,
        },
      ];
    },
  })(input);
  assert.equal(calls, 1);
  assert.ok(!result.instructionSuffix.includes('automatic preference'));
  assert.match(result.instructionSuffix, /manual preference/);
  assert.equal(result.appendedMessages[0]?.role, 'user');
  assert.equal(JSON.stringify(result.receipt.details).includes('"auto"'), false);
  assert.equal(JSON.stringify(result.receipt.details).includes('"manual"'), true);
});
test('budget drops plugin and restores automatic memory; cancellation never silently succeeds', async () => {
  const fn = prepare({
    isActive: () => true,
    collect: async () => [
      {
        pluginId: 'plugin',
        generation: 'activation',
        source: 'profile',
        text: 'external',
        suppress: true,
      },
    ],
  });
  const result = await fn({
    ...input,
    estimate: async (addition) => (addition.appendedMessages.length ? 40000 : 1000),
  });
  assert.equal(result.appendedMessages.length, 0);
  assert.match(result.instructionSuffix, /automatic preference/);
  assert.match(result.instructionSuffix, /manual preference/);
  assert.equal((await fn({ ...input, estimate: async () => null })).instructionSuffix, '');
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(fn({ ...input, signal: controller.signal }));
});
test('removed provider cannot suppress and manual omission is visible without modifying saved entries', async () => {
  const fn = prepare({
    isActive: () => false,
    collect: async () => [
      { pluginId: 'gone', generation: 'old', source: 'profile', text: 'external', suppress: true },
    ],
  });
  assert.match((await fn(input)).instructionSuffix, /automatic preference/);
  const result = await fn({ ...input, estimate: async () => 32000 });
  assert.equal(result.instructionSuffix, '');
  assert.ok(result.receipt.omitted.includes('manual-memory-capacity'));
  assert.equal(bucket.entries.length, 2);
});
