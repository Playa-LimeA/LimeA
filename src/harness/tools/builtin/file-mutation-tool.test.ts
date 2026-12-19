import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createFileReader } from '../../../../out/execution/infrastructure/filesystem/file-reader.js';
import { createFileMutationStore } from '../../../../out/execution/infrastructure/filesystem/file-mutation-store.js';
import {
  createEditTool,
  createWriteTool,
} from '../../../../out/execution/harness/tools/builtin/file-mutations.js';
import {
  fileMutationResultSchema,
  toolInputMaxBytes,
} from '../../../../out/execution/shared/contracts/tools/file-mutation.js';
import { modelVisibleToolResult } from '../../../../out/execution/shared/contracts/tools/tool.js';
import { pluginToolName } from '../../../plugins/backend/tool-registry.ts';

async function fixture(action) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-file-mutation-'));
  const root = join(directory, 'workspace');
  await mkdir(root);
  try {
    await action({ directory, root });
  } finally {
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-file-mutation-'))));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

const scopeFor = (root) => ({ workspaceRoot: root, signal: new AbortController().signal });

test('旧文件修改结果不含行数统计时仍能读取，新统计拒绝负数', () => {
  const old = {
    type: 'file-mutation',
    action: 'created',
    filePath: 'notes.txt',
    bytesWritten: 0,
  };
  assert.deepEqual(fileMutationResultSchema.parse(old), old);
  assert.equal(
    fileMutationResultSchema.safeParse({ ...old, lineChanges: { added: -1, removed: 0 } }).success,
    false,
  );
});

test('未知工具名不能通过对象原型取得错误的参数容量', () => {
  assert.equal(toolInputMaxBytes('Edit'), 2 * 1024 * 1024);
  assert.equal(toolInputMaxBytes('constructor'), 16 * 1024);
  assert.equal(toolInputMaxBytes(pluginToolName('connectors.notion', 'request_write')), 32 * 1024);
});

test('Edit 和 Write 保存有界行级差异预览，但不把预览重复送入模型上下文', async () =>
  fixture(async ({ root }) => {
    const path = join(root, 'change.ts');
    await writeFile(path, 'first();\nconst before = 1;\nlast();\n');
    const files = createFileMutationStore();
    const scope = scopeFor(root);
    const snapshot = await createFileReader().read({ file_path: 'change.ts' }, scope);
    const edited = await createEditTool(files).execute(
      { file_path: 'change.ts', old_string: 'const before = 1;', new_string: 'const after = 2;' },
      { ...scope, approvedFile: snapshot.filePath, latestReadSnapshot: snapshot },
    );
    assert.deepEqual(edited.lineChanges, { added: 1, removed: 1 });
    assert.ok(
      edited.diffPreview?.lines.some(
        (line) => line.kind === 'removed' && line.text === 'const before = 1;',
      ),
    );
    assert.ok(
      edited.diffPreview?.lines.some(
        (line) => line.kind === 'added' && line.text === 'const after = 2;',
      ),
    );
    assert.equal('diffPreview' in modelVisibleToolResult(edited), false);

    const content = Array.from(
      { length: 200 },
      (_, index) => `export const value${index} = ${index};`,
    ).join('\n');
    const created = await createWriteTool(files).execute(
      { file_path: 'generated.ts', content },
      { ...scope, approvedFile: join(root, 'generated.ts') },
    );
    assert.equal(created.action, 'created');
    assert.deepEqual(created.lineChanges, { added: 200, removed: 0 });
    assert.ok(created.diffPreview);
    assert.ok(created.diffPreview.lines.length <= 120);
    assert.equal(created.diffPreview.truncated, true);
    assert.equal('diffPreview' in modelVisibleToolResult(created), false);
  }));

test('Edit requires a fresh Read, uses unique exact matches, and preserves CRLF', async () =>
  fixture(async ({ root }) => {
    const path = join(root, 'notes.txt');
    await writeFile(path, 'alpha\r\nbeta\r\n');
    const files = createFileMutationStore();
    const edit = createEditTool(files);
    const scope = scopeFor(root);
    const snapshot = await createFileReader().read({ file_path: 'notes.txt' }, scope);
    const result = await edit.execute(
      { file_path: 'notes.txt', old_string: 'beta', new_string: 'gamma' },
      { ...scope, approvedFile: snapshot.filePath, latestReadSnapshot: snapshot },
    );
    assert.equal(result.action, 'edited');
    assert.equal(result.replacements, 1);
    assert.deepEqual(result.lineChanges, { added: 1, removed: 1 });
    assert.equal(await readFile(path, 'utf8'), 'alpha\r\ngamma\r\n');
  }));

test('Edit rejects ambiguous matches unless replace_all is explicit', async () =>
  fixture(async ({ root }) => {
    const path = join(root, 'repeat.txt');
    await writeFile(path, 'same and same');
    const files = createFileMutationStore();
    const edit = createEditTool(files);
    const scope = scopeFor(root);
    const snapshot = await createFileReader().read({ file_path: 'repeat.txt' }, scope);
    const input = { file_path: 'repeat.txt', old_string: 'same', new_string: 'new' };
    await assert.rejects(
      edit.execute(input, {
        ...scope,
        approvedFile: snapshot.filePath,
        latestReadSnapshot: snapshot,
      }),
      (error: { code?: string }) => error.code === 'file-match-ambiguous',
    );
    assert.equal(await readFile(path, 'utf8'), 'same and same');
    const result = await edit.execute(
      { ...input, replace_all: true },
      { ...scope, approvedFile: snapshot.filePath, latestReadSnapshot: snapshot },
    );
    assert.equal(result.replacements, 2);
    assert.deepEqual(result.lineChanges, { added: 1, removed: 1 });
    assert.equal(await readFile(path, 'utf8'), 'new and new');
  }));

test('Edit rejects a file changed after Read', async () =>
  fixture(async ({ root }) => {
    const path = join(root, 'stale.txt');
    await writeFile(path, 'before');
    const files = createFileMutationStore();
    const scope = scopeFor(root);
    const snapshot = await createFileReader().read({ file_path: 'stale.txt' }, scope);
    await writeFile(path, 'changed');
    await assert.rejects(
      createEditTool(files).execute(
        { file_path: 'stale.txt', old_string: 'before', new_string: 'after' },
        { ...scope, approvedFile: snapshot.filePath, latestReadSnapshot: snapshot },
      ),
      (error: { code?: string }) => error.code === 'file-read-stale',
    );
    assert.equal(await readFile(path, 'utf8'), 'changed');
  }));

test('Write creates files, but requires a complete fresh Read before replacing one', async () =>
  fixture(async ({ root }) => {
    const path = join(root, 'new.txt');
    const files = createFileMutationStore();
    const write = createWriteTool(files);
    const scope = scopeFor(root);
    const created = await write.execute(
      { file_path: 'new.txt', content: 'first\nsecond\n' },
      { ...scope, approvedFile: path },
    );
    assert.equal(created.action, 'created');
    assert.deepEqual(created.lineChanges, { added: 2, removed: 0 });
    await assert.rejects(
      write.execute(
        { file_path: 'new.txt', content: 'replacement' },
        { ...scope, approvedFile: path },
      ),
      (error: { code?: string }) => error.code === 'file-read-required',
    );
    const reader = createFileReader();
    const partial = await reader.read({ file_path: 'new.txt', limit: 1 }, scope);
    await assert.rejects(
      write.execute(
        { file_path: 'new.txt', content: 'replacement' },
        { ...scope, approvedFile: partial.filePath, latestReadSnapshot: partial },
      ),
      (error: { code?: string }) => error.code === 'file-read-partial',
    );
    const full = await reader.read({ file_path: 'new.txt' }, scope);
    const overwritten = await write.execute(
      { file_path: 'new.txt', content: 'replacement' },
      { ...scope, approvedFile: full.filePath, latestReadSnapshot: full },
    );
    assert.equal(overwritten.action, 'overwritten');
    assert.deepEqual(overwritten.lineChanges, { added: 1, removed: 2 });
    assert.equal(await readFile(path, 'utf8'), 'replacement');
  }));

test('行数按实际变更计算，保留未改行，正确处理空行、空文件及不同换行格式', async () =>
  fixture(async ({ root }) => {
    const files = createFileMutationStore();
    const write = createWriteTool(files);
    const reader = createFileReader();
    const scope = scopeFor(root);
    // 行数统计与正文分开断言：用元组类型把每行的正文与期望统计绑定。
    const cases: [string, string, { added: number; removed: number }][] = [
      ['alpha\nbeta\ngamma\n', 'alpha\nnew\ngamma\nextra\n', { added: 2, removed: 1 }],
      ['one\n\nthree\n', 'one\nthree\n', { added: 0, removed: 1 }],
      ['last line', '', { added: 0, removed: 1 }],
      ['alpha\r\nbeta\r\n', 'alpha\nbeta\n', { added: 0, removed: 0 }],
      ['', '\n', { added: 1, removed: 0 }],
    ];
    for (const [index, [before, after, expected]] of cases.entries()) {
      const path = join(root, `case-${index}.txt`);
      await writeFile(path, before);
      const snapshot = await reader.read({ file_path: path }, scope);
      const result = await write.execute(
        { file_path: path, content: after },
        { ...scope, approvedFile: snapshot.filePath, latestReadSnapshot: snapshot },
      );
      assert.deepEqual(result.lineChanges, expected, `case ${index}`);
      assert.equal(await readFile(path, 'utf8'), after);
    }
    const empty = await write.execute({ file_path: 'empty.txt', content: '' }, scope);
    assert.deepEqual(empty.lineChanges, { added: 0, removed: 0 });
  }));

test('Write never creates parent directories and enforces exact external file grants', async () =>
  fixture(async ({ directory, root }) => {
    const outside = join(directory, 'outside.txt');
    await writeFile(outside, 'old');
    const files = createFileMutationStore();
    const scope = scopeFor(root);
    await assert.rejects(
      files.read(outside, scope),
      (error: { code?: string }) => error.code === 'file-write-path-denied',
    );
    const allowed = { ...scope, allowedFiles: [outside] };
    const snapshot = await files.read(outside, allowed);
    assert.ok(snapshot);
    await files.write(
      { path: outside, content: 'new', expectedRevision: snapshot.revision },
      allowed,
    );
    assert.equal(await readFile(outside, 'utf8'), 'new');
    await assert.rejects(
      files.write(
        { path: join(root, 'missing', 'child.txt'), content: 'x', expectedRevision: null },
        scope,
      ),
      (error: { code?: string }) => error.code === 'file-parent-missing',
    );
  }));

test('Edit and Write reject symbolic link targets', async () =>
  fixture(async ({ directory, root }) => {
    const outside = join(directory, 'outside');
    await mkdir(outside);
    const secret = join(outside, 'secret.txt');
    await writeFile(secret, 'secret');
    await symlink(outside, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(
      createFileMutationStore().read('linked', scopeFor(root)),
      (error: { code?: string }) => error.code === 'file-target-symlink',
    );
    assert.equal(await readFile(secret, 'utf8'), 'secret');
  }));

const changeScope = (root) => ({
  ...scopeFor(root),
  sessionId: 'session',
  runId: 'run',
  messageId: 'assistant',
  executionId: 'execution',
  stepId: 'step',
});

function fakeRecorder(mode = 'ok') {
  const calls = [];
  return {
    calls,
    async begin(input) {
      calls.push(['begin', input]);
      if (mode === 'begin-failed')
        throw Object.assign(new Error('file-change-record-failed'), {
          code: 'file-change-record-failed',
        });
      return { changeId: 'change-1', recordable: true };
    },
    async commit(changeId, path) {
      calls.push(['commit', changeId, path]);
    },
    async abandon(changeId) {
      calls.push(['abandon', changeId]);
    },
    async reconcileRun() {
      return { settled: 0 };
    },
  };
}

test('异步预览中取消时不写入文件，也不创建快照意图', async () =>
  fixture(async ({ root }) => {
    const controller = new AbortController();
    const recorder = fakeRecorder();
    const files = createFileMutationStore();
    const tool = createWriteTool(
      {
        ...files,
        async read() {
          // Abort after the read continuation starts, before the native task can resolve.
          queueMicrotask(() => queueMicrotask(() => controller.abort()));
          return null;
        },
      },
      recorder,
    );
    await assert.rejects(
      tool.execute(
        { file_path: 'new.txt', content: 'line\n'.repeat(4000) },
        { ...changeScope(root), signal: controller.signal },
      ),
      { code: 'file-write-cancelled' },
    );
    assert.deepEqual(recorder.calls, []);
    await assert.rejects(readFile(join(root, 'new.txt')), { code: 'ENOENT' });
  }));

test('达到写入上限的单行仍有截短预览和完整统计', async () =>
  fixture(async ({ root }) => {
    const result = await createWriteTool(createFileMutationStore()).execute(
      { file_path: 'long.txt', content: 'a'.repeat(256 * 1024) },
      scopeFor(root),
    );
    assert.deepEqual(result.lineChanges, { added: 1, removed: 0 });
    assert.equal(result.diffPreview?.truncated, true);
    assert.equal(result.diffPreview?.lines[1]?.text, 'a'.repeat(511) + '…');
  }));

test('写入前先记快照意图，写盘后确认；写失败则标记未生效', async () =>
  fixture(async ({ root }) => {
    const files = createFileMutationStore();
    const recorder = fakeRecorder();
    await writeFile(join(root, 'notes.txt'), 'before\n');
    const scope = changeScope(root);
    const snapshot = await createFileReader().read({ file_path: 'notes.txt' }, scope);
    await createEditTool(files, recorder).execute(
      { file_path: 'notes.txt', old_string: 'before', new_string: 'after' },
      { ...scope, approvedFile: snapshot.filePath, latestReadSnapshot: snapshot },
    );
    assert.deepEqual(
      recorder.calls.map((call) => call[0]),
      ['begin', 'commit'],
    );
    const begin = recorder.calls[0][1];
    assert.equal(begin.path, 'notes.txt');
    assert.equal(begin.absolutePath, join(root, 'notes.txt'));
    assert.equal(begin.beforeContent, 'before\n');
    assert.equal(begin.afterContent, 'after\n');
    assert.equal(begin.beforeRevision, snapshot.revision);
    assert.equal(recorder.calls[1][2], join(root, 'notes.txt'));
    assert.equal(await readFile(join(root, 'notes.txt'), 'utf8'), 'after\n');

    // 写入失败时目标文件未改动，只标记放弃，不产生 committed。
    const fresh = await createFileReader().read({ file_path: 'notes.txt' }, scope);
    const failed = fakeRecorder();
    const refusing = {
      ...files,
      write: async () => {
        throw Object.assign(new Error('file-write-io-failed'), { code: 'file-write-io-failed' });
      },
    };
    await assert.rejects(
      createWriteTool(refusing, failed).execute(
        { file_path: 'notes.txt', content: 'discarded\n' },
        { ...scope, approvedFile: fresh.filePath, latestReadSnapshot: fresh },
      ),
      (error: { code?: string }) => error.code === 'file-write-io-failed',
    );
    assert.deepEqual(
      failed.calls.map((call) => call[0]),
      ['begin', 'abandon'],
    );
    assert.equal(await readFile(join(root, 'notes.txt'), 'utf8'), 'after\n');
  }));

test('记录快照失败时拒绝写入，磁盘保持不变', async () =>
  fixture(async ({ root }) => {
    const recorder = fakeRecorder('begin-failed');
    await assert.rejects(
      createWriteTool(createFileMutationStore(), recorder).execute(
        { file_path: 'guarded.txt', content: 'changed\n' },
        changeScope(root),
      ),
      (error: { code?: string }) => error.code === 'file-change-record-failed',
    );
    await assert.rejects(readFile(join(root, 'guarded.txt'), 'utf8'));
    assert.deepEqual(
      recorder.calls.map((call) => call[0]),
      ['begin'],
    );
  }));
