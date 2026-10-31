import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import { createToolPermissions } from './tool-permissions.ts';
import { CommandError, type ShellSnapshot } from '../../shared/contracts/commands.ts';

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

test('模型上下文始终注入设备时间并携带当前命令环境', async () => {
  const fake = makeStore();
  const permissions = createToolPermissions(
    fake.store,
    undefined,
    async () =>
      ({
        name: 'PowerShell',
        dialect: 'pwsh',
        version: '7.4',
        file: 'pwsh.exe',
      }) as ShellSnapshot,
  );
  const messages = await permissions.modelContext(run);
  assert.equal(messages.length, 2);
  assert.match(String(messages[0]?.content), /Runtime notice \(not from the user\)/);
  assert.match(String(messages[0]?.content), /Current device time is \d{4}-\d{2}-\d{2}/);
  assert.match(String(messages[1]?.content), /Current command environment/);
});

test('命令环境不可用时仍注入设备时间', async () => {
  const fake = makeStore();
  const permissions = createToolPermissions(fake.store, undefined, async () => {
    throw new CommandError('shell-missing');
  });
  const messages = await permissions.modelContext(run);
  assert.equal(messages.length, 2);
  assert.match(String(messages[0]?.content), /Current device time is \d{4}-\d{2}-\d{2}/);
  assert.match(String(messages[1]?.content), /Commands are currently unavailable/);
});

test('Skill 不需要审批并直接返回基础 scope', async () => {
  const fake = makeStore({ mode: 'request' });
  const permissions = createToolPermissions(fake.store);
  const result = await permissions.authorize(
    run,
    { ...execution, name: 'Skill', input: { name: 'skill-creator' } } as ToolExecution,
    new AbortController().signal,
    async () => assert.fail('Skill must not request approval'),
  );
  assert.equal(fake.createApprovalCount, 0);
  assert.equal(result.workspaceRoot, run.workspaceRoot);
});

test('Todo 只写会话状态：不写审批行，但作用域要带 sessionId', async () => {
  const fake = makeStore();
  const permissions = createToolPermissions(fake.store);
  const result = await permissions.authorize(
    run,
    {
      executionId: 'execution-todo',
      runId: 'run-1',
      name: 'Todo',
      input: { items: [{ content: '一条待办', status: 'pending' }] },
    } as ToolExecution,
    new AbortController().signal,
    async () => assert.fail('Todo 不应该弹审批'),
  );

  assert.equal(fake.createApprovalCount, 0);
  // 工具要靠它决定写哪个会话；漏了就会抛 todo-session-missing。
  assert.equal(result.sessionId, 'session-1');
});

test('Automation 只写定时任务定义：不写审批行，作用域要带 sessionId', async () => {
  const fake = makeStore();
  const permissions = createToolPermissions(fake.store);
  const result = await permissions.authorize(
    run,
    {
      executionId: 'execution-automation',
      runId: 'run-1',
      name: 'Automation',
      input: { action: 'list' },
    } as ToolExecution,
    new AbortController().signal,
    async () => assert.fail('Automation 不应该弹审批'),
  );

  assert.equal(fake.createApprovalCount, 0);
  // 创建定时任务要绑定当前会话的工作区与权限档位。
  assert.equal(result.sessionId, 'session-1');
});

test('Chat 保留时间上下文但不解析或注入命令环境', async () => {
  const fake = makeStore();
  let shellReads = 0;
  const permissions = createToolPermissions(fake.store, undefined, async () => {
    shellReads++;
    throw new Error('Chat 不应读取命令环境');
  });
  const messages = await permissions.modelContext({ ...run, conversationMode: 'chat' });
  assert.equal(messages.length, 1);
  assert.equal(shellReads, 0);
});
