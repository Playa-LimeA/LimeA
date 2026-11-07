import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reviewAndResolveWrite } from './connection-review.ts';
import type { ConnectionRequest } from '../../shared/contracts/connections.ts';

const input = {
  pluginId: 'connectors.notion',
  installationId: '11111111-1111-4111-8111-111111111111',
  digest: 'a'.repeat(64),
  request: { action: 'resolve-unknown', executionId: 'execution-1' },
} as const satisfies ConnectionRequest;
const saved = {
  executionId: 'execution-1',
  inputJson: '{"method":"POST","path":"/v1/pages","body":{"title":"原始内容"}}',
  createdAt: 1,
};
const view = {
  revision: 1,
  connection: null,
  authorization: null,
  operation: null,
  plugin: { installed: true, active: true, allowed: false, name: 'Notion' },
};

test('only a user-confirmed saved request can resolve an unknown write', async () => {
  for (const mode of ['missing', 'declined', 'invalid-window', 'accepted'] as const) {
    const calls: string[] = [];
    const request = async (next: ConnectionRequest) => {
      calls.push(next.request.action);
      return {
        ...view,
        unknownWrites:
          mode === 'missing' || next.request.action === 'resolve-unknown' ? [] : [saved],
      };
    };
    let confirmations = 0;
    const confirm = async (record: typeof saved) => {
      confirmations++;
      assert.deepEqual(record, saved, 'the native confirmation must display the saved request');
      return mode !== 'declined';
    };
    const revalidate = () => {
      if (mode === 'invalid-window') throw new Error('window-invalid');
    };
    if (mode === 'accepted') {
      const result = await reviewAndResolveWrite(input, request, confirm, revalidate);
      assert.deepEqual(result.unknownWrites, []);
      assert.deepEqual(calls, ['review-unknown', 'resolve-unknown']);
    } else {
      await assert.rejects(reviewAndResolveWrite(input, request, confirm, revalidate));
      assert.deepEqual(calls, ['review-unknown']);
    }
    assert.equal(confirmations, mode === 'missing' ? 0 : 1);
  }
});
