import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ToolApproval } from '../../shared/contracts/approvals.ts';
import { confirmConnectionWriteApproval } from './approval-confirmation.ts';

const record: ToolApproval = {
  request: { type: 'tool-approval-request', approvalId: 'approval-1', toolCallId: 'call-1' },
  response: null,
  sessionId: 'session-1',
  runId: 'run-1',
  executionId: 'execution-1',
  path: 'POST /v1/pages',
  kind: 'connection-write',
  accessMode: 'write',
  inputJson: '{"method":"POST","path":"/v1/pages","body":{"title":"原始内容"}}',
  status: 'pending',
  createdAt: 1,
};

test('写入批准必须显示真实等待请求并通过原生确认，取消或请求变化均不得批准', async () => {
  for (const mode of ['decline', 'expired', 'changed', 'accepted'] as const) {
    let lookups = 0,
      decisions = 0,
      confirmations = 0;
    const lookup = async () => {
      lookups++;
      if (mode === 'expired' && lookups > 1) throw new Error('approval-expired');
      return mode === 'changed' && lookups > 1 ? { ...record, inputJson: '{}' } : record;
    };
    const confirm = async (actual: ToolApproval) => {
      confirmations++;
      assert.deepEqual(actual, record);
      return mode !== 'decline';
    };
    const decide = async () => {
      decisions++;
      return { ...record, status: 'approved' as const };
    };
    const action = confirmConnectionWriteApproval(
      { approvalId: 'approval-1', approved: true },
      lookup,
      confirm,
      () => {},
      decide,
    );
    if (mode === 'accepted') assert.equal((await action).status, 'approved');
    else await assert.rejects(action);
    assert.equal(confirmations, 1);
    assert.equal(decisions, mode === 'accepted' ? 1 : 0);
    assert.equal(lookups, mode === 'decline' ? 1 : 2);
  }
});
