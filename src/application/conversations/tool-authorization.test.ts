import assert from 'node:assert/strict';
import { createWorkspacePaths } from '../../infrastructure/filesystem/workspace-paths.ts';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { z } from 'zod';
import { dispatchTool } from '../../harness/tools/dispatcher.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import type { ToolExecution } from '../../harness/ports/tool-store.ts';
import type { ChatMessagePart } from '../../shared/contracts/chat.ts';
import type { PermissionMode } from '../../shared/contracts/workspaces.ts';
import type { ShellSnapshot } from '../../shared/contracts/commands.ts';
import type { ToolApproval } from '../../shared/contracts/approvals.ts';
import type { ToolInput, ToolName } from '../../shared/contracts/tools/tool.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import { createToolPermissions } from './tool-permissions.ts';

const shell: ShellSnapshot = {
  id: 'test',
  dialect: 'pwsh',
  name: 'Test Shell',
  version: '1',
  platform: 'win32',
  file: process.execPath,
  args: [],
};
const fetchInput = { url: 'https://example.test/page' };
const noPrompt = async () => assert.fail('不应出现待批通知');

async function fixture(t: TestContext, mode: PermissionMode = 'request') {
  const dir = await mkdtemp(join(tmpdir(), 'limea-authorization-'));
  const root = join(await realpath(dir), 'workspace');
  await mkdir(root);
  const db = await openDatabase({
    databasePath: join(dir, 'state.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  t.after(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const store = { ...db.store } as unknown as ConversationStore;
  const workspace = await store.registerWorkspace({
    workspaceId: 'workspace',
    root,
    kind: 'project',
    selected: true,
  });
  const begin = (id: string, level: PermissionMode) =>
    store.beginRun({
      runId: id,
      sessionId: 'session-' + id,
      createSession: true,
      workspaceId: workspace.workspaceId,
      workspaceRoot: root,
      shellSnapshot: shell,
      permissionMode: level,
      requestKey: id,
      inputMessageId: id + '-in',
      outputMessageId: id + '-out',
      content: '核对授权',
    });
  const run = await begin('run', mode);
  const permissions = createToolPermissions(
    store,
    createWorkspacePaths(),
    undefined,
    async () => shell,
    undefined,
    async () => ['https://signed-in.test'],
  );
  const signal = new AbortController().signal;
  const messages = new Map<string, ChatMessagePart[]>();
  async function record(name: ToolName, owner = run) {
    const parts = messages.get(owner.runId) ?? [];
    messages.set(owner.runId, parts);
    const ordinal = parts.length,
      id = owner.runId + '-tool-' + ordinal;
    parts.push({
      kind: 'tool',
      partId: id,
      ordinal,
      text: '',
      state: 'streaming',
      startedAt: 1,
      endedAt: null,
      tool: {
        name,
        executionId: id,
        stepId: id,
        callId: id,
        status: 'input-streaming',
        inputText: '',
        startedAt: null,
        finishedAt: null,
      },
    });
    await store.beginModelStep({ runId: owner.runId, stepId: id, ordinal });
    const value = await store.beginTool({
      name,
      executionId: id,
      runId: owner.runId,
      stepId: id,
      callId: id,
      messageId: owner.outputMessageId,
      partId: id,
      ordinal,
      revision: ordinal + 1,
      parts,
    });
    await store.finishModelStep(id);
    return value;
  }
  async function queued(name: ToolName, input: ToolInput, owner = run) {
    const value = await record(name, owner);
    return store.queueTool({ executionId: value.executionId, input });
  }
  function pending(owner = run) {
    const rows = db.store.listApprovals(owner.sessionId);
    assert.equal(rows.length, 1);
    return rows[0]!;
  }
  const calls = { authorize: 0, claim: 0, execute: 0 };
  const claim = store.claimTool;
  store.claimTool = async (id) => {
    calls.claim++;
    return claim(id);
  };
  function dispatch(
    value: ToolExecution,
    input: unknown,
    onPending: () => Promise<void>,
    toolSignal = signal,
  ) {
    return dispatchTool({
      record: value,
      input,
      store,
      workspaceRoot: root,
      signal: toolSignal,
      publish: () => {},
      authorize: (r, s, notify) => {
        calls.authorize++;
        return permissions.authorize(run, r, s, async () => {
          await notify();
          await onPending();
        });
      },
      definition: {
        name: value.name,
        inputSchema: z.unknown(),
        description: '仅核对授权边界',
        async execute() {
          calls.execute++;
          throw new Error('unexpected-execution');
        },
      },
    });
  }
  return {
    root,
    dir,
    db,
    store,
    run,
    begin,
    permissions,
    signal,
    record,
    queued,
    dispatch,
    calls,
    pending,
  };
}

test('免审批工具不读取策略；直接授权和真实调度保留各自的取消顺序', async (t) => {
  const f = await fixture(t);
  f.store.getSession = async () => assert.fail('免审批工具不得读取会话策略');
  f.store.captureToolPolicy = async () => assert.fail('免审批工具不得捕获策略');
  f.store.createApproval = async () => assert.fail('免审批工具不得创建审批');
  const value = await f.record('Read');
  for (const name of [
    'Ask',
    'PopQuiz',
    'job',
    'Skill',
    'Todo',
    'ContextArchive',
    'Automation',
  ] as const)
    assert.deepEqual(
      await f.permissions.authorize(
        f.run,
        { ...value, name, input: {} as ToolInput },
        f.signal,
        noPrompt,
      ),
      { workspaceRoot: f.root, sessionId: f.run.sessionId, signal: f.signal },
    );
  const aborted = AbortSignal.abort();
  for (const [name, code] of [
    ['BrowserAct', 'browser-approval-cancelled'],
    ['PopQuiz', 'ask-cancelled'],
    ['Glob', 'search-cancelled'],
    ['WebFetch', 'read-cancelled'],
  ] as const)
    await assert.rejects(f.permissions.authorize(f.run, { ...value, name }, aborted, noPrompt), {
      code,
    });
  await assert.rejects(
    f.permissions.authorize(
      f.run,
      { ...value, name: 'plugin_3540bc67aaf4a7ad_request_write', input: {} as ToolInput },
      f.signal,
      noPrompt,
    ),
    { code: 'read-invalid-input' },
  );
  assert.equal((await f.dispatch(value, {}, noPrompt, aborted)).errorCode, 'read-invalid-input');
  assert.equal(
    (await f.dispatch(await f.record('WebFetch'), fetchInput, noPrompt, aborted)).status,
    'queued',
  );
  assert.deepEqual(f.calls, { authorize: 0, claim: 0, execute: 0 });
});

test('会话读取与首次捕获之间变档，授权停止；已捕获的同一执行仍使用旧档', async (t) => {
  const f = await fixture(t);
  const capture = f.store.captureToolPolicy;
  f.store.captureToolPolicy = async (input) => {
    await f.store.setPermission({ sessionId: f.run.sessionId, mode: 'full' });
    return capture(input);
  };
  const race = await f.dispatch(await f.record('WebFetch'), fetchInput, noPrompt);
  assert.equal(race.errorCode, 'COMMAND_POLICY_CHANGED');
  assert.deepEqual(f.calls, { authorize: 1, claim: 0, execute: 0 });
  assert.deepEqual(f.db.store.listApprovals(f.run.sessionId), []);
  f.store.captureToolPolicy = capture;
  const existing = await f.queued('WebFetch', fetchInput);
  assert.equal(
    (await f.permissions.authorize(f.run, existing, f.signal, noPrompt)).fullAccess,
    true,
  );
  await f.store.setPermission({ sessionId: f.run.sessionId, mode: 'request' });
  assert.equal(
    (await f.permissions.authorize(f.run, existing, f.signal, noPrompt)).fullAccess,
    true,
  );
  const fresh = await f.queued('WebFetch', fetchInput);
  const scoped = await f.permissions.authorize(f.run, fresh, f.signal, async () => {
    const approval = f.pending();
    await f.store.setPermission({ sessionId: f.run.sessionId, mode: 'full' });
    await f.permissions.decide({ approvalId: approval.request.approvalId, approved: true });
  });
  assert.equal(scoped.permissionMode, 'request');
  const later = await f.queued('WebFetch', fetchInput);
  assert.equal((await f.permissions.authorize(f.run, later, f.signal, noPrompt)).fullAccess, true);
});

for (const scenario of ['提交前失败', '丢回执后重试', '丢回执后取消'] as const)
  test('待批决定' + scenario + '按持久状态收尾', async (t) => {
    const f = await fixture(t);
    const controller = new AbortController();
    const reached = Promise.withResolvers<void>();
    const value = await f.record('WebFetch');
    const task = f.dispatch(value, fetchInput, async () => reached.resolve(), controller.signal);
    await reached.promise;
    const row = f.pending(),
      id = row.request.approvalId;
    const decide = f.store.decideApproval;
    f.store.decideApproval = async (input) => {
      if (scenario !== '提交前失败') await decide(input);
      throw new Error('injected');
    };
    const choice = { approvalId: id, approved: scenario === '丢回执后取消' };
    await assert.rejects(f.permissions.decide(choice), /injected/);
    assert.equal(
      f.db.store.getApproval(id)?.status,
      scenario === '提交前失败' ? 'pending' : choice.approved ? 'approved' : 'denied',
    );
    assert.equal((await f.store.getToolExecution(value.executionId))?.status, 'queued');
    f.store.decideApproval = decide;
    if (scenario !== '提交前失败')
      await assert.rejects(
        f.permissions.decide({ ...choice, approved: !choice.approved }),
        /不同决定/,
      );
    if (scenario === '丢回执后取消') controller.abort();
    else await f.permissions.decide(choice);
    assert.equal(
      (await task).errorCode,
      scenario === '丢回执后取消' ? 'web-fetch-cancelled' : 'web-fetch-approval-denied',
    );
    assert.deepEqual(f.calls, { authorize: 1, claim: 0, execute: 0 });
    await assert.rejects(f.permissions.decide(choice), { code: 'approval-expired' });
  });

test('待批取消后运行收尾使行过期，迟到决定不能启动工具', async (t) => {
  const f = await fixture(t);
  const controller = new AbortController();
  let row: ToolApproval | undefined;
  const result = await f.dispatch(
    await f.record('WebFetch'),
    fetchInput,
    async () => {
      row = f.pending();
      controller.abort();
    },
    controller.signal,
  );
  assert.equal(result.errorCode, 'web-fetch-cancelled');
  const id = row!.request.approvalId;
  const message = (await f.store.getMessage(f.run.outputMessageId))!;
  await f.store.finishRun({
    runId: f.run.runId,
    status: 'cancelled',
    revision: message.revision + 1,
    parts: message.parts.map((part) => ({ ...part, state: 'cancelled', endedAt: Date.now() })),
  });
  assert.equal(f.db.store.getApproval(id)?.status, 'expired');
  await assert.rejects(f.permissions.decide({ approvalId: id, approved: true }), {
    code: 'approval-expired',
  });
  assert.deepEqual(f.calls, { authorize: 1, claim: 0, execute: 0 });
});

for (const field of ['path', 'inputJson'] as const)
  test('自动批准也读回核对 ' + field, async (t) => {
    const f = await fixture(t, 'auto');
    const get = f.store.getApproval;
    f.store.getApproval = async (id) => {
      const row = await get(id);
      assert.ok(row);
      assert.equal(row.status, 'approved');
      return { ...row, [field]: 'changed' };
    };
    const result = await f.dispatch(
      await f.record('Write'),
      { file_path: join(f.root, 'file'), content: 'untouched' },
      noPrompt,
    );
    assert.equal(result.errorCode, 'file-write-approval-denied');
    assert.deepEqual(f.calls, { authorize: 1, claim: 0, execute: 0 });
  });

test('外部文件写缓存区分运行和读写键；从完全访问降档仍沿用同一路径', async (t) => {
  const f = await fixture(t, 'full');
  const file = join(f.dir, 'outside');
  await writeFile(file, 'unchanged');
  const input = { file_path: file, content: 'data' };
  const first = await f.queued('Write', input);
  assert.equal(
    (await f.permissions.authorize(f.run, first, f.signal, noPrompt)).approvedFile,
    file,
  );
  await f.store.setPermission({ sessionId: f.run.sessionId, mode: 'request' });
  const cached = await f.queued('Write', input);
  const scoped = await f.permissions.authorize(f.run, cached, f.signal, noPrompt);
  assert.deepEqual(scoped.allowedFiles, [file]);
  assert.equal(scoped.fullAccess, undefined);
  assert.deepEqual(f.db.store.listRunScopes(f.run.runId), []);
  const deny = async () => {
    await f.permissions.decide({ approvalId: f.pending().request.approvalId, approved: false });
  };
  await assert.rejects(
    f.permissions.authorize(f.run, await f.queued('Read', { file_path: file }), f.signal, deny),
    { code: 'read-approval-denied' },
  );
  for (const value of [join(f.root, 'inside'), join(f.dir, 'sibling')])
    await assert.rejects(
      f.permissions.authorize(
        f.run,
        await f.queued('Write', { ...input, file_path: value }),
        f.signal,
        deny,
      ),
      { code: 'file-write-approval-denied' },
    );
  const other = await f.begin('second', 'request');
  await assert.rejects(
    f.permissions.authorize(other, await f.queued('Write', input, other), f.signal, async () => {
      await f.permissions.decide({
        approvalId: f.pending(other).request.approvalId,
        approved: false,
      });
    }),
    { code: 'file-write-approval-denied' },
  );
  f.permissions.release(f.run.runId);
  await assert.rejects(
    f.permissions.authorize(f.run, await f.queued('Write', input), f.signal, deny),
    { code: 'file-write-approval-denied' },
  );
});

test('搜索目录只覆盖其子项；同名前缀兄弟仍需批准，读范围不能用于写', async (t) => {
  const f = await fixture(t);
  const folder = join(f.dir, 'docs'),
    sibling = join(f.dir, 'docs-old');
  const parentLike = join(folder, '..\\notes');
  await mkdir(folder);
  await mkdir(sibling);
  await mkdir(parentLike);
  await mkdir(join(folder, 'child'));
  const glob = (path: string) => f.queued('Glob', { path, pattern: '*' });
  const decide = async (approved: boolean) => {
    await f.permissions.decide({ approvalId: f.pending().request.approvalId, approved });
  };
  await f.permissions.authorize(f.run, await glob(folder), f.signal, () => decide(true));
  assert.equal(
    (await f.permissions.authorize(f.run, await glob(join(folder, 'child')), f.signal, noPrompt))
      .approvedSearchPath,
    join(folder, 'child'),
  );
  await assert.rejects(
    f.permissions.authorize(f.run, await glob(sibling), f.signal, () => decide(false)),
    { code: 'search-approval-denied' },
  );
  // Windows 上指向父目录，POSIX 上反斜杠属于文件名；两者均不能续用该目录授权。
  await assert.rejects(
    f.permissions.authorize(f.run, await glob(parentLike), f.signal, () => decide(false)),
    { code: 'search-approval-denied' },
  );
  await assert.rejects(
    f.permissions.authorize(
      f.run,
      await f.queued('Write', { file_path: join(folder, 'file'), content: 'x' }),
      f.signal,
      () => decide(false),
    ),
    { code: 'file-write-approval-denied' },
  );
});

test('联网搜索只复用普通域授权，保留搜索计划和语言', async (t) => {
  const f = await fixture(t);
  const record = await f.queued('WebSearch', { query: '测试' });
  await assert.rejects(f.permissions.authorize(f.run, record, f.signal, noPrompt), {
    code: 'search-source-unavailable',
  });
  const plan = {
    mode: 'external' as const,
    providerId: 'test',
    providerName: 'test',
    providerVersion: '1',
    pluginDigest: 'test',
    configRevision: 1,
    language: 'zh-CN' as const,
    routingPolicyVersion: 1 as const,
    publicConfig: {
      endpoint: 'https://example.test/search',
      credentialConfigured: false,
      options: {},
    },
  };
  const owner = { ...f.run, searchPlan: plan };
  const scoped = await f.permissions.authorize(owner, record, f.signal, async () => {
    const row = f.pending();
    assert.equal(row.kind, 'domain');
    assert.equal(row.path, 'https://example.test');
    await f.permissions.decide({ approvalId: row.request.approvalId, approved: true });
  });
  assert.equal(scoped.searchPlan, plan);
  assert.equal(scoped.searchLanguage, 'zh-CN');
  const next = await f.queued('WebFetch', fetchInput);
  assert.equal(
    (await f.permissions.authorize(owner, next, f.signal, noPrompt)).approvedWebOrigin,
    scoped.approvedWebOrigin,
  );
});

test('命令依次批准外部只读目录、工作目录写权限及域，拒绝命令保留前三项', async (t) => {
  const f = await fixture(t);
  const outside = await realpath(f.dir);
  const value = await f.record('shell');
  const targets: Array<[ToolApproval['kind'], string, ToolApproval['accessMode']]> = [];
  const result = await f.dispatch(
    value,
    {
      command: 'echo fixture',
      cwd: outside,
      access: { directories: [{ path: outside, mode: 'read' }], domains: ['example.test'] },
    },
    async () => {
      const row = f.pending();
      targets.push([row.kind, row.path, row.accessMode]);
      await f.permissions.decide({
        approvalId: row.request.approvalId,
        approved: row.kind !== 'command',
      });
    },
  );
  assert.deepEqual(targets, [
    ['directory', outside, 'read'],
    ['directory', outside, 'write'],
    ['domain', 'example.test', 'read'],
    ['command', outside, 'read'],
  ]);
  assert.equal(result.errorCode, 'read-approval-denied');
  assert.equal(f.db.store.listRunScopes(f.run.runId).length, 3);
  assert.deepEqual(f.db.store.listRunScopes((await f.begin('other', 'request')).runId), []);
  assert.equal(
    f.db.store.getCommand({ executionId: value.executionId, sessionId: f.run.sessionId }),
    null,
  );
  assert.deepEqual(f.calls, { authorize: 1, claim: 0, execute: 0 });
});

test('成功授权的命令只投影可写目录，浏览器站点未进入普通网络范围', async (t) => {
  const f = await fixture(t);
  const single = join(f.dir, 'one.txt'),
    ro = join(f.dir, 'readonly'),
    rw = join(f.dir, 'writable');
  await writeFile(single, 'sample');
  await mkdir(ro);
  await mkdir(rw);
  const approve = async () => {
    await f.permissions.decide({ approvalId: f.pending().request.approvalId, approved: true });
  };
  await f.permissions.authorize(
    f.run,
    await f.queued('Read', { file_path: single }),
    f.signal,
    approve,
  );
  await f.permissions.authorize(
    f.run,
    await f.queued('BrowserRead', { pageId: 'page-1' }),
    f.signal,
    approve,
  );
  const command = await f.queued('shell', {
    command: 'echo fixture',
    access: {
      directories: [
        { path: ro, mode: 'read' },
        { path: rw, mode: 'write' },
      ],
      domains: ['ordinary.test'],
    },
  });
  const scoped = await f.permissions.authorize(f.run, command, f.signal, approve);
  assert.equal(scoped.permissionMode, 'request');
  assert.equal(scoped.hasTemporaryGrants, true);
  assert.deepEqual(new Set(scoped.readPaths), new Set([single, ro, rw]));
  assert.deepEqual(scoped.writePaths, [rw]);
  assert.deepEqual(scoped.domains, ['ordinary.test']);
  assert.deepEqual(scoped.shellSnapshot, shell);
});
