import assert from 'node:assert/strict';
import { createWorkspacePaths } from '../../infrastructure/filesystem/workspace-paths.ts';
import { test } from 'node:test';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import { createToolApprovals } from './tool-approval.ts';
import { createToolPermissions } from './tool-permissions.ts';
import { teamDirectSessionId } from './team-direct-session.ts';
import { createCommandAuthorization } from './command-authorization.ts';
import { ToolStorageError } from '../../harness/tools/dispatcher.ts';
import { CommandError, type ShellSnapshot } from '../../shared/contracts/commands.ts';

function makeStore(options: { mode?: 'request' | 'auto' | 'full'; scopes?: unknown[] } = {}) {
  const mode = options.mode ?? 'auto';
  const scopes = options.scopes ?? [];
  type Approval = {
    approvalId: string;
    path: string;
    inputJson: string;
    status: string;
    kind?: string;
    accessMode?: string;
    automatic?: boolean;
  };
  let approval: Approval | undefined;
  let createApprovalCount = 0;
  const store = {
    async getSession() {
      return { workspaceBoundAt: Date.now(), permissionMode: mode };
    },
    async captureToolPolicy(input: { shellSnapshot?: ShellSnapshot }) {
      return {
        permissionMode: mode,
        ...(input.shellSnapshot ? { shellSnapshot: input.shellSnapshot } : {}),
      };
    },
    async listRunScopes() {
      return scopes;
    },
    async createApproval(input: Omit<Approval, 'status'>) {
      createApprovalCount += 1;
      approval = { ...input, status: input.automatic ? 'approved' : 'pending' };
      return {
        status: approval.status,
        request: { approvalId: input.approvalId },
      };
    },
    async getApproval() {
      return approval;
    },
    async decideApproval(input: { approved: boolean }) {
      if (approval) {
        approval.status = input.approved ? 'approved' : 'denied';
        if (input.approved && !approval.automatic)
          scopes.push({
            kind: approval.kind,
            path: approval.path,
            accessMode: approval.accessMode,
          });
      }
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

test('请求审批档位确认连接写入，拒绝会阻止执行', async () => {
  for (const approved of [true, false]) {
    const fake = makeStore({ mode: 'request' });
    const permissions = createToolPermissions(fake.store, createWorkspacePaths());
    const request = {
      method: 'PATCH',
      path: '/v1/pages/11111111-1111-4111-8111-111111111111',
      body: { properties: { title: '测试内容' } },
    };
    const task = permissions.authorizeConnectionWrite(
      run,
      {
        ...execution,
        name: 'plugin_3540bc67aaf4a7ad_request_write',
        input: request,
      } as ToolExecution,
      new AbortController().signal,
      async () => {
        assert.equal(fake.approval?.kind, 'connection-write');
        assert.equal(fake.approval?.path, 'PATCH /v1/pages/11111111-1111-4111-8111-111111111111');
        assert.equal(fake.approval?.inputJson, JSON.stringify(request));
        assert.equal(fake.approval?.automatic, false);
        await permissions.decide({ approvalId: fake.approval!.approvalId, approved });
      },
    );
    if (approved) await task;
    else await assert.rejects(task, /connection-write-denied/);
    assert.equal(fake.createApprovalCount, 1);
  }
});

test('自动审批与完全访问直接批准有效操作，错误请求在审批前拒绝', async () => {
  for (const mode of ['auto', 'full'] as const) {
    const fake = makeStore({ mode });
    const permissions = createToolPermissions(fake.store, createWorkspacePaths());
    await permissions.authorizeConnectionWrite(
      { ...run, permissionMode: mode },
      {
        ...execution,
        name: 'plugin_3540bc67aaf4a7ad_append_blocks',
        input: {
          blockId: '11111111-1111-4111-8111-111111111111',
          children: [{ paragraph: { rich_text: [] } }],
        },
      } as ToolExecution,
      new AbortController().signal,
      async () => assert.fail('不应出现审批'),
    );
    assert.equal(fake.approval?.automatic, true);
    assert.equal(
      fake.approval?.path,
      'PATCH /v1/blocks/11111111-1111-4111-8111-111111111111/children',
    );
    const before = fake.createApprovalCount;
    await assert.rejects(
      permissions.authorizeConnectionWrite(
        run,
        {
          ...execution,
          name: 'plugin_3540bc67aaf4a7ad_request_write',
          input: {
            method: 'POST',
            path: '/v1/blocks/11111111-1111-4111-8111-111111111111/children',
            body: { children: [] },
          },
        } as ToolExecution,
        new AbortController().signal,
        async () => assert.fail('无效请求不应审批'),
      ),
      /connection-invalid-write/,
    );
    assert.equal(fake.createApprovalCount, before);
  }
});

test('策略读取与保存失败沿用内置工具、插件写入和尽力留痕各自的错误契约', async () => {
  const fake = makeStore();
  const permissions = createToolPermissions(fake.store, createWorkspacePaths());
  const plugin: ToolExecution = { ...execution, name: 'plugin_3540bc67aaf4a7ad_request_write' };
  const signal = new AbortController().signal;
  const unexpectedPrompt = async () => assert.fail('捕获失败不得进入审批');
  const originalRead = fake.store.getSession;
  const fault = new Error('storage unavailable');
  for (const stage of ['read', 'save'] as const) {
    if (stage === 'read')
      fake.store.getSession = async () => {
        throw fault;
      };
    else {
      fake.store.getSession = originalRead;
      fake.store.captureToolPolicy = async () => {
        throw fault;
      };
    }
    await assert.rejects(
      permissions.authorize(run, execution, signal, unexpectedPrompt),
      (error) => (stage === 'read' ? error === fault : error instanceof ToolStorageError),
    );
    await assert.rejects(
      permissions.authorizePluginWrite(run, plugin, signal, unexpectedPrompt),
      ToolStorageError,
    );
    await permissions.capturePluginPolicy(run, plugin);
  }
  fake.store.captureToolPolicy = async () => null;
  await assert.rejects(permissions.authorize(run, execution, signal, unexpectedPrompt), {
    code: 'COMMAND_POLICY_CHANGED',
  });
  await assert.rejects(permissions.authorizePluginWrite(run, plugin, signal, unexpectedPrompt), {
    code: 'connection-write-denied',
  });
  await permissions.capturePluginPolicy(run, plugin);
  assert.equal(fake.createApprovalCount, 0);
});

test('命令必须取得已保存的解释器快照，缺失时在授权和启动之前报不可用', async () => {
  const fake = makeStore();
  const shell: ShellSnapshot = {
    id: 'test',
    name: 'fixture',
    dialect: 'pwsh',
    version: '1',
    file: process.execPath,
    args: [],
    platform: 'win32',
  };
  const owner = { ...run, shellSnapshot: shell };
  const call: ToolExecution = { ...execution, name: 'shell', input: { command: 'echo fixture' } };
  const scope = { workspaceRoot: process.cwd(), signal: new AbortController().signal };
  const unexpected = async () => assert.fail('缺少快照不能请求审批');
  const incomplete = { executionId: call.executionId, permissionMode: 'auto' as const };
  fake.store.captureToolPolicy = async (candidate) => {
    assert.equal(candidate.shellSnapshot, shell);
    return incomplete;
  };
  await assert.rejects(
    createToolPermissions(fake.store, createWorkspacePaths()).authorize(
      owner,
      call,
      scope.signal,
      unexpected,
    ),
    { code: 'SHELL_UNAVAILABLE' },
  );
  const commands = createCommandAuthorization(fake.store);
  await assert.rejects(
    // @ts-expect-error 旧调用方绕开类型检查时，也须得到同一个业务错误。
    commands.authorize(owner, call.input, scope, incomplete, unexpected),
    { code: 'SHELL_UNAVAILABLE' },
  );
  assert.equal(fake.createApprovalCount, 0);
});

test('仅有浏览器授权不改变命令沙箱范围，也不禁止后台命令', async () => {
  const fake = makeStore({
    scopes: [{ kind: 'browser', path: 'https://example.test', accessMode: 'write' }],
  });
  const shell = {
    id: 'pwsh',
    name: 'PowerShell',
    dialect: 'pwsh',
    version: '7.4',
    file: 'pwsh.exe',
    args: [],
  } as ShellSnapshot;
  const permissions = createToolPermissions(
    fake.store,
    createWorkspacePaths(),
    undefined,
    async () => shell,
  );
  const result = await permissions.authorize(
    { ...run, workspaceRoot: process.cwd(), shellSnapshot: shell },
    {
      ...execution,
      name: 'shell',
      input: { command: 'echo fixture', run_in_background: true },
    } as ToolExecution,
    new AbortController().signal,
    async () => assert.fail('automatic command should not prompt'),
  );
  assert.equal(result.hasTemporaryGrants, false);
  assert.deepEqual(result.readPaths, []);
  assert.deepEqual(result.writePaths, []);
  assert.deepEqual(result.domains, []);
});

test('受限档位声明域名而平台代理不可用时，在请求授权前报错', async () => {
  const fake = makeStore();
  const shell = {
    id: 'bash',
    name: 'Bash',
    dialect: 'bash',
    version: '5.2',
    file: '/bin/bash',
    args: ['-c'],
  } as ShellSnapshot;
  const needs: unknown[] = [];
  const permissions = createToolPermissions(
    fake.store,
    createWorkspacePaths(),
    (_mode, request) => {
      needs.push(request);
      if (request?.domains)
        throw Object.assign(new Error('需要 socat'), { code: 'DOMAIN_SCOPE_UNSUPPORTED' });
    },
    async () => shell,
  );
  await assert.rejects(
    permissions.authorize(
      { ...run, workspaceRoot: process.cwd(), shellSnapshot: shell },
      {
        ...execution,
        name: 'shell',
        input: { command: 'curl https://example.test', access: { domains: ['example.test'] } },
      } as ToolExecution,
      new AbortController().signal,
      async () => assert.fail('不应出卡'),
    ),
    { code: 'DOMAIN_SCOPE_UNSUPPORTED' },
  );
  assert.equal(fake.createApprovalCount, 0);
  assert.deepEqual(needs.at(-1), { domains: true });
});

test('新站点在自动审批档仍请求一次本运行域名授权', async () => {
  const fake = makeStore();
  const permissions = createToolPermissions(fake.store, createWorkspacePaths());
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
  const permissions = createToolPermissions(fake.store, createWorkspacePaths());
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
  const permissions = createToolPermissions(fake.store, createWorkspacePaths());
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
    createWorkspacePaths(),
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
  const permissions = createToolPermissions(
    fake.store,
    createWorkspacePaths(),
    undefined,
    async () => {
      throw new CommandError('shell-missing');
    },
  );
  const messages = await permissions.modelContext(run);
  assert.equal(messages.length, 2);
  assert.match(String(messages[0]?.content), /Current device time is \d{4}-\d{2}-\d{2}/);
  assert.match(String(messages[1]?.content), /Commands are currently unavailable/);
});

test('Skill 不需要审批并直接返回基础 scope', async () => {
  const fake = makeStore({ mode: 'request' });
  const permissions = createToolPermissions(fake.store, createWorkspacePaths());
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
  const permissions = createToolPermissions(fake.store, createWorkspacePaths());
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
  const permissions = createToolPermissions(fake.store, createWorkspacePaths());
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
  const permissions = createToolPermissions(
    fake.store,
    createWorkspacePaths(),
    undefined,
    async () => {
      shellReads++;
      throw new Error('Chat 不应读取命令环境');
    },
  );
  const messages = await permissions.modelContext({ ...run, conversationMode: 'chat' });
  assert.equal(messages.length, 1);
  assert.equal(shellReads, 0);
});

for (const mode of ['request', 'auto', 'full'] as const) {
  test(`浏览器 ${mode} 档：站点读取授权不等于网页交互授权`, async () => {
    const fake = makeStore({
      mode,
      scopes: [{ kind: 'browser', path: 'https://example.test', accessMode: 'read' }],
    });
    const permissions = createToolPermissions(
      fake.store,
      createWorkspacePaths(),
      undefined,
      undefined,
      undefined,
      async () => ['https://example.test'],
    );
    const read = await permissions.authorize(
      run,
      { ...execution, name: 'BrowserRead', input: { pageId: 'page-A' } },
      new AbortController().signal,
      async () => assert.fail('read grant already exists'),
    );
    assert.deepEqual(read.browserOrigins, ['https://example.test']);
    assert.equal(read.browserInteractive, false);
    let prompts = 0;
    const act = await permissions.authorize(
      run,
      {
        ...execution,
        name: 'BrowserAct',
        input: { pageId: 'page-A', observationId: 'snapshot', ref: 'e1', action: 'click' },
      },
      new AbortController().signal,
      async () => {
        prompts++;
        await permissions.decide({ approvalId: fake.approval!.approvalId, approved: true });
      },
    );
    assert.equal(prompts, mode === 'full' ? 0 : 1);
    assert.equal(act.browserInteractive, true);
    assert.equal(act.fullAccess, mode === 'full' ? true : undefined);
    await permissions.authorize(
      run,
      {
        ...execution,
        executionId: 'execution-2',
        name: 'BrowserAct',
        input: { pageId: 'page-A', observationId: 'new-snapshot', ref: 'e2', action: 'click' },
      },
      new AbortController().signal,
      async () => {
        prompts++;
        await permissions.decide({ approvalId: fake.approval!.approvalId, approved: true });
      },
    );
    assert.equal(prompts, mode === 'request' ? 2 : mode === 'auto' ? 1 : 0);
  });
}

for (const mode of ['request', 'auto'] as const) {
  test(`浏览器 ${mode} 档：普通抓取与登录态访问授权双向隔离`, async () => {
    for (const browserFirst of [false, true]) {
      const fake = makeStore({ mode });
      const permissions = createToolPermissions(
        fake.store,
        createWorkspacePaths(),
        undefined,
        undefined,
        undefined,
        async () => ['https://example.test'],
      );
      const browser = {
        ...execution,
        name: 'BrowserRead',
        input: { pageId: 'page-A' },
      } as ToolExecution;
      const approvedKinds: string[] = [];
      for (const tool of browserFirst ? [browser, execution] : [execution, browser]) {
        const result = await permissions.authorize(
          run,
          tool,
          new AbortController().signal,
          async () => {
            approvedKinds.push(fake.approval!.kind!);
            await permissions.decide({ approvalId: fake.approval!.approvalId, approved: true });
          },
        );
        if (tool.name === 'BrowserRead')
          assert.deepEqual(result.browserOrigins, ['https://example.test']);
      }
      assert.deepEqual(approvedKinds, browserFirst ? ['browser', 'domain'] : ['domain', 'browser']);
    }
  });
}

test('cross-frame actions require write grants for every affected origin', async () => {
  const origins = ['https://parent.test', 'https://frame.test'];
  const fake = makeStore({
    mode: 'auto',
    scopes: origins.map((path) => ({ kind: 'browser', path, accessMode: 'read' })),
  });
  const permissions = createToolPermissions(
    fake.store,
    createWorkspacePaths(),
    undefined,
    undefined,
    undefined,
    async () => origins,
  );
  const prompted: string[] = [];
  const scope = await permissions.authorize(
    run,
    {
      ...execution,
      name: 'BrowserAct',
      input: {
        action: 'drag',
        pageId: 'page',
        observationId: 'snapshot',
        ref: 'source',
        toRef: 'target',
      },
    },
    new AbortController().signal,
    async () => {
      assert.equal(fake.approval?.accessMode, 'write');
      prompted.push(fake.approval!.path);
      await permissions.decide({ approvalId: fake.approval!.approvalId, approved: true });
    },
  );
  assert.deepEqual(prompted, origins);
  assert.equal(scope.browserInteractive, true);
});

for (const action of ['deny', 'abort', 'already-aborted'] as const) {
  test(`浏览器审批 ${action} 返回浏览器专用错误，不冒充文件错误`, async () => {
    const fake = makeStore({ mode: 'request' });
    const permissions = createToolPermissions(
      fake.store,
      createWorkspacePaths(),
      undefined,
      undefined,
      undefined,
      async () => ['https://example.test'],
    );
    const controller = new AbortController();
    if (action === 'already-aborted') controller.abort();
    await assert.rejects(
      permissions.authorize(
        run,
        {
          ...execution,
          name: 'BrowserRead',
          input: { pageId: 'page-A' },
        },
        controller.signal,
        async () => {
          if (action === 'deny')
            await permissions.decide({ approvalId: fake.approval!.approvalId, approved: false });
          else controller.abort();
        },
      ),
      { code: action === 'deny' ? 'browser-approval-denied' : 'browser-approval-cancelled' },
    );
  });
}

test('团队私聊写工具即使在自动与完全访问档位也强制人工审批', async () => {
  for (const mode of ['auto', 'full'] as const) {
    const fake = makeStore({ mode });
    const permissions = createToolPermissions(fake.store, createWorkspacePaths());
    const teamRun = {
      ...run,
      sessionId: teamDirectSessionId('member-a'),
      permissionMode: mode,
    } as RunRecord;
    let prompted = false;
    await permissions.authorizeConnectionWrite(
      teamRun,
      {
        ...execution,
        name: 'plugin_3540bc67aaf4a7ad_create_page',
        input: { body: { parent: { page_id: '11111111-1111-4111-8111-111111111111' } } },
      } as ToolExecution,
      new AbortController().signal,
      async () => {
        prompted = true;
        assert.equal(fake.approval?.automatic, false);
        await permissions.decide({ approvalId: fake.approval!.approvalId, approved: true });
      },
    );
    assert.equal(prompted, true);
  }
});

test('群授权在等待可信点击时撤销，原审批退出等待且无法迟到批准', async () => {
  const { store } = makeStore();
  let approvalId = '';
  const sessionId = 'team-group:example';
  const approvals = createToolApprovals({
    ...store,
    async createApproval(input) {
      const approval = await store.createApproval(input);
      approvalId = approval.request.approvalId;
      return { ...approval, sessionId };
    },
    async isTeamGroupPluginExecutionActive() {
      return false;
    },
  });
  const deadline = new AbortController();
  const timeout = setTimeout(() => deadline.abort(), 3_000);
  try {
    await assert.rejects(
      approvals.approve(execution, deadline.signal, async () => {}, {
        path: 'POST /gmail/v1/users/me/messages/send',
        automatic: false,
        kind: 'connection-write',
        accessMode: 'write',
      }),
      { code: 'connection-write-denied' },
    );
    await assert.rejects(approvals.decide({ approvalId, approved: true }), {
      code: 'approval-expired',
    });
  } finally {
    clearTimeout(timeout);
  }
});

test('每次审批等待各自挂起并结束，一次授权里的多张卡和执行阶段补充授权都成对', async () => {
  const fake = makeStore({ mode: 'request' });
  let held = 0;
  let total = 0;
  const permissions = createToolPermissions(
    fake.store,
    createWorkspacePaths(),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    async (runId) => {
      assert.equal(runId, 'run-1');
      held++;
      total++;
      return async () => {
        held--;
      };
    },
  );
  for (let i = 0; i < 2; i++)
    await permissions.authorizeConnectionWrite(
      run,
      {
        ...execution,
        name: 'plugin_3540bc67aaf4a7ad_append_blocks',
        input: {
          blockId: '11111111-1111-4111-8111-111111111111',
          children: [{ paragraph: { rich_text: [] } }],
        },
      } as ToolExecution,
      new AbortController().signal,
      async () => {
        // 决定在挂起之后到达，与用户点击审批卡一致。
        setImmediate(
          () => void permissions.decide({ approvalId: fake.approval!.approvalId, approved: true }),
        );
      },
    );
  assert.equal(total, 2);
  assert.equal(held, 0);
});
