import assert from 'node:assert/strict';
import { createWorkspacePaths } from '../../infrastructure/filesystem/workspace-paths.ts';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm, readFile, cp, symlink } from 'node:fs/promises';
import { readUIMessageStream } from 'ai';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import {
  canonicalWorkspace,
  resolveWorkspaceFile,
  resolveWorkspaceTarget,
} from '../../infrastructure/filesystem/workspace-path.ts';
import { createWorkspaceService } from './workspaces.ts';
import { createSandboxSetup } from './sandbox-setup.ts';
import { createToolPermissions } from '../conversations/tool-permissions.ts';
import { createFileReader } from '../../infrastructure/filesystem/file-reader.ts';
import { createReadTool } from '../../harness/tools/builtin/read.ts';
import { createRunController } from '../../harness/core/run-controller.ts';
import { createChatService } from '../conversations/chat-service.ts';
import { createShellCatalog } from '../../infrastructure/commands/shells.ts';
import type { ShellCatalogCache } from '../../shared/contracts/commands.ts';
import type { StartChatRunInput } from '../../shared/contracts/chat.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { CommandService } from '../commands/command-service.ts';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';

const migrationsDirectory = resolve('src/infrastructure/database/migrations');

// 数据库仓储方法是同步接口；会话端口要求异步调用，这里把函数属性统一包成 async
// 转发后断言到 ConversationStore，键与签名由数据库实现保证一致。
type OpenedDatabase = Awaited<ReturnType<typeof openDatabase>>;
const toAsyncStore = (raw: OpenedDatabase['store']): ConversationStore =>
  Object.fromEntries(
    Object.entries(raw)
      .filter(([, value]) => typeof value === 'function')
      .map(([name, value]) => [
        name,
        async (...args: unknown[]) => (value as (...rest: unknown[]) => unknown)(...args),
      ]),
  ) as unknown as ConversationStore;

test('已经执行的 0004 工作区迁移保持原始发布摘要', async () => {
  // 此摘要来自已落库的首版账本，不能随源文件一起更新来放行历史重写。
  const { createHash } = await import('node:crypto');
  const published = 'dc8cb16ea8b1143e9c51260c8f81d8c1196b4631a2a1a3118900699905ee270a';
  const sql = (await readFile(join(migrationsDirectory, '0004_workspaces.sql'), 'utf8')).replace(
    /\r\n/g,
    '\n',
  );
  const manifest = JSON.parse(await readFile(join(migrationsDirectory, 'manifest.json'), 'utf8'));
  assert.equal(createHash('sha256').update(sql).digest('hex'), published);
  assert.equal(manifest.find((entry) => entry.id === '0004_workspaces').sha256, published);
});

test('SDK 分块读取器接受审批请求与响应，工具仍只由后台执行', async () => {
  const chunks = [
    { type: 'start', messageId: 'message' },
    { type: 'tool-input-start', toolCallId: 'call', toolName: 'Read' },
    {
      type: 'tool-input-available',
      toolCallId: 'call',
      toolName: 'Read',
      input: { file_path: 'outside.txt' },
    },
    {
      type: 'tool-approval-request',
      approvalId: 'approval',
      toolCallId: 'call',
      reason: 'outside scope',
    },
    { type: 'tool-approval-response', approvalId: 'approval', approved: true },
    { type: 'tool-output-available', toolCallId: 'call', output: 'saved result' },
    { type: 'finish' },
  ];
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  let message;
  for await (const current of readUIMessageStream({ stream, terminateOnError: true }))
    message = current;
  const tool = message.parts.find((part) => part.type === 'tool-Read');
  assert.equal(tool.state, 'output-available');
  assert.equal(tool.approval.approved, true);
  assert.equal(tool.output, 'saved result');
});

test('旧目录只按保存字符串迁移，目录已失效也保留历史，旧会话使用请求审批', async () =>
  fixture(async ({ directory }) => {
    const oldMigrations = join(directory, 'old-migrations');
    await mkdir(oldMigrations);
    const manifest = JSON.parse(
      await readFile(join(migrationsDirectory, 'manifest.json'), 'utf8'),
    ).slice(0, 3);
    for (const entry of manifest)
      await cp(join(migrationsDirectory, entry.file), join(oldMigrations, entry.file));
    await writeFile(join(oldMigrations, 'manifest.json'), JSON.stringify(manifest));
    const databasePath = join(directory, 'legacy.sqlite');
    let database = await openDatabase({ databasePath, migrationsDirectory: oldMigrations });
    try {
      const roots = [
        join(directory, 'gone-project'),
        join(directory, 'gone-project'),
        join(directory, 'GONE-PROJECT'),
        null,
      ];
      for (const [index, root] of roots.entries()) {
        const sessionId = `old-${index}`;
        database.store.createSession({ sessionId, title: 'old' });
        if (root) database.store.setSessionWorkspace({ sessionId, workspaceRoot: root });
        database.store.beginRun({
          sessionId,
          runId: `old-run-${index}`,
          requestKey: 'old',
          inputMessageId: `old-u-${index}`,
          outputMessageId: `old-a-${index}`,
          content: 'old',
          ...(root ? { workspaceRoot: root } : {}),
        });
        finish(database.store, `old-run-${index}`);
      }
      database.close();
      database = await openDatabase({ databasePath, migrationsDirectory });
      const a = database.store.getSession('old-0'),
        b = database.store.getSession('old-1'),
        c = database.store.getSession('old-2');
      assert.equal(a.workspaceId, b.workspaceId);
      assert.notEqual(a.workspaceId, c.workspaceId);
      assert.equal(a.permissionMode, 'request');
      assert.ok(a.workspaceBoundAt);
      assert.equal(database.store.getRun('old-run-0').permissionMode, null);
      assert.equal(database.store.getMessage('old-a-0').content, 'done');
      const store = toAsyncStore(database.store);
      const service = createWorkspaceService(store, join(directory, 'owned'), canonicalWorkspace);
      await service.initialize();
      assert.equal(
        database.store.getSession('old-3').workspaceId,
        (await service.getSelection()).defaultWorkspace.workspaceId,
      );
    } finally {
      database.close();
    }
  }));
async function fixture(action) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-workspaces-'));
  const root = join(directory, 'project');
  await mkdir(root);
  await writeFile(join(root, 'inside.txt'), 'inside');
  await writeFile(join(directory, 'outside.txt'), 'outside');
  let database = await openDatabase({
    databasePath: join(directory, 'db.sqlite'),
    migrationsDirectory,
  });
  const store = toAsyncStore(database.store);
  try {
    await action({
      directory,
      root: await canonicalWorkspace(root),
      store,
      raw: database.store,
      databasePath: join(directory, 'db.sqlite'),
      close: () => database.close(),
      reopen: async () => {
        database = await openDatabase({
          databasePath: join(directory, 'db.sqlite'),
          migrationsDirectory,
        });
        return database;
      },
    });
  } finally {
    database.close();
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-workspaces-'))));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
const input = (id, workspace, mode = 'auto', sessionId = 'session') => ({
  sessionId,
  runId: id,
  requestKey: id,
  inputMessageId: `${id}-u`,
  outputMessageId: `${id}-a`,
  content: 'hello',
  title: 'hello',
  workspaceId: workspace.workspaceId,
  workspaceRoot: workspace.root,
  permissionMode: mode,
  createSession: true,
});
const finish = (raw, runId) =>
  raw.finishRun({ runId, revision: 1, content: 'done', status: 'completed' });
async function waitFor(read) {
  for (let i = 0; i < 200; i++) {
    const result = await read();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('fixture timed out');
}

test('选择目录不创建会话，真实目录去重，最近列表有界且移除保留文件', async () =>
  fixture(async ({ store, raw, directory, root }) => {
    const service = createWorkspaceService(store, join(directory, 'data'), canonicalWorkspace);
    await service.initialize();
    const selected = await service.register(root);
    const duplicate = await service.register(join(root, '.'));
    assert.equal(selected.workspaceId, duplicate.workspaceId);
    assert.equal(raw.listSessions({}).items.length, 0);
    for (let i = 0; i < 12; i++) {
      const folder = join(directory, `project-${i}`);
      await mkdir(folder);
      await service.register(folder);
    }
    assert.equal((await service.getSelection()).recent.length, 10);
    await service.remove(selected.workspaceId);
    assert.equal(await readFile(join(root, 'inside.txt'), 'utf8'), 'inside');
    assert.ok(raw.getWorkspace(selected.workspaceId));
  }));

test('项目目录版本固定旧会话，移除后重新加入也不会恢复旧权限', async () =>
  fixture(async ({ store, raw, directory, root, close, reopen }) => {
    const service = createWorkspaceService(store, join(directory, 'data'), canonicalWorkspace);
    const secondary = await mkdir(join(directory, 'backend')).then(() =>
      canonicalWorkspace(join(directory, 'backend')),
    );
    const added = await mkdir(join(directory, 'docs')).then(() =>
      canonicalWorkspace(join(directory, 'docs')),
    );
    const workspace = await service.saveProject(
      { name: '应用', primary: root, folders: [root, secondary] },
      'work',
    );
    const accepted = raw.beginRun({
      ...input('first', workspace),
      projectRevision: workspace.revision,
    });
    assert.deepEqual(accepted.projectRoots, [root, secondary]);
    await assert.rejects(
      service.saveProject(
        {
          projectId: workspace.workspaceId,
          revision: workspace.revision,
          name: '应用',
          primary: root,
          folders: [root],
        },
        'work',
      ),
      /尚未确认结束/,
    );
    finish(raw, accepted.runId);
    const edit = (current, primary: string, folders: string[]) =>
      service.saveProject(
        {
          projectId: current.workspaceId,
          revision: current.revision,
          name: '应用',
          primary,
          folders,
        },
        'work',
      );
    const changed = await edit(workspace, secondary, [root, secondary, added]);
    const stale = {
      ...input('stale', workspace, 'auto', 'stale-draft'),
      projectRevision: workspace.revision,
    };
    assert.throws(() => raw.beginRun(stale), /运行目录与工作区不一致|项目已变化/);
    assert.equal(raw.getSession('stale-draft'), null);
    assert.equal(
      raw.beginRun({ ...input('first', workspace), projectRevision: workspace.revision }).runId,
      'first',
    );
    assert.equal(
      raw.beginRun({
        ...input('first', workspace),
        workspaceRoot: changed.root,
        projectRevision: changed.revision,
      }).runId,
      'first',
      '并发首发即使查到新的主目录也返回原回执',
    );
    assert.throws(
      () =>
        raw.beginRun({
          ...input('first', workspace),
          workspaceRoot: changed.root,
          projectRevision: changed.revision,
          selectedProjectRevision: changed.revision,
        }),
      /重复请求/,
    );
    const oldRun = raw.beginRun(input('old-after-edit', workspace));
    assert.deepEqual(oldRun.projectRoots, [root, secondary]);
    finish(raw, oldRun.runId);
    const newRun = raw.beginRun(input('new', changed, 'auto', 'new-session'));
    assert.deepEqual(newRun.projectRoots, [secondary, root, added]);
    finish(raw, newRun.runId);
    const removed = await edit(changed, root, [root, added]);
    await edit(removed, root, [root, added, secondary]);
    const afterReAdd = raw.beginRun(input('no-regrant', workspace));
    assert.deepEqual(afterReAdd.projectRoots, [root]);
    finish(raw, afterReAdd.runId);
    assert.equal(raw.getBoundWorkspace('new-session'), null);
    close();
    const restored = await reopen();
    assert.deepEqual(restored.store.getRun('first')?.projectRoots, [root, secondary]);
    assert.equal(restored.store.getSession('session')?.workspaceRoot, root);
    assert.deepEqual(restored.store.getRun('no-regrant')?.projectRoots, [root]);
  }));

test('附加目录内文件可以读写，目录外与链接越界仍受限制', async () =>
  fixture(async ({ directory, root }) => {
    const extraPath = join(directory, 'secondary');
    await mkdir(extraPath);
    const extra = await canonicalWorkspace(extraPath);
    const outsidePath = join(directory, 'outside-folder');
    await mkdir(outsidePath);
    await writeFile(join(extra, 'doc.txt'), 'member');
    await writeFile(join(outsidePath, 'doc.txt'), 'outside');
    await symlink(
      outsidePath,
      join(extra, 'redirect'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const access = { projectRoots: [root, extra] };
    assert.equal(await resolveWorkspaceFile(root, 'inside.txt', access), join(root, 'inside.txt'));
    assert.equal(
      await resolveWorkspaceFile(root, join(extra, 'doc.txt'), access),
      join(extra, 'doc.txt'),
    );
    assert.deepEqual(await resolveWorkspaceTarget(root, join(extra, 'new.txt'), access), {
      exists: false,
      path: join(extra, 'new.txt'),
    });
    await assert.rejects(
      resolveWorkspaceFile(root, join(outsidePath, 'doc.txt'), access),
      /read-path-denied/,
    );
    await assert.rejects(
      resolveWorkspaceFile(root, join(extra, 'redirect', 'doc.txt'), access),
      /read-path-denied/,
    );
    await assert.rejects(
      resolveWorkspaceTarget(root, join(extra, 'redirect', 'new.txt'), access),
      /file-write-path-denied/,
    );
  }));

test('首条消息、会话和永久绑定原子提交，失败不会留下提前创建的会话', async () =>
  fixture(async ({ raw, databasePath, root }) => {
    const workspace = raw.registerWorkspace({
      workspaceId: 'w',
      root,
      kind: 'project',
      selected: true,
    });
    const inspection = new DatabaseSync(databasePath);
    inspection.exec(
      "CREATE TRIGGER reject_message BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT,'fixture-reject'); END",
    );
    assert.throws(() => raw.beginRun(input('r1', workspace)));
    assert.equal(raw.getSession('session'), null);
    assert.equal(raw.getRun('r1'), null);
    inspection.exec('DROP TRIGGER reject_message');
    const run = raw.beginRun(input('r1', workspace));
    assert.equal(run.workspaceId, 'w');
    assert.equal(run.permissionMode, 'auto');
    assert.ok(raw.getSession('session').workspaceBoundAt);
    assert.equal(raw.getMessage('r1-u').sequence, 1);
    finish(raw, 'r1');
    assert.throws(
      () => raw.setSessionWorkspace({ sessionId: 'session', workspaceRoot: join(root, 'other') }),
      (error) => (error as { detail: { code: string } }).detail.code === 'workspace-bound',
    );
    assert.throws(
      () =>
        inspection
          .prepare('UPDATE sessions SET workspace_root=? WHERE session_id=?')
          .run(join(root, 'other'), 'session'),
      /workspace-binding-immutable/,
    );
    inspection.close();
  }));

test('重复首发不生成第二个会话，参数改变拒绝，重启保留绑定和权限', async () =>
  fixture(async ({ store, raw, directory, root, close, reopen }) => {
    const workspaces = createWorkspaceService(store, join(directory, 'data'), canonicalWorkspace);
    await workspaces.initialize();
    const workspace = await workspaces.register(root);
    let calls = 0;
    const runs = createRunController({ store, emit: () => {} });
    const chat = createChatService({
      conversations: store,
      runs,
      workspaces,
      createModelDriver: () => ({
        async *stream() {
          calls++;
          yield { type: 'text-delta', delta: 'ok' };
          yield { type: 'finish' };
        },
      }),
    });
    const request: StartChatRunInput = {
      sessionId: null,
      requestKey: 'first-input',
      content: 'hello',
      workspaceId: workspace.workspaceId,
      permissionMode: 'auto',
    };
    const connection = { offeringId: 'fixture/model', apiKey: 'fixture' };
    const [a, b] = await Promise.all([
      chat.startRun(request, connection),
      chat.startRun(request, connection),
    ]);
    assert.equal(a.session.sessionId, b.session.sessionId);
    assert.equal(a.run.runId, b.run.runId);
    await chat.dispose();
    assert.equal(calls, 1);
    assert.equal(raw.listSessions({}).items.length, 1);
    assert.throws(
      () =>
        raw.beginRun({
          ...input('changed', workspace, 'full', a.session.sessionId),
          requestKey: 'first-input',
          modelRef: 'fixture/model',
        }),
      (error) => (error as { detail: { code: string } }).detail.code === 'request-key-conflict',
    );
    close();
    const reopened = await reopen();
    assert.equal(reopened.store.getSession(a.session.sessionId).workspaceId, workspace.workspaceId);
    assert.equal(reopened.store.getSession(a.session.sessionId).permissionMode, 'auto');
  }));

test(
  '默认权限只影响新会话，同一会话切换权限后下一轮重选解释器且历史快照不变',
  { skip: process.platform !== 'win32' },
  async () =>
    fixture(async ({ store, raw, directory, root }) => {
      const workspaces = createWorkspaceService(store, join(directory, 'data'), canonicalWorkspace);
      await workspaces.initialize();
      const workspace = await workspaces.register(root);
      const installations = [
        { id: 'bash', dialect: 'bash', version: '5.2' },
        { id: 'pwsh7', dialect: 'pwsh', version: '7.6' },
        { id: 'cmd', dialect: 'cmd', version: '10.0' },
      ].map((value) => ({
        ...value,
        name: value.id,
        file: process.execPath,
        args: [],
        platform: 'win32',
      }));
      const catalog = createShellCatalog(store, {
        // installations 的字面量推断比 zod 契约宽（dialect、args），运行时值一致，
        // 这里一次断言到缓存契约即可。
        discover: async () =>
          ({
            version: 1,
            platform: 'win32',
            detectedAt: 1,
            entries: installations.map((shell) => ({ shell, size: 1, modifiedAt: 1 })),
          }) as ShellCatalogCache,
        inspect: async () => true,
      });
      await catalog.select('bash');
      const seen = [];
      const runs = createRunController({ store, emit: () => {} });
      // notifyCommands 不在 CommandService 端口面上，端口其余方法运行时不会被触达；
      // 直接断言到端口类型，避免逐个补齐无意义桩。
      const commandPort = {
        snapshot: (mode: 'request' | 'auto' | 'full') => catalog.forMode(mode),
        notifyCommands() {},
      } as unknown as CommandService;
      const chat = createChatService({
        conversations: store,
        runs,
        workspaces,
        commands: commandPort,
        createModelDriver: (_connection, _level, _profile, snapshot) => {
          seen.push(snapshot.dialect);
          return {
            async *stream() {
              yield { type: 'text-delta', delta: 'ok' };
              yield { type: 'finish' };
            },
          };
        },
      });
      const connection = { offeringId: 'fixture/model', apiKey: 'fixture' };
      const start = async (requestKey, sessionId = null) => {
        const result = await chat.startRun(
          { requestKey, sessionId, content: 'hello', workspaceId: workspace.workspaceId },
          connection,
        );
        await waitFor(() => raw.getRun(result.run.runId)?.status !== 'running');
        return result;
      };
      try {
        await chat.saveDefaultPermission('full');
        assert.equal((await workspaces.getSelection()).defaultPermissionMode, 'full');
        const first = await start('full-first');
        assert.equal(first.session.permissionMode, 'full');
        assert.equal(raw.getRun(first.run.runId).shellSnapshot.dialect, 'bash');
        await chat.saveDefaultPermission('request');
        assert.equal(raw.getSession(first.session.sessionId).permissionMode, 'full');
        const second = await start('new-request');
        assert.equal(second.session.permissionMode, 'request');
        assert.equal(raw.getRun(second.run.runId).shellSnapshot.dialect, 'pwsh');
        await chat.setPermission({ sessionId: first.session.sessionId, mode: 'auto' });
        const restricted = await start('same-auto', first.session.sessionId);
        assert.equal(raw.getRun(restricted.run.runId).shellSnapshot.dialect, 'pwsh');
        assert.equal(raw.getRun(first.run.runId).shellSnapshot.dialect, 'bash');
        assert.equal(raw.getRun(first.run.runId).permissionMode, 'full');
        assert.equal(await store.getCommandPreference(), 'bash');
        await chat.setPermission({ sessionId: first.session.sessionId, mode: 'full' });
        const fullAgain = await start('same-full', first.session.sessionId);
        assert.equal(raw.getRun(fullAgain.run.runId).shellSnapshot.dialect, 'bash');
        assert.deepEqual(seen, ['bash', 'pwsh', 'pwsh', 'bash']);
      } finally {
        await chat.dispose();
      }
    }),
);

test('权限按会话裁决，空闲 B 的更改不影响同目录 A 的快照', async () =>
  fixture(async ({ raw, root }) => {
    const workspace = raw.registerWorkspace({
      workspaceId: 'w',
      root,
      kind: 'project',
      selected: true,
    });
    raw.beginRun(input('a', workspace, 'auto', 'a'));
    raw.beginRun(input('b', workspace, 'request', 'b'));
    finish(raw, 'b');
    raw.setPermission({ sessionId: 'b', mode: 'full' });
    assert.equal(raw.getRun('a').permissionMode, 'auto');
    raw.setPermission({ sessionId: 'a', mode: 'full' });
    assert.equal(raw.getSession('a').permissionMode, 'full');
    assert.equal(raw.getRun('a').permissionMode, 'auto', '活动运行的初始快照保留');
    assert.throws(
      () => raw.beginRun(input('b2', workspace, 'request', 'b')),
      (error) => (error as { detail: { code: string } }).detail.code === 'permission-conflict',
    );
    assert.equal(raw.getRun('b2'), null);
    assert.equal(raw.beginRun(input('b2', workspace, 'full', 'b')).permissionMode, 'full');
  }));

for (const mode of ['request', 'auto', 'full'] as const)
  test(`${mode}：Read 真实执行前核对审批，授权不会继承下一运行`, async () =>
    fixture(async ({ store, raw, root, directory }) => {
      const workspace = raw.registerWorkspace({
        workspaceId: 'w',
        root,
        kind: 'project',
        selected: true,
      });
      const permissions = createToolPermissions(store, createWorkspacePaths());
      let reads = 0;
      const reader = createFileReader();
      const definition = createReadTool({
        async read(...args) {
          reads++;
          return reader.read(...args);
        },
      });
      const model: ModelDriver = {
        toolsSupported: true,
        async *stream(request) {
          if (request.messages.at(-1)?.role === 'tool') {
            yield { type: 'text-delta', delta: 'done' };
            yield { type: 'finish' };
          } else {
            yield {
              type: 'tool-call',
              id: 'read',
              name: 'Read',
              input: { file_path: join(directory, 'outside.txt') },
            };
            yield { type: 'finish', toolCalls: true };
          }
        },
      };
      const finished = [];
      const runs = createRunController({
        store,
        tools: {
          definitions: [definition],
          store,
          authorize: permissions.authorize,
          release: permissions.release,
        },
        emit: (event) => {
          if (event.type === 'run-finished') finished.push(event);
        },
      });
      try {
        const run = await runs.start({
          sessionId: 'session',
          createSession: true,
          workspaceId: workspace.workspaceId,
          workspaceRoot: root,
          permissionMode: mode,
          title: 'Read',
          requestKey: '1',
          content: 'Read',
          modelRef: 'fixture',
          loadHistory: async () => [],
          model,
        });
        if (mode !== 'full') {
          const approval = await waitFor(async () => (await store.listApprovals('session'))[0]);
          assert.equal(reads, 0);
          assert.equal(approval.request.type, 'tool-approval-request');
          assert.equal(raw.getToolExecution(approval.executionId).approvalPending, true);
          await permissions.decide({ approvalId: approval.request.approvalId, approved: true });
        }
        await waitFor(() => finished.length);
        assert.equal(reads, 1);
        assert.equal(raw.getRun(run.runId).status, 'completed');
        const execution = raw.getToolExecution(
          raw.getMessage(run.outputMessageId).parts.find((part) => part.kind === 'tool').tool
            .executionId,
        );
        assert.equal(execution.status, 'succeeded');
        assert.equal(execution.result.content, '1\toutside');
        if (mode !== 'full') {
          await runs.start({
            sessionId: 'session',
            workspaceId: workspace.workspaceId,
            workspaceRoot: root,
            permissionMode: mode,
            requestKey: '2',
            content: 'Read again',
            modelRef: 'fixture',
            loadHistory: async () => [],
            model,
          });
          const approval = await waitFor(async () => (await store.listApprovals('session'))[0]);
          assert.equal(reads, 1);
          await permissions.decide({ approvalId: approval.request.approvalId, approved: false });
          await waitFor(() => finished.length === 2);
          assert.equal(reads, 1);
        }
      } finally {
        await runs.dispose();
      }
    }));

test('审批中停止不会访问文件，重启后过期请求不可批准或自动执行', async () =>
  fixture(async ({ store, raw, root, directory, close, reopen }) => {
    const workspace = raw.registerWorkspace({
      workspaceId: 'w',
      root,
      kind: 'project',
      selected: true,
    });
    raw.beginRun(input('r', workspace));
    await store.beginModelStep({ runId: 'r', stepId: 's', ordinal: 0 });
    await store.beginTool({
      executionId: 'e',
      runId: 'r',
      stepId: 's',
      callId: 'c',
      messageId: 'r-a',
      partId: 'p',
      ordinal: 0,
      revision: 1,
      parts: [
        {
          partId: 'p',
          kind: 'tool',
          ordinal: 0,
          text: '{}',
          state: 'complete',
          startedAt: 1,
          endedAt: 2,
          tool: {
            executionId: 'e',
            stepId: 's',
            callId: 'c',
            name: 'Read',
            status: 'input-streaming',
            inputText: '{}',
            startedAt: null,
            finishedAt: null,
          },
        },
      ],
    });
    await store.finishModelStep('s');
    await store.queueTool({
      executionId: 'e',
      input: { file_path: join(directory, 'outside.txt') },
    });
    await store.claimTool('e');
    const permissions = createToolPermissions(store, createWorkspacePaths());
    const controller = new AbortController();
    const waiting = permissions.authorize(
      raw.getRun('r'),
      raw.getToolExecution('e'),
      controller.signal,
      async () => {},
    );
    const rejected = assert.rejects(
      waiting,
      (error) => (error as { code: string }).code === 'read-cancelled',
    );
    const approval = await waitFor(async () => (await store.listApprovals('session'))[0]);
    controller.abort();
    await rejected;
    close();
    const reopened = await reopen();
    assert.equal(reopened.store.getApproval(approval.request.approvalId).status, 'expired');
    assert.equal(reopened.store.getRun('r').status, 'interrupted');
    assert.throws(
      () =>
        reopened.store.decideApproval({ approvalId: approval.request.approvalId, approved: true }),
      (error) => (error as { detail: { code: string } }).detail.code === 'approval-expired',
    );
  }));

test('初始化首次自动发起，取消后不重复请求，明确重试才再次安装', async () =>
  fixture(async ({ store, raw }) => {
    let installs = 0,
      ready = false,
      recovered = 0;
    const driver = {
      inspect: async () => (ready ? 'ready' : 'missing'),
      install: async () => {
        installs++;
        assert.equal(raw.getSandboxSetup().attempted, true);
        if (installs === 1) return false;
        ready = true;
        return true;
      },
      recover: async () => {
        recovered++;
      },
    };
    const setup = createSandboxSetup(store, driver, 'win32');
    const a = setup.prepare();
    assert.equal(a, setup.prepare());
    assert.equal((await a).errorCode, 'sandbox-setup-cancelled');
    assert.equal(installs, 1);
    const restarted = createSandboxSetup(store, driver, 'win32');
    assert.equal((await restarted.prepare()).errorCode, 'sandbox-setup-retry-required');
    assert.equal(installs, 1);
    assert.equal((await restarted.prepare(true)).status, 'ready');
    assert.equal(installs, 2);
    assert.equal(recovered, 1);
  }));

test('状态检查失败不触发提权，恢复失败不报告沙箱就绪', async () =>
  fixture(async ({ store }) => {
    let installs = 0;
    const failure = createSandboxSetup(
      store,
      {
        inspect: async () => {
          throw new Error('cannot read');
        },
        install: async () => {
          installs++;
          return true;
        },
        recover: async () => {},
      },
      'win32',
    );
    assert.equal((await failure.prepare()).status, 'unavailable');
    assert.equal(installs, 0);
    const recovery = createSandboxSetup(
      store,
      {
        inspect: async () => 'ready',
        install: async () => true,
        recover: async () => {
          throw new Error('orphan ACL');
        },
      },
      'win32',
    );
    assert.equal((await recovery.prepare()).status, 'unavailable');
  }));
