import assert from 'node:assert/strict';
import test from 'node:test';
import type { TeamGroupRouting } from '../../application/ports/team-group-store.ts';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import { routeTeamGroup } from './team-group-routing.ts';

const routing: TeamGroupRouting = {
  roomId: 'room:internal',
  batchId: 'batch-internal',
  generation: 1,
  candidates: [
    { id: 'internal-1', name: 'Ada' },
    { id: 'internal-2', name: 'Ben' },
  ],
  fallbackMemberId: 'internal-1',
  content: 'Who can follow up with Ada?',
  context: [{ speaker: 'Ben', text: 'I can handle follow-ups.' }],
  fallbackOnly: false,
};

test('automatic group routing uses only a bounded public transcript and reidentifies a candidate by number', async () => {
  const model: ModelDriver = {
    async *stream(input) {
      assert.equal(input.contextSummary, true);
      assert.equal(input.allowToolCalls, false);
      assert.equal(input.tools, undefined);
      assert.equal(input.summaryMaxOutputTokens, 128);
      assert.equal(input.messages.length, 1);
      const message = input.messages[0]!;
      assert.equal(message.role, 'user');
      assert.equal(typeof message.content, 'string');
      const prompt = message.content as string;
      assert.doesNotMatch(prompt, /obsolete-message|room:internal|batch-internal|internal-[12]/);
      assert.ok(Buffer.byteLength(prompt, 'utf8') <= 6000);
      assert.deepEqual(JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1)), {
        candidates: [
          { option: 1, name: 'Ada' },
          { option: 2, name: 'Ben' },
        ],
        history: [
          ...Array.from({ length: 7 }, () => ({ speaker: 'User', text: 'Another public message' })),
          { speaker: 'Ben', text: 'I can handle follow-ups.' },
        ],
        message: 'Who can follow up with Ada?',
      });
      yield { type: 'text-delta', delta: '{"kind":"member","option":2}' };
      yield { type: 'finish', finishReason: 'stop' };
    },
  };
  const input = {
    ...routing,
    context: [
      { text: 'obsolete-message' },
      ...Array.from({ length: 7 }, () => ({ text: 'Another public message' })),
      ...routing.context,
    ],
  };
  assert.deepEqual(await routeTeamGroup(input, new AbortController().signal, async () => model), {
    kind: 'member',
    memberId: 'internal-2',
  });
});

test('automatic group routing supports everyone and falls back without retrying invalid choices', async () => {
  const signal = new AbortController().signal;
  for (const [output, kind] of [
    ['{"kind":"everyone"}', 'everyone'],
    ['{"kind":"member","option":99}', 'fallback'],
    ['{"kind":"everyone","option":1}', 'fallback'],
    ['not JSON', 'fallback'],
  ] as const) {
    let calls = 0;
    const model: ModelDriver = {
      async *stream() {
        calls++;
        yield { type: 'text-delta', delta: output };
        yield { type: 'finish', finishReason: 'stop' };
      },
    };
    assert.deepEqual(await routeTeamGroup(routing, signal, async () => model), { kind });
    assert.equal(calls, 1);
  }
});

test('cancelling while resolving the default model prevents the routing request', async () => {
  const cancellation = new AbortController();
  const resolved = Promise.withResolvers<ModelDriver>();
  const pending = routeTeamGroup(routing, cancellation.signal, () => resolved.promise);
  cancellation.abort();
  let calls = 0;
  resolved.resolve({
    async *stream() {
      calls++;
      yield { type: 'finish', finishReason: 'stop' };
    },
  });
  assert.deepEqual(await pending, { kind: 'fallback' });
  assert.equal(calls, 0);
});
