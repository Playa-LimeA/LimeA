import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ToolApproval } from '../../shared/contracts/approvals.ts';
import { assertSamePendingApproval } from './approval-confirmation.ts';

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

test('聊天卡片只能批准仍在等待的同一项请求', () => {
  assert.doesNotThrow(() => assertSamePendingApproval(record, { ...record }));
  for (const patch of [
    { status: 'denied' as const },
    { inputJson: '{}' },
    { executionId: 'other' },
    { runId: 'other' },
    { sessionId: 'other' },
    { path: 'wrong' },
    { kind: 'file' as const },
    { request: { ...record.request, approvalId: 'other' } },
  ]) {
    assert.throws(
      () => assertSamePendingApproval(record, { ...record, ...patch }),
      /approval-expired/,
    );
  }
});
