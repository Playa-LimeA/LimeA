import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import { createToolPermissions } from './tool-permissions.ts';

function makeStore(options: { mode?: 'request' | 'auto' | 'full'; scopes?: unknown[] } = {}) {
  const mode = options.mode ?? 'auto';
  const scopes = options.scopes ?? [];
  let approval: { approvalId: string; path: string; inputJson: string; status: string } | undefined;
  let createApprovalCount = 0;
  const store = {
    async getSession() {
      return { workspaceBoundAt: Date.now(), permissionMode: mode };
    },
    async captureToolPolicy() {
      return { permissionMode: mode };
    },
    async listRunScopes() {
      return scopes;
    },
    async createApproval(input: { approvalId: string; path: string; inputJson: string }) {
      createApprovalCount += 1;
      approval = { ...input, status: 'pending' };
      return {
        status: 'pending',
        request: { approvalId: input.approvalId },
      };
    },
    async getApproval() {
      return approval;
    },
    async decideApproval(input: { approved: boolean }) {
      if (approval) approval.status = input.approved ? 'approved' : 'denied';
      return approval;
    },
  } as unknown as ConversationStore;
  return {
    store,
    get createApprovalCount() {
      return createApprovalCount;
    },
    get approval() {
      return approval;
    },
  };
}

const run = {
  runId: 'run-1',
  sessionId: 'session-1',
  workspaceRoot: 'C:\\workspace',
  permissionMode: 'auto',
} as RunRecord;

const execution = {
  executionId: 'execution-1',
  runId: 'run-1',
  name: 'WebFetch',
  input: { url: 'https://example.test/article' },
} as ToolExecution;

test('新站点在自动审批档仍请求一次本运行域名授权', async () => {
  const fake = makeStore();
  const permissions = createToolPermissions(fake.store);
  const result = await permissions.authorize(
    run,
    execution,
    new AbortController().signal,
    async () => {
      const approvalId = fake.approval?.approvalId;
      assert.ok(approvalId);
      await permissions.decide({ approvalId, approved: true });
    },
  );
  assert.equal(fake.createApprovalCount, 1);
  assert.equal(fake.approval?.path, 'https://example.test');
  assert.equal(result.approvedWebOrigin, 'https://example.test');
});

test('已授权站点在本运行内不重复弹出审批', async () => {
  const fake = makeStore({
    scopes: [{ path: 'https://example.test', kind: 'domain', accessMode: 'read' }],
  });
  const permissions = createToolPermissions(fake.store);
  const result = await permissions.authorize(
    run,
    execution,
    new AbortController().signal,
    async () => assert.fail('existing domain grant should not prompt'),
  );
  assert.equal(fake.createApprovalCount, 0);
  assert.equal(result.approvedWebOrigin, 'https://example.test');
});

test('完全访问档不弹站点审批并传递完整网络权限', async () => {
  const fake = makeStore({ mode: 'full' });
  const permissions = createToolPermissions(fake.store);
  const result = await permissions.authorize(
    run,
    execution,
    new AbortController().signal,
    async () => assert.fail('full access should not prompt'),
  );
  assert.equal(fake.createApprovalCount, 0);
  assert.equal(result.approvedWebOrigin, 'https://example.test');
  assert.equal(result.fullAccess, true);
});
