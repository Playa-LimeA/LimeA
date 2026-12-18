import assert from 'node:assert/strict';
import { createWorkspacePaths } from '../../../infrastructure/filesystem/workspace-paths.ts';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm, symlink, readFile, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { z } from 'zod';
import { pluginToolName } from '../../../plugins/backend/tool-registry.ts';
import {
  canonicalNotionWrite,
  createCredentialWriter,
} from '../../../application/connections/credential-write.ts';
import { ConnectionError } from '../../../shared/contracts/connections.ts';
import { getOfferingsOfProvider } from '@limea/model-catalog';
import type { ToolStore } from '../../ports/tool-store.ts';
import type { ToolDefinition } from '../../ports/tool.ts';
import type { ConversationStore } from '../../../application/ports/conversation-store.ts';
import { createFileReader } from '../../../infrastructure/filesystem/file-reader.ts';
import { createFileMutationStore } from '../../../infrastructure/filesystem/file-mutation-store.ts';
import { canonicalWorkspace } from '../../../infrastructure/filesystem/workspace-path.ts';
import { createReadTool } from './read.ts';
import { createEditTool, createWriteTool } from './file-mutations.ts';
import { createToolPermissions } from '../../../application/conversations/tool-permissions.ts';
import { createRunController } from '../../index.ts';
import type { ModelDriver, ModelEvent, RunController, StartRun } from '../../index.ts';
import type { RunEvent } from '../../index.ts';
import type { FileReader } from '../../ports/file-reader.ts';
import { FileReadError } from '../../ports/file-reader.ts';
import type { ReadResult, ReadResultSummary } from '../../../shared/contracts/tools/read.ts';
import type { FileMutationResult } from '../../../shared/contracts/tools/file-mutation.ts';
import { createModelDriver } from '../../../backend/bootstrap/model-driver.ts';
import { applyConnectionToolPolicy } from '../../../backend/bootstrap/connection-tool-policy.ts';
import { createChatService } from '../../../application/conversations/chat-service.ts';
import { createConversationStream } from '../../../application/conversations/conversation-stream.ts';
import { ConversationView } from '../../../ui/default/features/chat/message-events.ts';
import type { ChatStreamFrame } from '../../../shared/contracts/chat.ts';
import type { ChatMessage, ChatMessagePart } from '../../../shared/contracts/chat.ts';
import type { CommandResult } from '../../../shared/contracts/commands.ts';
import type { ChatToolView } from '../../../shared/contracts/tools/tool.ts';
import { openDatabase } from '../../../infrastructure/database/open-database.ts';
import type { DatabaseOptions } from '../../../infrastructure/database/open-database.ts';
import { protocolStream } from '../../../../tests/fixtures/model-protocol-stream.ts';
import { readProtocolStream } from '../../../../tests/fixtures/read-protocol-stream.ts';

const migrations = resolve('src/infrastructure/database/migrations');
type TestDatabase = Awaited<ReturnType<typeof openDatabase>> & { db: DatabaseSync };
type SyncStore = Awaited<ReturnType<typeof openDatabase>>['store'];
/** 终止事件对外只暴露状态与错误码；内核其他事件不参与断言。 */
type TerminalEvent = RunEvent & { status?: string; errorCode?: string };
// 独立只读连接检查真实提交，不给生产接口增加测试入口。
async function openTestDatabase(options: DatabaseOptions): Promise<TestDatabase> {
  const opened = await openDatabase(options);
  const inspection = new DatabaseSync(options.databasePath, { readOnly: true });
  return {
    ...opened,
    db: inspection,
    close() {
      inspection.close();
      return opened.close();
    },
  };
}
interface Runner {
  runs: RunController;
  start: (runOptions?: Partial<StartRun>) => Promise<{ runId: string; outputMessageId: string }>;
  terminal: () => Promise<TerminalEvent>;
}
interface RunnerOptions {
  definitions?: ToolDefinition[];
  dynamicDefinitions?: () => ToolDefinition[];
  reader?: FileReader;
  toolStore?: ToolStore;
  readConnectionWriteStatus?: (
    executionId: string,
  ) => Promise<'pending' | 'completed' | 'failed' | 'unknown' | 'resolved' | null>;
  authorize?: NonNullable<
    NonNullable<Parameters<typeof createRunController>[0]['tools']>['authorize']
  >;
  release?: (runId: string) => void;
  emit?: (event: RunEvent) => void;
}
interface FixtureContext {
  directory: string;
  root: string;
  dbpath: string;
  database: TestDatabase;
  store: ConversationStore;
  events: RunEvent[];
  create: (model: ModelDriver, options?: RunnerOptions) => Runner;
}
// 生产仓储暴露同步方法，业务端口是异步的：按运行时方法名逐个包一层 Promise。
function asyncStore(source: SyncStore): ConversationStore {
  return Object.fromEntries(
    Object.entries(source).map(([name, method]) => [
      name,
      async (...args: unknown[]) => Reflect.apply(method, source, args),
    ]),
  ) as unknown as ConversationStore;
}
/** SQLite 单行查询与工具结果都是按列、按工具区分的宽泛类型；用例只断言自己写入的字段。 */
function narrow<T>(value: unknown): T {
  assert.ok(value);
  return value as T;
}
async function fixture(action: (context: FixtureContext) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-read-'));
  const root = join(directory, 'workspace');
  await mkdir(root);
  await writeFile(join(root, 'notes.txt'), '你好😀\r\n第二行\nthird\n');
  const dbpath = join(directory, 'limea.sqlite');
  let database: TestDatabase | undefined, runs: RunController | undefined;
  try {
    database = await openTestDatabase({ databasePath: dbpath, migrationsDirectory: migrations });
    database.store.createSession({ sessionId: 'session', title: 'Read测试' });
    database.store.setSessionWorkspace({
      sessionId: 'session',
      workspaceRoot: await canonicalWorkspace(root),
    });
    const store = asyncStore(database.store);
    const events: RunEvent[] = [],
      waiters: { resolve: (event: TerminalEvent) => void }[] = [];
    const create = (model: ModelDriver, options: RunnerOptions = {}): Runner => {
      const controller = (runs = createRunController({
        store,
        tools: {
          definitions: options.definitions ?? [
            createReadTool(options.reader ?? createFileReader()),
          ],
          ...(options.dynamicDefinitions
            ? { dynamicDefinitions: () => applyConnectionToolPolicy(options.dynamicDefinitions!()) }
            : {}),
          store: options.toolStore ?? store,
          ...(options.readConnectionWriteStatus
            ? { readConnectionWriteStatus: options.readConnectionWriteStatus }
            : {}),
          ...(options.authorize ? { authorize: options.authorize } : {}),
          ...(options.release ? { release: options.release } : {}),
        },
        emit(event) {
          events.push(event);
          options.emit?.(event);
          if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
            waiters.splice(0).forEach((waiter) => waiter.resolve(event));
        },
      }));
      return {
        runs: controller,
        start: (runOptions = {}) =>
          controller.start({
            sessionId: 'session',
            requestKey: 'request',
            content: '读取 notes.txt',
            modelRef: 'test',
            workspaceRoot: root,
            loadHistory: async () => [],
            model,
            ...runOptions,
          }),
        terminal: () => {
          const event = events.findLast(
            (e) => e.type === 'run-finished' || e.type === 'run-unconfirmed',
          );
          if (event) return Promise.resolve(event);
          const pending = Promise.withResolvers<TerminalEvent>();
          waiters.push(pending);
          return pending.promise;
        },
      };
    };
    await action({ directory, root, dbpath, database, store, events, create });
  } finally {
    await runs?.dispose().catch(() => {});
    database?.close();
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-read-'))));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
async function* callEvents(
  input: { file_path: string; offset?: number; limit?: number } = { file_path: 'notes.txt' },
  id = 'call',
): AsyncGenerator<ModelEvent> {
  const json = JSON.stringify(input);
  yield { type: 'tool-input-start', id, name: 'Read' };
  yield { type: 'tool-input-delta', id, delta: json.slice(0, 8) };
  yield { type: 'tool-input-delta', id, delta: json.slice(8) };
  yield { type: 'tool-input-end', id };
  yield { type: 'tool-call', id, name: 'Read', input };
}
async function* namedCallEvents(
  name: string,
  input: unknown,
  id = 'call',
): AsyncGenerator<ModelEvent> {
  const json = JSON.stringify(input);
  yield { type: 'tool-input-start', id, name };
  yield { type: 'tool-input-delta', id, delta: json };
  yield { type: 'tool-input-end', id };
  yield { type: 'tool-call', id, name, input };
}
function textEvents(text = '读取完成'): ModelEvent[] {
  return [{ type: 'text-delta', delta: text }, { type: 'finish' }];
}

for (const interrupted of [false, true]) {
  test(`插件写入结果未知时停止整轮且保留待核对记录（${interrupted ? '取消' : '超时'}）`, async () =>
    fixture(async ({ store, create }) => {
      const first = 'plugin_0123456789abcdef_write' as const;
      const second = 'plugin_0123456789abcdef_append' as const;
      const started = Promise.withResolvers<void>();
      let modelSteps = 0,
        writes = 0,
        laterWrites = 0;
      const model = {
        toolsSupported: true,
        async *stream() {
          modelSteps++;
          yield* namedCallEvents(first, {}, 'write-1');
          yield* namedCallEvents(second, {}, 'write-2');
          yield { type: 'finish', toolCalls: true };
        },
      } satisfies ModelDriver;
      const runner = create(model, {
        definitions: [],
        dynamicDefinitions: () => [
          {
            name: first,
            description: 'Write',
            inputSchema: z.object({}),
            async execute(_input, scope) {
              writes++;
              started.resolve();
              if (interrupted)
                await new Promise<void>((resolve) =>
                  scope.signal.addEventListener('abort', () => resolve(), { once: true }),
                );
              throw new FileReadError('connection-write-unknown');
            },
          },
          {
            name: second,
            description: 'Append',
            inputSchema: z.object({}),
            async execute() {
              laterWrites++;
              throw new Error('must not execute');
            },
          },
        ],
      });
      const run = await runner.start();
      await started.promise;
      if (interrupted) runner.runs.cancel(run.runId);
      const terminal = await runner.terminal();
      assert.equal(terminal.status, 'failed');
      assert.equal(terminal.errorCode, 'tool-result-unknown');
      assert.equal(modelSteps, 1);
      assert.equal(writes, 1);
      assert.equal(laterWrites, 0);
      const message = await store.getMessage(run.outputMessageId);
      assert.ok(message);
      const tools = message.parts
        .filter((part) => part.kind === 'tool')
        .map((part) => narrow<ChatToolView>(part.tool));
      assert.equal(tools[0]!.status, 'unknown');
      assert.equal(tools[0]!.errorCode, 'connection-write-unknown');
      assert.equal((await store.getToolExecution(tools[0]!.executionId))?.status, 'unknown');
      assert.equal(tools[1]!.status, 'cancelled');
    }));
}

for (const audit of [
  'pending',
  'completed',
  'unknown',
  'resolved',
  'failed',
  'none',
  'unavailable',
  'missing',
  'explicit-none',
  'explicit-failed',
  'cancelled-completed',
] as const) {
  test(`插件写工具异常后依据可信审计阻止重放（${audit}）`, async () =>
    fixture(async ({ store, create }) => {
      const write = pluginToolName('connectors.notion', 'request_write');
      const next = 'plugin_0123456789abcdef_append' as const;
      let auditReads = 0,
        steps = 0,
        laterWrites = 0;
      const model = {
        toolsSupported: true,
        async *stream() {
          steps++;
          if (steps === 1) {
            yield* namedCallEvents(write, {}, 'write-1');
            yield* namedCallEvents(next, {}, 'write-2');
            yield { type: 'finish', toolCalls: true };
          } else yield* textEvents('完成');
        },
      } satisfies ModelDriver;
      const runner = create(model, {
        definitions: [],
        dynamicDefinitions: () => [
          {
            name: write,
            description: 'Notion write',
            inputSchema: z.object({}),
            async execute(_input, scope) {
              if (audit === 'cancelled-completed') runner.runs.cancel(scope.runId!);
              if (audit === 'explicit-none' || audit === 'explicit-failed')
                throw new FileReadError('connection-write-unknown');
              throw new Error('post-write-projection-failed');
            },
          },
          {
            name: next,
            description: 'Another write',
            inputSchema: z.object({}),
            async execute() {
              laterWrites++;
              return {
                type: 'plugin',
                pluginId: 'fixture',
                toolId: 'append',
                title: 'Append',
                data: { ok: true },
              };
            },
          },
        ],
        ...(audit === 'missing'
          ? {}
          : {
              async readConnectionWriteStatus() {
                auditReads++;
                if (audit === 'unavailable') throw new Error('database-offline');
                return audit === 'none' || audit === 'explicit-none'
                  ? null
                  : audit === 'explicit-failed'
                    ? ('failed' as const)
                    : audit === 'cancelled-completed'
                      ? ('completed' as const)
                      : audit;
              },
            }),
      });
      const run = await runner.start();
      const terminal = await runner.terminal();
      assert.equal(auditReads, audit === 'missing' ? 0 : 1);
      const message = await store.getMessage(run.outputMessageId);
      assert.ok(message);
      const tools = message.parts
        .filter((part) => part.kind === 'tool')
        .map((part) => narrow<ChatToolView>(part.tool));
      if (audit === 'none' || audit === 'failed') {
        assert.equal(terminal.status, 'completed');
        assert.equal(tools[0]!.status, 'failed');
        assert.equal(laterWrites, 1);
        assert.equal(steps, 2);
      } else {
        assert.equal(terminal.status, 'failed');
        assert.equal(terminal.errorCode, 'tool-result-unknown');
        assert.equal(tools[0]!.status, 'unknown');
        assert.equal(tools[0]!.errorCode, 'connection-write-unknown');
        assert.equal((await store.getToolExecution(tools[0]!.executionId))?.status, 'unknown');
        assert.equal(tools[1]!.status, 'cancelled');
        assert.equal(laterWrites, 0);
        assert.equal(steps, 1);
      }
    }));
}

test('普通插件写工具异常不查询连接审计，插件提供的内部标记不能扩大策略范围', async () =>
  fixture(async ({ create, store }) => {
    const name = pluginToolName('fixture.policy', 'write');
    let steps = 0,
      auditReads = 0;
    const runner = create(
      {
        toolsSupported: true,
        async *stream() {
          if (++steps === 1) {
            yield* namedCallEvents(name, {}, 'ordinary-write');
            yield { type: 'finish', toolCalls: true };
          } else yield* textEvents();
        },
      },
      {
        definitions: [],
        dynamicDefinitions: () => [
          {
            name,
            description: 'Ordinary plugin write',
            requiresWriteOutcomeConfirmation: true,
            inputSchema: z.object({}),
            async execute() {
              throw new Error('ordinary-failure');
            },
          },
        ],
        async readConnectionWriteStatus() {
          auditReads++;
          return 'completed';
        },
      },
    );
    const run = await runner.start();
    assert.equal((await runner.terminal()).status, 'completed');
    const message = await store.getMessage(run.outputMessageId);
    assert.equal(message?.parts.find((part) => part.tool)?.tool?.status, 'failed');
    assert.equal(auditReads, 0);
    assert.equal(steps, 2);
  }));

for (const [status, code] of [
  [401, 'connection-reauthorization-required'],
  [403, 'connection-capability-denied'],
] as const) {
  test(`HTTP ${status} 的真实数据库 failed 审计保持确定失败`, async () =>
    fixture(async ({ database, dbpath, store, create }) => {
      let steps = 0;
      const name = pluginToolName('connectors.notion', 'request_write');
      const writer = createCredentialWriter(async () => new Response('redacted', { status }));
      const model = {
        toolsSupported: true,
        async *stream() {
          steps++;
          if (steps === 1) {
            yield* namedCallEvents(name, {}, 'write');
            yield { type: 'finish', toolCalls: true };
          } else yield* textEvents('已收到拒绝');
        },
      } satisfies ModelDriver;
      const runner = create(model, {
        definitions: [],
        dynamicDefinitions: () => [
          {
            name,
            description: 'Notion write',
            inputSchema: z.object({}),
            async execute(_input, scope) {
              const db = new DatabaseSync(dbpath);
              try {
                db.prepare(
                  "INSERT INTO connection_writes(execution_id,run_id,connection_id,generation,request_hash,status,created_at) VALUES(?,?,?,1,'hash','pending',0)",
                ).run(scope.executionId!, scope.runId!, 'fixture');
              } finally {
                db.close();
              }
              try {
                await writer(
                  canonicalNotionWrite({ method: 'POST', path: '/v1/pages', body: { title: 'x' } }),
                  'token',
                  scope.signal,
                );
              } catch (error) {
                assert.ok(error instanceof ConnectionError);
                database.store.finishConnectionWrite({
                  executionId: scope.executionId!,
                  status: 'failed',
                  code: error.code,
                });
                throw new FileReadError(error.code);
              }
              throw new Error('unexpected success');
            },
          },
        ],
        readConnectionWriteStatus: async (id) => database.store.getConnectionWriteStatus(id),
      });
      const run = await runner.start();
      const terminal = await runner.terminal();
      const message = await store.getMessage(run.outputMessageId);
      const call = narrow<ChatToolView>(message?.parts.find((part) => part.kind === 'tool')?.tool);
      assert.equal(database.store.getConnectionWriteStatus(call.executionId), 'failed');
      assert.equal(call.status, 'failed');
      assert.equal(call.errorCode, code);
      assert.equal(terminal.status, 'completed');
      assert.equal(steps, 2);
    }));
}

test('文本按 1 起始行分页，CRLF 与 Unicode 完整，范围读取不标为容量截断', async () =>
  fixture(async ({ root }) => {
    const reader = createFileReader(),
      scope = { workspaceRoot: root, signal: new AbortController().signal };
    const first = await reader.read({ file_path: 'notes.txt', limit: 2 }, scope);
    assert.equal(first.content, '1\t你好😀\n2\t第二行');
    assert.equal(first.nextOffset, 3);
    assert.equal(first.truncationReason, 'lines');
    assert.equal(first.isPartialView, false);
    const next = await reader.read({ file_path: 'notes.txt', offset: 3, limit: 1 }, scope);
    assert.equal(next.content, '3\tthird');
    assert.equal(next.truncated, false);
    assert.equal(next.nextOffset, null);
    const beyond = await reader.read({ file_path: 'notes.txt', offset: 99 }, scope);
    assert.equal(beyond.content, '');
    assert.equal(beyond.truncated, false);
    await assert.rejects(reader.read({ file_path: 'notes.txt', offset: 0 }, scope));
    await writeFile(join(root, '😀.txt'), 'Unicode 路径');
    assert.match((await reader.read({ file_path: '😀.txt' }, scope)).content, /Unicode 路径/);
    await assert.rejects(reader.read({ file_path: '\ud800.txt' }, scope));
  }));
test('拒绝目录外绝对/相对路径及指向外部的目录联接，模型路径不能扩大范围', async () =>
  fixture(async ({ root, directory }) => {
    const outside = join(directory, 'outside');
    await mkdir(outside);
    await writeFile(join(outside, 'secret.txt'), 'secret');
    await symlink(outside, join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
    const reader = createFileReader(),
      scope = { workspaceRoot: root, signal: new AbortController().signal };
    for (const path of ['../outside/secret.txt', join(outside, 'secret.txt'), 'escape/secret.txt'])
      await assert.rejects(
        reader.read({ file_path: path }, scope),
        (error: { code?: string }) => error.code === 'read-path-denied',
      );
    await assert.rejects(
      reader.read({ file_path: root }, scope),
      (error: { code?: string }) => error.code === 'read-not-regular-file',
    );
  }));
test('显式 limit 同样受字节预算限制，长行/二进制/媒体/取消不会返回伪成功', async () =>
  fixture(async ({ root }) => {
    const reader = createFileReader(),
      scope = { workspaceRoot: root, signal: new AbortController().signal };
    await writeFile(join(root, 'large.txt'), ('x'.repeat(150) + '\n').repeat(3_000));
    const output = await reader.read({ file_path: 'large.txt', limit: 2_000 }, scope);
    assert.ok(Buffer.byteLength(output.content) <= 262144);
    assert.equal(output.truncationReason, 'bytes');
    assert.equal(output.isPartialView, true);
    assert.ok((output.nextOffset ?? 0) > 1);
    for (const [name, data, code] of [
      ['binary', Buffer.from([0, 1, 2]), 'read-binary-file'],
      ['invalid', Buffer.from([255]), 'read-unsupported-encoding'],
      ['huge-line', 'x'.repeat(262145), 'read-line-too-large'],
      ['test.pdf', '%PDF', 'read-binary-file'],
    ] as const) {
      await writeFile(join(root, name), data);
      await assert.rejects(
        reader.read({ file_path: name }, scope),
        (error: { code?: string }) => error.code === code,
      );
    }
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      reader.read({ file_path: 'notes.txt' }, { workspaceRoot: root, signal: controller.signal }),
      (error: { code?: string }) => error.code === 'read-cancelled',
    );
  }));
test('Read 意图、执行和成功结果先落库；重复调用不再执行，后续模型收到已保存结果', async () =>
  fixture(async ({ database, create, store, root }) => {
    let requests = 0,
      reads = 0;
    const actual = createFileReader();
    const model = {
      toolsSupported: true,
      async *stream(input) {
        requests++;
        if (requests === 1) {
          yield* callEvents();
          yield { type: 'tool-call', id: 'call', name: 'Read', input: { file_path: 'notes.txt' } };
          yield { type: 'finish', toolCalls: true };
        } else {
          const tool = narrow<{ status: string; result_json: string }>(
            database.db.prepare('SELECT status,result_json FROM tool_executions').get(),
          );
          assert.equal(tool.status, 'succeeded');
          assert.match(tool.result_json, /你好/);
          assert.match(JSON.stringify(input.messages), /tool-result/);
          yield* textEvents();
        }
      },
    } satisfies ModelDriver;
    const runner = create(model, {
      reader: {
        async read(...args) {
          reads++;
          const record = narrow<{ status: string }>(
            database.db.prepare('SELECT status FROM tool_executions').get(),
          );
          assert.equal(record.status, 'running');
          assert.equal(database.store.getMessage('unused'), null);
          return actual.read(...args);
        },
      },
    });
    const run = await runner.start();
    assert.equal((await runner.terminal()).status, 'completed');
    assert.equal(requests, 2);
    assert.equal(reads, 1);
    const message = await store.getMessage(run.outputMessageId);
    assert.ok(message);
    assert.equal(message.content, '读取完成');
    assert.deepEqual(
      message.parts.map((p) => p.kind),
      ['tool', 'text'],
    );
    const view = message.parts[0].tool;
    assert.ok(view);
    const summary = narrow<ReadResultSummary>(view.result);
    assert.equal(view.status, 'succeeded');
    assert.equal('content' in summary, false);
    const snapshot = await store.getLatestReadSnapshot({
      sessionId: 'session',
      filePath: summary.filePath,
    });
    assert.ok(snapshot);
    assert.equal(snapshot.content, '1\t你好😀\n2\t第二行\n3\tthird');
    assert.match(narrow<string>(snapshot.revision), /^[a-f0-9]{64}$/);
    const execution = await store.getToolExecution(view.executionId);
    assert.ok(execution);
    assert.equal(narrow<ReadResult>(execution.result).content, '1\t你好😀\n2\t第二行\n3\tthird');
    assert.equal((await store.claimTool(view.executionId)).claimed, false);
    const count = narrow<{ n: number }>(
      database.db.prepare('SELECT count(*) AS n FROM tool_executions').get(),
    ).n;
    assert.equal(count, 1);
    const retry = await runner.runs.start({
      sessionId: 'session',
      requestKey: 'request',
      content: '读取 notes.txt',
      modelRef: 'test',
      workspaceRoot: root,
      loadHistory: async () => [],
      model,
    });
    assert.equal(retry.runId, run.runId);
    assert.equal(reads, 1);
  }));
test('Edit 使用 SQLite 中已保存的 Read 快照，并按自动审批档位记录文件写授权', async () =>
  fixture(async ({ database, create, store, root }) => {
    const path = join(root, 'notes.txt');
    await writeFile(path, 'alpha\r\nbeta\r\n');
    await store.setPermission({ sessionId: 'session', mode: 'auto' });
    const permissions = createToolPermissions(store, createWorkspacePaths());
    const files = createFileMutationStore();
    let requests = 0;
    const model = {
      toolsSupported: true,
      async *stream() {
        requests++;
        if (requests === 1) {
          yield* callEvents({ file_path: 'notes.txt' }, 'read-call');
          yield { type: 'finish', toolCalls: true };
        } else if (requests === 2) {
          yield* namedCallEvents(
            'Edit',
            { file_path: 'notes.txt', old_string: 'beta', new_string: 'gamma' },
            'edit-call',
          );
          yield { type: 'finish', toolCalls: true };
        } else {
          assert.equal(await readFile(path, 'utf8'), 'alpha\r\ngamma\r\n');
          yield* textEvents('已修改');
        }
      },
    } satisfies ModelDriver;
    const runner = create(model, {
      definitions: [
        createReadTool(createFileReader()),
        createEditTool(files),
        createWriteTool(files),
      ],
      authorize: permissions.authorize,
      release: permissions.release,
    });
    const run = await runner.start({ permissionMode: 'auto' });
    assert.equal((await runner.terminal()).status, 'completed');
    assert.equal(requests, 3);
    const message = await store.getMessage(run.outputMessageId);
    assert.ok(message);
    assert.deepEqual(
      message.parts
        .filter((part) => part.kind === 'tool')
        .map((part) => narrow<ChatToolView>(part.tool).name),
      ['Read', 'Edit'],
    );
    const found = message.parts.find((part) => part.tool?.name === 'Edit');
    assert.ok(found?.tool);
    const edit = found.tool;
    const editResult = narrow<FileMutationResult>(edit.result);
    assert.equal(edit.status, 'succeeded');
    assert.equal(editResult.action, 'edited');
    assert.deepEqual(editResult.lineChanges, { added: 1, removed: 1 });
    const editExecution = await store.getToolExecution(edit.executionId);
    assert.ok(editExecution);
    assert.deepEqual(narrow<FileMutationResult>(editExecution.result).lineChanges, {
      added: 1,
      removed: 1,
    });
    const approval = narrow<{ accessMode: string; status: string; automatic: number }>(
      database.db
        .prepare(
          'SELECT access_mode AS accessMode,status,automatic FROM tool_approvals WHERE execution_id=?',
        )
        .get(edit.executionId),
    );
    assert.equal(approval.accessMode, 'write');
    assert.equal(approval.status, 'approved');
    assert.equal(approval.automatic, 1);
  }));
test('半截参数与用户停止不执行；模型步骤中断、调用取消且已接收参数保留', async () =>
  fixture(async ({ create, store }) => {
    const started = Promise.withResolvers<void>();
    let reads = 0;
    const runner = create(
      {
        toolsSupported: true,
        async *stream({ signal }) {
          yield { type: 'tool-input-start', id: 'partial', name: 'Read' };
          yield { type: 'tool-input-delta', id: 'partial', delta: '{"file_path":"notes' };
          started.resolve();
          await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
        },
      } satisfies ModelDriver,
      {
        reader: {
          async read() {
            reads++;
            throw new Error('must not execute');
          },
        },
      },
    );
    const run = await runner.start();
    await started.promise;
    runner.runs.cancel(run.runId);
    assert.equal((await runner.terminal()).status, 'cancelled');
    assert.equal(reads, 0);
    const message = await store.getMessage(run.outputMessageId);
    assert.ok(message);
    const part = message.parts[0];
    assert.equal(part.text, '{"file_path":"notes');
    assert.equal(narrow<ChatToolView>(part.tool).status, 'cancelled');
    assert.equal(part.state, 'cancelled');
  }));

test('执行意图写入失败时不访问文件；无效参数和越界失败形成已保存工具错误后交给模型', async () => {
  await fixture(async ({ create, store }) => {
    let reads = 0,
      requests = 0;
    const runner = create(
      {
        toolsSupported: true,
        async *stream() {
          requests++;
          yield* callEvents();
          yield { type: 'finish', toolCalls: true };
        },
      } satisfies ModelDriver,
      {
        reader: {
          async read() {
            reads++;
            throw new Error('must not read');
          },
        },
        toolStore: {
          ...store,
          async claimTool() {
            throw new Error('storage rejected');
          },
        },
      },
    );
    await runner.start();
    const end = await runner.terminal();
    assert.equal(end.status, 'failed');
    assert.equal(end.errorCode, 'conversation-storage-failed');
    assert.equal(reads, 0);
    assert.equal(requests, 1);
  });
  for (const [input, errorCode] of [
    [{ file_path: 'notes.txt', offset: 0 }, 'read-invalid-input'],
    [{ file_path: '../outside.txt' }, 'read-path-denied'],
  ] as const)
    await fixture(async ({ create, store }) => {
      let requests = 0;
      const runner = create({
        toolsSupported: true,
        async *stream({ messages }) {
          if (requests++ === 0) {
            yield* callEvents(input);
            yield { type: 'finish', toolCalls: true };
          } else {
            assert.match(JSON.stringify(messages), new RegExp(errorCode));
            yield* textEvents('无法读取该文件');
          }
        },
      } satisfies ModelDriver);
      const run = await runner.start();
      assert.equal((await runner.terminal()).status, 'completed');
      const message = await store.getMessage(run.outputMessageId);
      assert.ok(message);
      const part = narrow<ChatToolView>(message.parts[0].tool);
      assert.equal(part.status, 'failed');
      assert.equal(part.errorCode, errorCode);
      const failed = await store.getToolExecution(part.executionId);
      assert.ok(failed);
      assert.equal(failed.result, null);
    });
});

test('工具参数容量截断保留片段，不执行，也不能被取消信号改成普通取消', async () =>
  fixture(async ({ create, store }) => {
    let reads = 0;
    const runner = create(
      {
        toolsSupported: true,
        async *stream() {
          yield { type: 'tool-input-start', id: 'large', name: 'Read' };
          yield { type: 'tool-input-delta', id: 'large', delta: 'x'.repeat(20_000) };
          yield { type: 'finish' };
        },
      },
      {
        reader: {
          async read() {
            reads++;
            throw new Error('must not read');
          },
        },
      },
    );
    const run = await runner.start();
    const end = await runner.terminal();
    assert.equal(end.status, 'failed');
    assert.equal(end.errorCode, 'tool-input-too-large');
    assert.equal(reads, 0);
    const message = await store.getMessage(run.outputMessageId);
    assert.ok(message);
    const part = message.parts[0];
    assert.equal(part.state, 'truncated');
    assert.equal(Buffer.byteLength(part.text), 16_384);
  }));
test('连续 40 次工具调用后仍可自然完成；同一调用 ID 跨步骤仍有独立执行标识', async () =>
  fixture(async ({ create, database }) => {
    let requests = 0;
    const runner = create({
      toolsSupported: true,
      async *stream(input) {
        requests++;
        assert.equal(input.allowToolCalls, true);
        if (requests <= 40) {
          yield* callEvents({ file_path: 'notes.txt', offset: 1, limit: 1 }, 'same-id');
          yield { type: 'finish', toolCalls: true };
        } else {
          yield* textEvents('完成四十次读取');
        }
      },
    });
    await runner.start();
    assert.equal((await runner.terminal()).status, 'completed');
    assert.equal(requests, 40 + 1);
    assert.equal(
      narrow<{ n: number }>(database.db.prepare('SELECT count(*) AS n FROM tool_executions').get())
        .n,
      40,
    );
    assert.equal(
      narrow<{ n: number }>(
        database.db.prepare('SELECT count(DISTINCT execution_id) AS n FROM tool_executions').get(),
      ).n,
      40,
    );
  }));
test('超过原次数上限的运行仍可取消，不再发起下一次模型请求', async () =>
  fixture(async ({ create, database }) => {
    const waiting = Promise.withResolvers<void>();
    let requests = 0;
    const runner = create({
      toolsSupported: true,
      async *stream({ signal }) {
        requests++;
        if (requests <= 30) {
          yield* callEvents({ file_path: 'notes.txt', offset: 1, limit: 1 }, 'same-id');
          yield { type: 'finish', toolCalls: true };
        } else {
          const aborted = new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true }),
          );
          waiting.resolve();
          await aborted;
        }
      },
    });
    const run = await runner.start();
    await waiting.promise;
    runner.runs.cancel(run.runId);
    assert.equal((await runner.terminal()).status, 'cancelled');
    assert.equal(requests, 31);
    assert.equal(
      narrow<{ n: number }>(
        database.db
          .prepare("SELECT count(*) AS n FROM tool_executions WHERE status='succeeded'")
          .get(),
      ).n,
      30,
    );
    assert.equal(
      narrow<{ status: string }>(
        database.db.prepare('SELECT status FROM model_steps WHERE ordinal=30').get(),
      ).status,
      'interrupted',
    );
  }));

test('成功结果回执丢失时不继续模型、不重读；已提交结果在重新查询后可核对', async () =>
  fixture(async ({ create, store, database }) => {
    let requests = 0,
      reads = 0;
    const actual = createFileReader();
    const runner = create(
      {
        toolsSupported: true,
        async *stream() {
          requests++;
          yield* callEvents();
          yield { type: 'finish', toolCalls: true };
        },
      },
      {
        reader: {
          async read(...args) {
            reads++;
            return actual.read(...args);
          },
        },
        toolStore: {
          ...store,
          async finishTool(input) {
            await store.finishTool(input);
            throw new Error('lost acknowledgement');
          },
        },
      },
    );
    const run = await runner.start();
    const terminal = await runner.terminal();
    assert.equal(terminal.status, 'failed');
    assert.equal(terminal.errorCode, 'conversation-storage-failed');
    assert.equal(requests, 1);
    assert.equal(reads, 1);
    assert.equal(
      narrow<{ status: string }>(database.db.prepare('SELECT status FROM tool_executions').get())
        .status,
      'succeeded',
    );
    const message = await store.getMessage(run.outputMessageId);
    assert.ok(message);
    assert.equal(narrow<ChatToolView>(message.parts[0].tool).status, 'succeeded');
  }));

test('末行没有换行且总结果达到字节预算时仍明确截断，可从下一行完成读取', async () =>
  fixture(async ({ root }) => {
    await writeFile(join(root, 'tail.txt'), 'x'.repeat(130_000) + '\n' + 'y'.repeat(140_000));
    const reader = createFileReader(),
      scope = { workspaceRoot: root, signal: new AbortController().signal };
    const first = await reader.read({ file_path: 'tail.txt' }, scope);
    assert.equal(first.truncated, true);
    assert.equal(first.truncationReason, 'bytes');
    assert.equal(first.isPartialView, true);
    assert.equal(first.nextOffset, 2);
    const tail = await reader.read({ file_path: 'tail.txt', offset: first.nextOffset }, scope);
    assert.equal(tail.truncated, false);
    assert.equal(tail.endLine, 2);
    assert.match(tail.content, /^2\ty+/);
  }));

test('参数中途与读取执行中都能从有界快照接续，状态合成不重复工具，消息不携带文件正文', async () =>
  fixture(async ({ root, store, database }) => {
    const generated = Promise.withResolvers<void>(),
      generationGate = Promise.withResolvers<void>(),
      executing = Promise.withResolvers<void>(),
      readGate = Promise.withResolvers<void>(),
      done = Promise.withResolvers<TerminalEvent>();
    const frames: ChatStreamFrame[] = [];
    const stream = createConversationStream({ store, emit: (frame) => frames.push(frame) });
    let step = 0,
      reads = 0;
    const actual = createFileReader();
    const runs = createRunController({
      store,
      tools: {
        store,
        definitions: [
          createReadTool({
            async read(...args: Parameters<FileReader['read']>) {
              reads++;
              executing.resolve();
              await readGate.promise;
              return actual.read(...args);
            },
          }),
        ],
      },
      emit(event) {
        stream.apply(event);
        if (event.type === 'run-finished' || event.type === 'run-unconfirmed') done.resolve(event);
      },
    });
    const views: ConversationView[] = [];
    const latestOf = (view: ConversationView) => narrow<ChatMessage>(view.getMessages().at(-1));
    try {
      const run = await runs.start({
        sessionId: 'session',
        requestKey: 'snapshot',
        modelRef: 'test',
        content: 'Read',
        workspaceRoot: root,
        loadHistory: async () => [],
        model: {
          toolsSupported: true,
          async *stream() {
            if (step++ === 0) {
              yield { type: 'tool-input-start', id: 'mid', name: 'Read' };
              yield { type: 'tool-input-delta', id: 'mid', delta: '{"file_path":' };
              generated.resolve();
              await generationGate.promise;
              yield { type: 'tool-input-delta', id: 'mid', delta: '"notes.txt"}' };
              yield { type: 'tool-input-end', id: 'mid' };
              yield {
                type: 'tool-call',
                id: 'mid',
                name: 'Read',
                input: { file_path: 'notes.txt' },
              };
              yield { type: 'finish', toolCalls: true };
            } else yield* textEvents();
          },
        },
      });
      await generated.promise;
      const snapshot1 = await stream.open({ sessionId: 'session', subscriptionId: 'first' });
      const first = new ConversationView(snapshot1);
      views.push(first);
      await first.initialize();
      assert.equal(narrow<ChatToolView>(latestOf(first).parts[0].tool).status, 'input-streaming');
      generationGate.resolve();
      await executing.promise;
      assert.equal(
        narrow<{ status: string }>(database.db.prepare('SELECT status FROM tool_executions').get())
          .status,
        'running',
      );
      const snapshot2 = await stream.open({ sessionId: 'session', subscriptionId: 'second' });
      const second = new ConversationView(snapshot2);
      views.push(second);
      await second.initialize();
      assert.equal(narrow<ChatToolView>(latestOf(second).parts[0].tool).status, 'running');
      readGate.resolve();
      assert.equal((await done.promise).status, 'completed');
      for (const [view, snapshot] of [
        [first, snapshot1],
        [second, snapshot2],
      ] as const) {
        for (const frame of frames)
          if (
            frame.subscriptionId === snapshot.subscriptionId &&
            frame.toSequence > snapshot.sequence
          )
            await view.apply(frame);
        const message = latestOf(view);
        assert.equal(message.parts.filter((part) => part.kind === 'tool').length, 1);
        assert.equal(message.parts[0].text, '{"file_path":"notes.txt"}');
        assert.equal(narrow<ChatToolView>(message.parts[0].tool).status, 'succeeded');
      }
      assert.equal(reads, 1);
      assert.doesNotMatch(JSON.stringify(frames), /你好/);
      const service = createChatService({
        conversations: store,
        runs,
        createModelDriver: () => {
          throw new Error('must not start');
        },
      });
      const stored = await store.getMessage(run.outputMessageId);
      assert.ok(stored);
      const executionId = narrow<ChatToolView>(stored.parts[0].tool).executionId;
      await writeFile(join(root, 'notes.txt'), '文件已经变化');
      const result = await service.getToolResult({ sessionId: 'session', executionId });
      assert.ok(result);
      // getToolResult 返回工具结果联合；此处读取的是 Read 结果正文。
      assert.match((result as ReadResult).content, /你好/);
      assert.equal(reads, 1);
      await assert.rejects(
        service.getToolResult({ sessionId: 'other', executionId }),
        (error: { code?: string }) => error.code === 'tool-missing',
      );
    } finally {
      generationGate.resolve();
      readGate.resolve();
      views.forEach((view) => view.close());
      stream.dispose();
      await runs.dispose();
    }
  }));

for (const protocol of ['chat-completions', 'anthropic', 'responses'] as const)
  test(`${protocol} SDK 输入校验失败只保存安全工具错误，不自动执行或发送重复结果`, async () =>
    fixture(async ({ root, store }) => {
      const offering = getOfferingsOfProvider('minimax-cn').find(
        (item) => item.apiModelId === 'MiniMax-M3',
      );
      let requests = 0,
        reads = 0;
      const bodies = [];
      const driver = await createModelDriver(
        { offeringId: offering.id, protocol, apiKey: 'test', baseURL: 'https://local.invalid/v1' },
        undefined,
        {
          fetch: async (_url, init) => {
            requests++;
            bodies.push(JSON.parse(init.body));
            return new Response(
              requests === 1
                ? readProtocolStream(protocol, { file_path: 'notes.txt', offset: 0 })
                : protocolStream(protocol, { chunks: ['参数无效'] }),
              { headers: { 'content-type': 'text/event-stream' } },
            );
          },
        },
      );
      const done = Promise.withResolvers<TerminalEvent>();
      const runs = createRunController({
        store,
        tools: {
          store,
          definitions: [
            createReadTool({
              async read() {
                reads++;
                throw new Error('must not read');
              },
            }),
          ],
        },
        emit(event) {
          if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
            done.resolve(event);
        },
      });
      try {
        const run = await runs.start({
          sessionId: 'session',
          requestKey: 'invalid-sdk',
          content: 'Read',
          modelRef: offering.id,
          workspaceRoot: root,
          loadHistory: async () => [],
          model: driver,
        });
        const end = await done.promise;
        assert.equal(end.status, 'completed', JSON.stringify(end));
        assert.equal(requests, 2);
        assert.equal(reads, 0);
        const part = (await store.getMessage(run.outputMessageId)).parts[0];
        assert.equal(part.tool.status, 'failed');
        assert.equal(part.tool.errorCode, 'read-invalid-input');
        assert.equal((JSON.stringify(bodies[1]).match(/read-invalid-input/g) ?? []).length, 1);
      } finally {
        await runs.dispose();
      }
    }));

for (const mode of ['running', 'saved'])
  test(
    `真实进程中断 ${mode}：结果未知与已保存成功分别恢复，不自动重复执行`,
    { timeout: 15_000 },
    async () => {
      const directory = await mkdtemp(join(tmpdir(), 'limea-read-crash-'));
      const root = join(directory, 'workspace');
      await mkdir(root);
      await writeFile(join(root, 'notes.txt'), '读取快照');
      const databasePath = join(directory, 'limea.sqlite');
      let child, database;
      try {
        child = spawn(
          process.execPath,
          [resolve('tests/fixtures/read-tool-interrupt.ts'), databasePath, migrations, root, mode],
          { stdio: ['ignore', 'pipe', 'pipe'] },
        );
        let output = '';
        const ready = Promise.withResolvers<void>();
        let errors = '';
        child.stderr.on('data', (data) => (errors += data));
        child.stdout.on('data', (data) => {
          output += data;
          if (output.includes(mode === 'running' ? 'READ_RUNNING' : 'RESULT_SAVED'))
            ready.resolve();
        });
        child.on('exit', () => ready.reject(new Error(errors)));
        const exiting = once(child, 'exit');
        await ready.promise;
        child.kill('SIGKILL');
        await exiting;
        child = undefined;
        database = await openTestDatabase({ databasePath, migrationsDirectory: migrations });
        const row = database.db
          .prepare('SELECT execution_id AS id,status FROM tool_executions')
          .get();
        assert.equal(row.status, mode === 'running' ? 'unknown' : 'succeeded');
        const record = database.store.getToolExecution(row.id);
        assert.equal(Boolean(record.result), mode === 'saved');
        if (record.result) assert.match(record.result.content, /读取快照/);
        assert.equal(database.store.listSessions({}).items[0].workspaceRoot, root);
        assert.equal(database.store.getActiveRun('crash'), null);
        assert.equal(database.db.prepare('SELECT count(*) AS n FROM tool_executions').get().n, 1);
        const message = database.store.getMessage(record.messageId);
        assert.equal(message.status, 'interrupted');
        assert.equal(message.parts[0].tool.status, row.status);
      } finally {
        if (child) {
          const exited = once(child, 'exit');
          child.kill('SIGKILL');
          await exited;
        }
        database?.close();
        assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-read-crash-'))));
        await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    },
  );

test('Anthropic Read 后切换 Responses 继续对话，保存的调用结果成对转换，旧签名不跨轮回放', async () =>
  fixture(async ({ root, store, database }) => {
    const offering = getOfferingsOfProvider('minimax-cn').find(
      (item) => item.apiModelId === 'MiniMax-M3',
    );
    const requests = [];
    const gate = { current: Promise.withResolvers<TerminalEvent>() };
    let reads = 0;
    const actual = createFileReader();
    const runs = createRunController({
      store,
      tools: {
        store,
        definitions: [
          createReadTool({
            async read(...args) {
              reads++;
              return actual.read(...args);
            },
          }),
        ],
      },
      emit(event) {
        if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
          gate.current.resolve(event);
      },
    });
    const service = createChatService({
      conversations: store,
      runs,
      createModelDriver: (connection) =>
        createModelDriver(connection, undefined, {
          fetch: async (_url, init) => {
            const body = JSON.parse(init.body);
            requests.push({ protocol: connection.protocol, body });
            return new Response(
              requests.length === 1
                ? readProtocolStream('anthropic', { file_path: 'notes.txt' }, { reasoning: true })
                : protocolStream(connection.protocol, { chunks: ['跨协议回答'] }),
              { headers: { 'content-type': 'text/event-stream' } },
            );
          },
        }),
    });
    try {
      const connection = {
        offeringId: offering.id,
        protocol: 'anthropic' as const,
        apiKey: 'test',
        baseURL: 'https://local.invalid/v1',
      };
      await service.startRun(
        { sessionId: 'session', requestKey: 'cross-first', content: 'Read' },
        connection,
      );
      assert.equal((await gate.current.promise).status, 'completed');
      gate.current = Promise.withResolvers<TerminalEvent>();
      await writeFile(join(root, 'notes.txt'), '现在的文件已经不同');
      await service.startRun(
        { sessionId: 'session', requestKey: 'cross-second', content: '用已有结果总结' },
        { ...connection, protocol: 'responses' },
      );
      assert.equal((await gate.current.promise).status, 'completed');
      assert.equal(reads, 1);
      assert.equal(requests.length, 3);
      const request = requests[2].body;
      assert.match(JSON.stringify(request), /function_call_output/);
      assert.match(JSON.stringify(request), /你好/);
      assert.doesNotMatch(JSON.stringify(request), /private-read-signature|现在的文件已经不同/);
      assert.equal(database.db.prepare('SELECT count(*) AS n FROM tool_executions').get().n, 1);
    } finally {
      await service.dispose();
    }
  }));

test('已有 0002 数据库升级追加 Read 表与工作区，原分块身份和兼容正文保持不变', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-read-migrate-'));
  let database;
  try {
    const old = join(directory, 'old');
    await cp(migrations, old, { recursive: true });
    const manifest = JSON.parse(await readFile(join(old, 'manifest.json'), 'utf8'));
    await writeFile(join(old, 'manifest.json'), JSON.stringify(manifest.slice(0, 2)));
    const path = join(directory, 'limea.sqlite');
    database = await openTestDatabase({ databasePath: path, migrationsDirectory: old });
    database.store.createSession({ sessionId: 'old', title: '原会话' });
    const run = database.store.beginRun({
      sessionId: 'old',
      runId: 'old-run',
      requestKey: 'old',
      inputMessageId: 'old-user',
      outputMessageId: 'old-assistant',
      content: '旧问题',
    });
    database.store.finishRun({
      runId: run.runId,
      revision: 1,
      content: '旧回答😀',
      status: 'completed',
    });
    const before = database.store.getMessage(run.outputMessageId);
    database.close();
    database = undefined;
    database = await openTestDatabase({ databasePath: path, migrationsDirectory: migrations });
    const after = database.store.getMessage(run.outputMessageId);
    assert.equal(after.content, before.content);
    assert.deepEqual(after.parts, before.parts);
    assert.equal(database.store.getSession('old').workspaceRoot, null);
    assert.equal(database.db.prepare('SELECT count(*) AS n FROM tool_executions').get().n, 0);
    const inspection = new DatabaseSync(path, { readOnly: true });
    try {
      assert.deepEqual(inspection.prepare('PRAGMA foreign_key_check').all(), []);
    } finally {
      inspection.close();
    }
  } finally {
    database?.close();
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-read-migrate-'))));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

for (const protocol of ['chat-completions', 'anthropic', 'responses'] as const)
  test(`${protocol} 真实 SDK Read 参数流、结果续答、界面重建和新用户轮次历史配对`, async () =>
    fixture(async ({ root, database, store }) => {
      const offering = getOfferingsOfProvider('minimax-cn').find(
        (item) => item.apiModelId === 'MiniMax-M3',
      );
      const requests = [];
      const driver = await createModelDriver(
        {
          offeringId: offering.id,
          protocol,
          apiKey: 'read-test-only',
          baseURL: 'https://local.invalid/v1',
        },
        undefined,
        {
          fetch: async (_url, init) => {
            const body = JSON.parse(init.body);
            requests.push(body);
            if (requests.length === 2)
              assert.equal(
                database.db.prepare('SELECT status FROM tool_executions').get().status,
                'succeeded',
              );
            return new Response(
              requests.length === 1
                ? readProtocolStream(
                    protocol,
                    { file_path: 'notes.txt' },
                    { reasoning: protocol === 'anthropic' },
                  )
                : protocolStream(protocol, { chunks: ['读取回答'] }),
              { headers: { 'content-type': 'text/event-stream' } },
            );
          },
        },
      );
      const frames = [];
      const stream = createConversationStream({ store, emit: (frame) => frames.push(frame) });
      const terminal = Promise.withResolvers<TerminalEvent>();
      const runs = createRunController({
        store,
        tools: { definitions: [createReadTool(createFileReader())], store },
        emit(event) {
          stream.apply(event);
          if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
            terminal.resolve(event);
        },
      });
      try {
        const run = await runs.start({
          sessionId: 'session',
          requestKey: 'sdk',
          content: '读文件',
          modelRef: offering.id,
          workspaceRoot: root,
          loadHistory: async () => [],
          model: driver,
        });
        const snapshot = await stream.open({ sessionId: 'session', subscriptionId: 'sdk-view' });
        const view = new ConversationView(snapshot);
        await view.initialize();
        const result = await terminal.promise;
        assert.equal(result.status, 'completed', JSON.stringify(result));
        assert.equal(requests.length, 2);
        assert.match(JSON.stringify(requests[1]), /你好/);
        for (const frame of frames)
          if (frame.toSequence > snapshot.sequence) await view.apply(frame);
        const displayed = view.getMessages().find((item) => item.messageId === run.outputMessageId);
        assert.equal(displayed.content, '读取回答');
        assert.equal(displayed.parts.find((p) => p.kind === 'tool').tool.status, 'succeeded');
        assert.doesNotMatch(JSON.stringify(displayed), /private-read-signature/);
        if (protocol === 'anthropic')
          assert.match(JSON.stringify(requests[1]), /private-read-signature/);
        const service = createChatService({
          conversations: store,
          runs,
          createModelDriver: async () => driver,
        });
        const next = await service.startRun(
          { sessionId: 'session', requestKey: 'followup', content: '再总结' },
          { offeringId: offering.id, protocol, apiKey: 'test' },
        );
        for (let n = 0; n < 100 && (await store.getRun(next.run.runId)).status === 'running'; n++)
          await new Promise((resolve) => setTimeout(resolve, 5));
        assert.equal((await store.getRun(next.run.runId)).status, 'completed');
        assert.match(JSON.stringify(requests.at(-1)), /你好/);
        assert.doesNotMatch(JSON.stringify(requests.at(-1)), /private-read-signature/);
        view.close();
      } finally {
        stream.dispose();
        await runs.dispose();
      }
    }));

function seededReadPage(
  filePath: string,
  startLine: number,
  endLine: number,
  content: string,
  nextOffset: number | null,
  truncated: boolean,
  revision = 'b'.repeat(64),
): ReadResult {
  return {
    type: 'text',
    filePath,
    content,
    startLine,
    endLine,
    nextOffset,
    truncated,
    truncationReason: truncated ? 'lines' : null,
    isPartialView: false,
    sizeBytes: Buffer.byteLength(content),
    mtimeMs: 1000,
    revision,
  };
}

function seededLines(startLine: number, count: number, width: number): string {
  return Array.from(
    { length: count },
    (_, index) => `${startLine + index}\t${'x'.repeat(width)}`,
  ).join('\n');
}

async function seedRunTools(
  store: ConversationStore,
  runId: string,
  tools: { name: 'Read' | 'shell'; input: Record<string, unknown>; result: unknown }[],
) {
  const stepId = `${runId}-step`;
  const messageId = `${runId}-out`;
  await store.beginRun({
    sessionId: 'session',
    runId,
    requestKey: runId,
    inputMessageId: `${runId}-in`,
    outputMessageId: messageId,
    content: '读取并执行',
    modelRef: 'test/model',
  });
  await store.beginModelStep({ runId, stepId, ordinal: 0 });
  const parts: ChatMessagePart[] = [];
  const executionIds: string[] = [];
  for (let ordinal = 0; ordinal < tools.length; ordinal++) {
    const item = tools[ordinal]!;
    const executionId = `${runId}-exec-${ordinal}`;
    executionIds.push(executionId);
    const callId = `${runId}-call-${ordinal}`;
    const partId = `${runId}-part-${ordinal}`;
    const inputText = JSON.stringify(item.input);
    parts.push({
      kind: 'tool',
      state: 'complete',
      ordinal,
      partId,
      text: inputText,
      startedAt: 1,
      endedAt: 2,
      tool: {
        name: item.name,
        executionId,
        stepId,
        callId,
        status: 'input-streaming',
        inputText,
        startedAt: null,
        finishedAt: null,
      },
    });
    await store.beginTool({
      name: item.name,
      executionId,
      runId,
      stepId,
      callId,
      messageId,
      partId,
      ordinal,
      revision: ordinal + 1,
      parts,
    });
  }
  await store.finishModelStep(stepId);
  for (let ordinal = 0; ordinal < tools.length; ordinal++) {
    const item = tools[ordinal]!;
    const executionId = executionIds[ordinal]!;
    await store.queueTool({ executionId, input: item.input as never });
    await store.claimTool(executionId);
    await store.finishTool({
      executionId,
      status: 'succeeded',
      result: item.result as never,
    });
  }
  await store.finishRun({
    runId,
    revision: tools.length + 1,
    parts: (await store.getMessage(messageId))!.parts,
    status: 'completed',
  });
}

function seededCommandResult(executionId: string, stdout: string): CommandResult {
  return {
    type: 'command',
    executionId,
    jobId: null,
    status: 'exited',
    exitCode: 0,
    terminationReason: null,
    cleanupState: 'not-required',
    shell: {
      id: 'shell',
      dialect: 'pwsh',
      file: 'pwsh.exe',
      args: [],
      name: 'PowerShell',
      version: '7',
      platform: 'win32',
    },
    stdout,
    stderr: '',
    stdoutBytes: Buffer.byteLength(stdout),
    stderrBytes: 0,
    persistedBytes: Buffer.byteLength(stdout),
    captureTruncated: false,
    viewTruncated: false,
    stdoutPath: null,
    stderrPath: null,
    logVersion: 'v1',
    startedAt: 1,
    finishedAt: 2,
    deadlineAt: null,
  };
}

test('Read 快照的模型可见完整性：单页、多页续读、视图截断与预算降级', async () =>
  fixture(async ({ store }) => {
    const small = seededReadPage('small.txt', 1, 1, '1\tok', null, false);
    await seedRunTools(store, 'small-run', [
      { name: 'Read', input: { file_path: 'small.txt' }, result: small },
    ]);
    const smallSnapshot = await store.getLatestReadSnapshot({
      sessionId: 'session',
      filePath: 'small.txt',
    });
    assert.equal(smallSnapshot?.modelViewVisible, true);
    assert.equal(smallSnapshot?.modelViewComplete, true);
    assert.equal(smallSnapshot?.content, '1\tok');

    const bigContent = seededLines(1, 100, 800);
    const bigRaw = seededReadPage('big.txt', 1, 100, bigContent, null, false);
    await seedRunTools(store, 'big-run', [
      { name: 'Read', input: { file_path: 'big.txt' }, result: bigRaw },
    ]);
    const bigSnapshot = await store.getLatestReadSnapshot({
      sessionId: 'session',
      filePath: 'big.txt',
    });
    assert.equal(bigSnapshot?.modelViewVisible, false);
    assert.equal(bigSnapshot?.modelViewComplete, false);
    // 原始记录保持不变，模型视图只影响发送给模型的内容。
    assert.equal(bigSnapshot?.content, bigContent);

    const page1Content = seededLines(1, 100, 400);
    const page2Content = seededLines(101, 100, 400);
    await seedRunTools(store, 'multi-run', [
      {
        name: 'Read',
        input: { file_path: 'multi.txt' },
        result: seededReadPage('multi.txt', 1, 100, page1Content, 101, true),
      },
      {
        name: 'Read',
        input: { file_path: 'multi.txt', offset: 101 },
        result: seededReadPage('multi.txt', 101, 200, page2Content, null, false),
      },
    ]);
    const multiSnapshot = await store.getLatestReadSnapshot({
      sessionId: 'session',
      filePath: 'multi.txt',
    });
    assert.equal(multiSnapshot?.startLine, 101);
    assert.equal(multiSnapshot?.modelViewVisible, true);
    assert.equal(multiSnapshot?.modelViewComplete, true);

    await seedRunTools(store, 'gap-run', [
      {
        name: 'Read',
        input: { file_path: 'gap.txt' },
        result: seededReadPage('gap.txt', 1, 100, page1Content, 101, true),
      },
      {
        name: 'Read',
        input: { file_path: 'gap.txt', offset: 102 },
        result: seededReadPage('gap.txt', 102, 200, seededLines(102, 99, 400), null, false),
      },
    ]);
    const gapSnapshot = await store.getLatestReadSnapshot({
      sessionId: 'session',
      filePath: 'gap.txt',
    });
    assert.equal(gapSnapshot?.modelViewVisible, true);
    assert.equal(gapSnapshot?.modelViewComplete, false);

    await seedRunTools(store, 'view-truncated-run', [
      {
        name: 'Read',
        input: { file_path: 'pages.txt' },
        result: seededReadPage('pages.txt', 1, 100, seededLines(1, 100, 800), 101, true),
      },
      {
        name: 'Read',
        input: { file_path: 'pages.txt', offset: 101 },
        result: seededReadPage('pages.txt', 101, 110, seededLines(101, 10, 10), null, false),
      },
    ]);
    const pagesSnapshot = await store.getLatestReadSnapshot({
      sessionId: 'session',
      filePath: 'pages.txt',
    });
    assert.equal(pagesSnapshot?.modelViewVisible, true);
    assert.equal(pagesSnapshot?.modelViewComplete, false);

    const budgetTarget = seededReadPage('budget.txt', 1, 40, seededLines(1, 40, 500), null, false);
    await seedRunTools(store, 'budget-run', [
      ...Array.from({ length: 4 }, (_, index) => {
        const executionId = `budget-run-exec-${index}`;
        return {
          name: 'shell' as const,
          input: { command: `echo ${index}` },
          result: seededCommandResult(executionId, `${index}${'a'.repeat(45000)}`),
        };
      }),
      { name: 'Read', input: { file_path: 'budget.txt' }, result: budgetTarget },
    ]);
    const budgetSnapshot = await store.getLatestReadSnapshot({
      sessionId: 'session',
      filePath: 'budget.txt',
    });
    assert.equal(budgetSnapshot?.modelViewVisible, false);
    assert.equal(budgetSnapshot?.modelViewComplete, false);
    assert.equal(budgetSnapshot?.content, budgetTarget.content);

    const pruneTarget = seededReadPage('prune.txt', 1, 30, seededLines(1, 30, 600), null, false);
    await seedRunTools(store, 'prune-run', [
      { name: 'Read', input: { file_path: 'prune.txt' }, result: pruneTarget },
    ]);
    const beforePrune = await store.getLatestReadSnapshot({
      sessionId: 'session',
      filePath: 'prune.txt',
    });
    assert.equal(beforePrune?.modelViewVisible, true);
    assert.equal(beforePrune?.modelViewComplete, true);
    await store.markToolResultsPruned({
      sessionId: 'session',
      executionIds: ['prune-run-exec-0'],
    });
    const prunedSnapshot = await store.getLatestReadSnapshot({
      sessionId: 'session',
      filePath: 'prune.txt',
    });
    assert.equal(prunedSnapshot?.modelViewVisible, false);
    assert.equal(prunedSnapshot?.modelViewComplete, false);
    assert.equal(prunedSnapshot?.content, pruneTarget.content);
  }));

test('Write/Edit 按模型可见完整性校验 Read 快照', async () =>
  fixture(async ({ root }) => {
    await writeFile(join(root, 'target.txt'), 'alpha\nbeta\n');
    const reader = createFileReader();
    const scopeBase = { workspaceRoot: root, signal: new AbortController().signal };
    const read = await reader.read({ file_path: 'target.txt' }, scopeBase);
    const files = createFileMutationStore();
    const write = createWriteTool(files);
    const edit = createEditTool(files);
    const toolScope = {
      ...scopeBase,
      approvedFile: read.filePath,
      sessionId: 'session',
      runId: 'run',
      messageId: 'message',
      executionId: 'exec',
      stepId: 'step',
    };
    await assert.rejects(
      write.execute(
        { file_path: 'target.txt', content: 'replacement\n' },
        { ...toolScope, latestReadSnapshot: { ...read, modelViewComplete: false } },
      ),
      (error: { code?: string }) => error.code === 'file-read-partial',
    );
    // 连续多页读取完整覆盖文件时，最后一页的模型可见完整性可授权整文件覆盖。
    const multiPageSnapshot = {
      ...read,
      content: '2\tbeta',
      startLine: 2,
      endLine: 2,
      modelViewComplete: true,
    };
    const written = await write.execute(
      { file_path: 'target.txt', content: 'replacement\n' },
      { ...toolScope, latestReadSnapshot: multiPageSnapshot },
    );
    assert.equal((written as FileMutationResult).action, 'overwritten');
    assert.equal(await readFile(join(root, 'target.txt'), 'utf8'), 'replacement\n');
    // 视图截断（未显式标记时按同一投影判断）也算不完整。
    await assert.rejects(
      write.execute(
        { file_path: 'target.txt', content: 'again\n' },
        {
          ...toolScope,
          latestReadSnapshot: {
            ...read,
            content: `1\t${'x'.repeat(70000)}`,
            endLine: 1,
          },
        },
      ),
      (error: { code?: string }) => error.code === 'file-read-partial',
    );
    await assert.rejects(
      edit.execute(
        { file_path: 'target.txt', old_string: 'missing', new_string: 'new' },
        { ...toolScope, latestReadSnapshot: { ...read, modelViewVisible: false } },
      ),
      (error: { code?: string }) => error.code === 'file-read-partial',
    );
    // 即使 old_string 能匹配原始内容，被裁剪或检查点覆盖的 Read 也不可再授权 Edit。
    await assert.rejects(
      edit.execute(
        { file_path: 'target.txt', old_string: 'replacement', new_string: 'new' },
        { ...toolScope, latestReadSnapshot: { ...read, modelViewVisible: false } },
      ),
      (error: { code?: string }) => error.code === 'file-read-partial',
    );
    assert.equal(await readFile(join(root, 'target.txt'), 'utf8'), 'replacement\n');
    // 只是未从第 1 行完整覆盖、但当前页本身完整可见时，Edit 仍按未命中处理。
    await assert.rejects(
      edit.execute(
        { file_path: 'target.txt', old_string: 'missing', new_string: 'new' },
        {
          ...toolScope,
          latestReadSnapshot: {
            ...read,
            content: '2\tbeta',
            startLine: 2,
            endLine: 2,
            modelViewVisible: true,
            modelViewComplete: false,
          },
        },
      ),
      (error: { code?: string }) => error.code === 'file-match-not-found',
    );
  }));
