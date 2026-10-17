import { MAX_RUN_TOOL_CALLS } from '../out/execution/harness/ports/tool-store.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm, symlink, readFile, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { getOfferingsOfProvider } from '@limea/model-catalog';
import { createFileReader } from '../out/execution/infrastructure/filesystem/file-reader.js';
import { createFileMutationStore } from '../out/execution/infrastructure/filesystem/file-mutation-store.js';
import { canonicalWorkspace } from '../out/execution/infrastructure/filesystem/workspace-path.js';
import { createReadTool } from '../out/execution/harness/tools/builtin/read.js';
import {
  createEditTool,
  createWriteTool,
} from '../out/execution/harness/tools/builtin/file-mutations.js';
import { createToolPermissions } from '../out/execution/application/conversations/tool-permissions.js';
import { createRunController } from '../out/execution/harness/index.js';
import { createModelDriver } from '../out/execution/backend/bootstrap/model-driver.js';
import { createChatService } from '../out/execution/application/conversations/chat-service.js';
import { createConversationStream } from '../out/execution/application/conversations/conversation-stream.js';
import { ConversationView } from '../out/execution/ui/default/features/chat/message-events.js';
import { openDatabase } from '../out/storage/infrastructure/database/open-database.js';
import { protocolStream } from './fixtures/model-protocol-stream.mjs';
import { readProtocolStream } from './fixtures/read-protocol-stream.mjs';

const migrations = resolve('src/infrastructure/database/migrations');
// 独立只读连接检查真实提交，不给生产接口增加测试入口。
async function openTestDatabase(options) {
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
async function fixture(action) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-read-'));
  const root = join(directory, 'workspace');
  await mkdir(root);
  await writeFile(join(root, 'notes.txt'), '你好😀\r\n第二行\nthird\n');
  const dbpath = join(directory, 'limea.sqlite');
  let database, runs;
  try {
    database = await openTestDatabase({ databasePath: dbpath, migrationsDirectory: migrations });
    database.store.createSession({ sessionId: 'session', title: 'Read测试' });
    database.store.setSessionWorkspace({
      sessionId: 'session',
      workspaceRoot: await canonicalWorkspace(root),
    });
    const store = Object.fromEntries(
      Object.keys(database.store).map((name) => [
        name,
        async (...args) => database.store[name](...args),
      ]),
    );
    const events = [],
      waiters = [];
    const create = (model, options = {}) => {
      runs = createRunController({
        store,
        tools: {
          definitions: options.definitions ?? [
            createReadTool(options.reader ?? createFileReader()),
          ],
          store: options.toolStore ?? store,
          ...(options.authorize ? { authorize: options.authorize } : {}),
          ...(options.release ? { release: options.release } : {}),
        },
        emit(event) {
          events.push(event);
          options.emit?.(event);
          if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
            waiters.splice(0).forEach((waiter) => waiter.resolve(event));
        },
      });
      return {
        runs,
        start: (runOptions = {}) =>
          runs.start({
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
          const pending = Promise.withResolvers();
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
async function* callEvents(input = { file_path: 'notes.txt' }, id = 'call') {
  const json = JSON.stringify(input);
  yield { type: 'tool-input-start', id, name: 'Read' };
  yield { type: 'tool-input-delta', id, delta: json.slice(0, 8) };
  yield { type: 'tool-input-delta', id, delta: json.slice(8) };
  yield { type: 'tool-input-end', id };
  yield { type: 'tool-call', id, name: 'Read', input };
}
async function* namedCallEvents(name, input, id = 'call') {
  const json = JSON.stringify(input);
  yield { type: 'tool-input-start', id, name };
  yield { type: 'tool-input-delta', id, delta: json };
  yield { type: 'tool-input-end', id };
  yield { type: 'tool-call', id, name, input };
}
function textEvents(text = '读取完成') {
  return [{ type: 'text-delta', delta: text }, { type: 'finish' }];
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
        (error) => error.code === 'read-path-denied',
      );
    await assert.rejects(
      reader.read({ file_path: root }, scope),
      (error) => error.code === 'read-not-regular-file',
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
    assert.ok(output.nextOffset > 1);
    for (const [name, data, code] of [
      ['binary', Buffer.from([0, 1, 2]), 'read-binary-file'],
      ['invalid', Buffer.from([255]), 'read-unsupported-encoding'],
      ['huge-line', 'x'.repeat(262145), 'read-line-too-large'],
      ['test.pdf', '%PDF', 'read-binary-file'],
    ]) {
      await writeFile(join(root, name), data);
      await assert.rejects(reader.read({ file_path: name }, scope), (error) => error.code === code);
    }
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      reader.read({ file_path: 'notes.txt' }, { workspaceRoot: root, signal: controller.signal }),
      (error) => error.code === 'read-cancelled',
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
          const tool = database.db.prepare('SELECT status,result_json FROM tool_executions').get();
          assert.equal(tool.status, 'succeeded');
          assert.match(tool.result_json, /你好/);
          assert.match(JSON.stringify(input.messages), /tool-result/);
          yield* textEvents();
        }
      },
    };
    const runner = create(model, {
      reader: {
        async read(...args) {
          reads++;
          const record = database.db.prepare('SELECT status FROM tool_executions').get();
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
    assert.equal(message.content, '读取完成');
    assert.deepEqual(
      message.parts.map((p) => p.kind),
      ['tool', 'text'],
    );
    const view = message.parts[0].tool;
    assert.equal(view.status, 'succeeded');
    assert.equal('content' in view.result, false);
    const snapshot = await store.getLatestReadSnapshot({
      sessionId: 'session',
      filePath: view.result.filePath,
    });
    assert.equal(snapshot.content, '1\t你好😀\n2\t第二行\n3\tthird');
    assert.match(snapshot.revision, /^[a-f0-9]{64}$/);
    assert.equal(
      (await store.getToolExecution(view.executionId)).result.content,
      '1\t你好😀\n2\t第二行\n3\tthird',
    );
    assert.equal((await store.claimTool(view.executionId)).claimed, false);
    const count = database.db.prepare('SELECT count(*) AS n FROM tool_executions').get().n;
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
    const permissions = createToolPermissions(store);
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
    };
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
    assert.deepEqual(
      message.parts.filter((part) => part.kind === 'tool').map((part) => part.tool.name),
      ['Read', 'Edit'],
    );
    const edit = message.parts.find((part) => part.tool?.name === 'Edit').tool;
    assert.equal(edit.status, 'succeeded');
    assert.equal(edit.result.action, 'edited');
    assert.deepEqual(edit.result.lineChanges, { added: 1, removed: 1 });
    assert.deepEqual((await store.getToolExecution(edit.executionId)).result.lineChanges, {
      added: 1,
      removed: 1,
    });
    const approval = database.db
      .prepare(
        'SELECT access_mode AS accessMode,status,automatic FROM tool_approvals WHERE execution_id=?',
      )
      .get(edit.executionId);
    assert.equal(approval.accessMode, 'write');
    assert.equal(approval.status, 'approved');
    assert.equal(approval.automatic, 1);
  }));
test('半截参数与用户停止不执行；模型步骤中断、调用取消且已接收参数保留', async () =>
  fixture(async ({ create, store }) => {
    const started = Promise.withResolvers();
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
      },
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
    const part = (await store.getMessage(run.outputMessageId)).parts[0];
    assert.equal(part.text, '{"file_path":"notes');
    assert.equal(part.tool.status, 'cancelled');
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
      },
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
  ])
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
      });
      const run = await runner.start();
      assert.equal((await runner.terminal()).status, 'completed');
      const part = (await store.getMessage(run.outputMessageId)).parts[0];
      assert.equal(part.tool.status, 'failed');
      assert.equal(part.tool.errorCode, errorCode);
      assert.equal((await store.getToolExecution(part.tool.executionId)).result, null);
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
    const part = (await store.getMessage(run.outputMessageId)).parts[0];
    assert.equal(part.state, 'truncated');
    assert.equal(Buffer.byteLength(part.text), 16_384);
  }));
test('达到工具预算后最终步骤禁用新工具；同一调用 ID 跨步骤仍有独立执行标识', async () =>
  fixture(async ({ create, database }) => {
    let requests = 0;
    const runner = create({
      toolsSupported: true,
      async *stream(input) {
        requests++;
        if (requests <= MAX_RUN_TOOL_CALLS) {
          yield* callEvents({ file_path: 'notes.txt', offset: 1, limit: 1 }, 'same-id');
          yield { type: 'finish', toolCalls: true };
        } else {
          assert.equal(input.allowToolCalls, false);
          yield* textEvents('完成四次读取');
        }
      },
    });
    await runner.start();
    assert.equal((await runner.terminal()).status, 'completed');
    assert.equal(requests, MAX_RUN_TOOL_CALLS + 1);
    assert.equal(
      database.db.prepare('SELECT count(*) AS n FROM tool_executions').get().n,
      MAX_RUN_TOOL_CALLS,
    );
    assert.equal(
      database.db.prepare('SELECT count(DISTINCT execution_id) AS n FROM tool_executions').get().n,
      MAX_RUN_TOOL_CALLS,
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
      database.db.prepare('SELECT status FROM tool_executions').get().status,
      'succeeded',
    );
    assert.equal((await store.getMessage(run.outputMessageId)).parts[0].tool.status, 'succeeded');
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
    const generated = Promise.withResolvers(),
      generationGate = Promise.withResolvers(),
      executing = Promise.withResolvers(),
      readGate = Promise.withResolvers(),
      done = Promise.withResolvers();
    const frames = [];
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
            async read(...args) {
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
    const views = [];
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
      assert.equal(first.getMessages().at(-1).parts[0].tool.status, 'input-streaming');
      generationGate.resolve();
      await executing.promise;
      assert.equal(
        database.db.prepare('SELECT status FROM tool_executions').get().status,
        'running',
      );
      const snapshot2 = await stream.open({ sessionId: 'session', subscriptionId: 'second' });
      const second = new ConversationView(snapshot2);
      views.push(second);
      await second.initialize();
      assert.equal(second.getMessages().at(-1).parts[0].tool.status, 'running');
      readGate.resolve();
      assert.equal((await done.promise).status, 'completed');
      for (const [view, snapshot] of [
        [first, snapshot1],
        [second, snapshot2],
      ]) {
        for (const frame of frames)
          if (
            frame.subscriptionId === snapshot.subscriptionId &&
            frame.toSequence > snapshot.sequence
          )
            await view.apply(frame);
        const message = view.getMessages().at(-1);
        assert.equal(message.parts.filter((part) => part.kind === 'tool').length, 1);
        assert.equal(message.parts[0].text, '{"file_path":"notes.txt"}');
        assert.equal(message.parts[0].tool.status, 'succeeded');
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
      const executionId = (await store.getMessage(run.outputMessageId)).parts[0].tool.executionId;
      await writeFile(join(root, 'notes.txt'), '文件已经变化');
      assert.match(
        (await service.getToolResult({ sessionId: 'session', executionId })).content,
        /你好/,
      );
      assert.equal(reads, 1);
      await assert.rejects(
        service.getToolResult({ sessionId: 'other', executionId }),
        (error) => error.code === 'tool-missing',
      );
    } finally {
      generationGate.resolve();
      readGate.resolve();
      views.forEach((view) => view.close());
      stream.dispose();
      await runs.dispose();
    }
  }));

for (const protocol of ['chat-completions', 'anthropic', 'responses'])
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
      const done = Promise.withResolvers();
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
          [resolve('tests/fixtures/read-tool-interrupt.mjs'), databasePath, migrations, root, mode],
          { stdio: ['ignore', 'pipe', 'pipe'] },
        );
        let output = '';
        const ready = Promise.withResolvers();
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
    const gate = { current: Promise.withResolvers() };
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
        protocol: 'anthropic',
        apiKey: 'test',
        baseURL: 'https://local.invalid/v1',
      };
      await service.startRun(
        { sessionId: 'session', requestKey: 'cross-first', content: 'Read' },
        connection,
      );
      assert.equal((await gate.current.promise).status, 'completed');
      gate.current = Promise.withResolvers();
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

for (const protocol of ['chat-completions', 'anthropic', 'responses'])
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
      const terminal = Promise.withResolvers();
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
