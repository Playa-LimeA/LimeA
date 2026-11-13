import assert from 'node:assert/strict';
import { createFileBrowserSystem } from '../../infrastructure/filesystem/file-browser-system.ts';
import test from 'node:test';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createFileBrowserService } from './file-browser-service.ts';
import {
  readBrowserPreview,
  fileIdentity,
} from '../../infrastructure/filesystem/file-browser-io.ts';
import {
  createFileLineIndex,
  createFileSeekQueue,
} from '../../infrastructure/filesystem/file-line-seek.ts';
import {
  FILE_LIMITS,
  fileRequestSchema,
  previewResultSchema,
  type FileLocation,
  type OpenFileView,
  type PreviewResult,
} from '../../shared/contracts/files.ts';

const signal = () => new AbortController().signal;
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'limea-line-reference-'));
  const lineIndex = createFileLineIndex();
  return {
    root,
    lineIndex,
    async read(location?: FileLocation, name = 'file.txt') {
      return (
        await readBrowserPreview(root, name, { byteOffset: 0, startLine: 1 }, signal(), {
          location,
          lineIndex,
        })
      ).result;
    },
    close: () => rm(root, { recursive: true, force: true }),
  };
}

test('定位请求限制正整数、范围、上下文与游标互斥', () => {
  const base = {
    type: 'readPreview',
    backendEpoch: 'e',
    viewId: 'v',
    generation: 1,
    requestId: 'r',
    relativePath: 'src/中文.ts',
  };
  assert.equal(
    fileRequestSchema.safeParse({
      ...base,
      location: { line: 5000, endLine: 5020, contextBefore: 0 },
    }).success,
    true,
  );
  for (const location of [
    { line: 0 },
    { line: 1.5 },
    { line: Number.MAX_SAFE_INTEGER + 1 },
    { line: 42, endLine: 1 },
    { line: 1, contextBefore: 21 },
    { line: 1, contextBefore: -1 },
  ])
    assert.equal(fileRequestSchema.safeParse({ ...base, location }).success, false);
  assert.equal(
    fileRequestSchema.safeParse({ ...base, cursor: 'c', location: { line: 1 } }).success,
    false,
  );
});

test('深行窗口准确包含5000行及范围，BOM/CRLF/中文与尾换行不造行', async () => {
  const f = await fixture();
  try {
    const lines = Array.from({ length: 8000 }, (_, i) => `第${i + 1}行 中文😀`);
    await writeFile(join(f.root, 'file.txt'), '\ufeff' + lines.join('\r\n') + '\r\n');
    const result = await f.read({ line: 5000, endLine: 5020 });
    assert.ok('content' in result);
    assert.equal(result.startLine, 4980);
    assert.equal(result.lineCount, 2000);
    assert.equal(result.content.split('\n')[20], lines[4999] + '\r');
    assert.deepEqual(result.location, {
      kind: 'located',
      requestedLine: 5000,
      requestedEndLine: 5020,
      resolvedStartLine: 5000,
      resolvedEndLine: 5020,
      rangeComplete: true,
    });
    assert.equal(previewResultSchema.safeParse(result).success, true);
    const noContext = await f.read({ line: 5000, endLine: 8000, contextBefore: 0 });
    assert.ok('content' in noContext);
    assert.equal(noContext.startLine, 5000);
    assert.equal(noContext.lineCount, 2000);
    assert.deepEqual(noContext.location, {
      kind: 'located',
      requestedLine: 5000,
      requestedEndLine: 8000,
      resolvedStartLine: 5000,
      resolvedEndLine: 6999,
      rangeComplete: false,
    });
    const end = await f.read({ line: 8000, endLine: 9000, contextBefore: 0 });
    assert.ok('content' in end);
    assert.equal(end.lineCount, 1);
    assert.equal(end.content, lines[7999] + '\r\n');
    assert.equal(end.location?.kind, 'located');
    if (end.location?.kind === 'located') assert.equal(end.location.resolvedEndLine, 8000);
    const out = await f.read({ line: 8001 });
    assert.ok('content' in out);
    assert.deepEqual(out.location, {
      kind: 'line-out-of-range',
      requestedLine: 8001,
      totalLines: 8000,
    });
    for (const [text, count] of [
      ['', 0],
      ['\ufeff', 0],
      ['\n', 1],
      ['x\n', 1],
      ['x', 1],
      ['x\n\n', 2],
    ] as const) {
      await writeFile(join(f.root, 'file.txt'), text);
      const whole = await f.read();
      assert.ok('content' in whole);
      assert.equal(whole.lineCount, count);
      const missing = await f.read({ line: count + 1 });
      assert.ok('content' in missing);
      assert.deepEqual(missing.location, {
        kind: 'line-out-of-range',
        requestedLine: count + 1,
        totalLines: count,
      });
    }
  } finally {
    await f.close();
  }
});

test('上下文超长时收缩到目标，目标超长行截断仍是一个真实逻辑行', async (t) => {
  const f = await fixture();
  try {
    await writeFile(
      join(f.root, 'file.txt'),
      'x'.repeat(2 * 1024 * 1024) + '\n第二行😀\n' + '😀'.repeat(10_000),
    );
    const target = await f.read({ line: 2 });
    assert.ok('content' in target);
    assert.equal(target.startLine, 2);
    assert.ok(target.content.startsWith('第二行😀\n'));
    assert.equal(target.location?.kind, 'located');
    const long = await f.read({ line: 3, contextBefore: 0 });
    assert.ok('content' in long);
    assert.equal(long.lineCount, 1);
    assert.equal(long.reason, 'long-line');
    assert.equal(long.location?.kind, 'located');
    assert.equal(previewResultSchema.safeParse(long).success, true);
    await writeFile(join(f.root, 'file.txt'), 'x'.repeat(9000) + '\n目标行\n');
    const smallerContext = await f.read({ line: 2 });
    assert.ok('content' in smallerContext);
    assert.equal(smallerContext.startLine, 2);
    assert.equal(smallerContext.content, '目标行\n');
    await writeFile(
      join(f.root, 'file.txt'),
      'x'.repeat(9000) + '\n' + 'y'.repeat(2 * 1024 * 1024),
    );
    let previewReadBytes = () => 0;
    const tracked = {
      ...f.lineIndex,
      async seek(...args: Parameters<typeof f.lineIndex.seek>) {
        const result = await f.lineIndex.seek(...args);
        const spy = t.mock.method(args[0].handle, 'read');
        previewReadBytes = () =>
          spy.mock.calls.reduce((sum, call) => sum + Number((call.arguments as unknown[])[2]), 0);
        return result;
      },
    };
    const boundedRead = await readBrowserPreview(
      f.root,
      'file.txt',
      { byteOffset: 0, startLine: 1 },
      signal(),
      { location: { line: 2 }, lineIndex: tracked },
    );
    assert.ok('content' in boundedRead.result && boundedRead.result.location?.kind === 'located');
    assert.ok(previewReadBytes() <= FILE_LIMITS.scanBytes);
    await writeFile(join(f.root, 'file.txt'), 'line\n'.repeat(2000) + 'x'.repeat(9000));
    const bounded = await f.read();
    assert.ok('content' in bounded);
    assert.equal(bounded.lineCount, 2000);
    assert.equal(bounded.reason, 'lines');
    assert.equal(previewResultSchema.safeParse(bounded).success, true);
  } finally {
    await f.close();
  }
});

test('字节与执行预算返回未能定位，索引在身份变化后不重用', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.root, 'file.txt'), 'x'.repeat(FILE_LIMITS.seekScanBytes + 65536));
    const limited = await f.read({ line: 2 });
    assert.ok('content' in limited);
    assert.deepEqual(limited.location, {
      kind: 'seek-limited',
      requestedLine: 2,
      reason: 'byte-budget',
    });
    assert.equal('totalLines' in limited.location!, false);
    const queued = await readBrowserPreview(
      f.root,
      'file.txt',
      { byteOffset: 0, startLine: 1 },
      signal(),
      { location: { line: 5000 }, seekLimited: 'queue-timeout' },
    );
    assert.ok('content' in queued.result);
    assert.equal(queued.result.startLine, 1);
    assert.deepEqual(queued.result.location, {
      kind: 'seek-limited',
      requestedLine: 5000,
      reason: 'queue-timeout',
    });
    await assert.rejects(
      readBrowserPreview(f.root, 'file.txt', { byteOffset: 0, startLine: 1 }, signal(), {
        expectedRootIdentity: 'another-root',
      }),
      { code: 'workspace-changed' },
    );
    await writeFile(join(f.root, 'file.txt'), 'x\n'.repeat(6000));
    let ticks = 0;
    const timedIndex = createFileLineIndex(() => (ticks++ ? FILE_LIMITS.seekExecutionMs + 1 : 0));
    const timed = await readBrowserPreview(
      f.root,
      'file.txt',
      { byteOffset: 0, startLine: 1 },
      signal(),
      { location: { line: 5000 }, lineIndex: timedIndex },
    );
    assert.ok('content' in timed.result);
    assert.deepEqual(timed.result.location, {
      kind: 'seek-limited',
      requestedLine: 5000,
      reason: 'scan-time-budget',
    });
    const found = await f.read({ line: 5000 });
    assert.ok('content' in found && found.location?.kind === 'located');
    assert.ok(f.lineIndex.diagnostics().seekIndexFiles > 0);
    await writeFile(join(f.root, 'file.txt'), 'replacement\n');
    const changed = await f.read({ line: 5000 });
    assert.ok('content' in changed);
    assert.deepEqual(changed.location, {
      kind: 'line-out-of-range',
      requestedLine: 5000,
      totalLines: 1,
    });
    assert.ok(f.lineIndex.diagnostics().seekIndexBytes <= FILE_LIMITS.seekIndexBytes);
  } finally {
    await f.close();
  }
});

test('定位共用安全句柄，扫描后替换文件失败且旧身份偏移不登记', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.root, 'file.txt'), 'before\n'.repeat(6000));
    const replacing = {
      ...f.lineIndex,
      async seek(...args: Parameters<typeof f.lineIndex.seek>) {
        const result = await f.lineIndex.seek(...args);
        await writeFile(join(f.root, 'file.txt'), 'changed\n');
        return result;
      },
    };
    await assert.rejects(
      readBrowserPreview(f.root, 'file.txt', { byteOffset: 0, startLine: 1 }, signal(), {
        location: { line: 5000 },
        lineIndex: replacing,
      }),
      { code: 'version-changed' },
    );
    assert.equal(f.lineIndex.diagnostics().seekIndexFiles, 0);
    for (const [name, bytes, expected] of [
      ['binary', Buffer.from([0, 1, 2]), 'binary'],
      ['utf16', Buffer.from([0xff, 0xfe, 0x61, 0]), 'unsupported'],
      ['gbk', Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), 'unsupported'],
    ] as const) {
      await writeFile(join(f.root, name), bytes);
      assert.equal((await f.read({ line: 5000 }, name)).kind, expected);
    }
    const cancelled = new AbortController();
    cancelled.abort(new Error('stop'));
    await assert.rejects(
      readBrowserPreview(f.root, 'file.txt', { byteOffset: 0, startLine: 1 }, cancelled.signal, {
        location: { line: 5000 },
      }),
      /stop/,
    );
  } finally {
    await f.close();
  }
});

test('定位队列最多两个执行，每视图仅最新等待，独立等待超时与取消释放', async () => {
  const queue = createFileSeekQueue();
  const first = await queue.acquire('a', signal());
  const second = await queue.acquire('b', signal());
  assert.equal(typeof first, 'function');
  assert.equal(typeof second, 'function');
  const a = new AbortController();
  const stale = queue.acquire('c', a.signal);
  const cancelled = assert.rejects(stale, { code: 'cancelled' });
  const latest = queue.acquire('c', signal());
  await cancelled;
  assert.deepEqual(queue.diagnostics(), { activeSeeks: 2, queuedSeeks: 1 });
  if (typeof first === 'function') first();
  const third = await latest;
  assert.equal(typeof third, 'function');
  const began = performance.now();
  assert.equal(await queue.acquire('d', signal()), 'queue-timeout');
  assert.ok(performance.now() - began >= FILE_LIMITS.seekQueueMs - 30);
  const waiting = new AbortController();
  const aborted = queue.acquire('e', waiting.signal);
  const rejected = assert.rejects(aborted, /stop/);
  waiting.abort(new Error('stop'));
  await rejected;
  if (typeof second === 'function') second();
  if (typeof third === 'function') third();
  assert.deepEqual(queue.diagnostics(), { activeSeeks: 0, queuedSeeks: 0 });
});

test('缓存按文件数与内存淘汰，只登记最终核验通过的索引', async () => {
  const f = await fixture();
  try {
    for (let i = 0; i < FILE_LIMITS.seekIndexFiles + 3; i++) {
      const path = join(f.root, `index-${i}.txt`);
      await writeFile(path, 'line\n'.repeat(1000));
      const handle = await open(path, 'r');
      try {
        const info = await handle.stat();
        const result = await f.lineIndex.seek({
          handle,
          key: path,
          identity: fileIdentity(info),
          size: info.size,
          bom: 0,
          line: 900,
          contextBefore: 20,
          signal: signal(),
        });
        result.commit();
      } finally {
        await handle.close();
      }
    }
    assert.equal(f.lineIndex.diagnostics().seekIndexFiles, FILE_LIMITS.seekIndexFiles);
    assert.ok(f.lineIndex.diagnostics().seekIndexBytes <= FILE_LIMITS.seekIndexBytes);
  } finally {
    await f.close();
  }
});

test('服务真正重读撤销旧预览身份，取消定位与视图退出归零', async () => {
  const f = await fixture();
  const service = createFileBrowserService({
    system: createFileBrowserSystem({
      highlightWorkerPath: resolve('out/main/highlight-worker.cjs'),
    }),
    epoch: 'epoch',
    resolveWorkspace: async () => ({ root: f.root }),
    emit() {},
  });
  try {
    await writeFile(join(f.root, 'file.txt'), 'line\n'.repeat(10_000));
    const view = (await service.request(
      { type: 'openView', workspaceId: 'w', generation: 1, requestId: 'open' },
      'epoch',
    )) as OpenFileView;
    const context = { backendEpoch: 'epoch', viewId: view.viewId, generation: 1 };
    const request = (type: string, fields: Record<string, unknown> = {}) =>
      service.request({ ...context, requestId: randomUUID(), type, ...fields }, 'epoch');
    await request('ackSnapshot', { initialSnapshotId: view.initialSnapshotId, initialSequence: 0 });
    const first = (await request('readPreview', {
      relativePath: 'file.txt',
      location: { line: 5000 },
    })) as PreviewResult;
    const second = (await request('readPreview', {
      relativePath: 'file.txt',
      location: { line: 5000 },
    })) as PreviewResult;
    assert.notEqual(first.previewId, second.previewId);
    await assert.rejects(request('highlightPreview', { previewId: first.previewId }), {
      code: 'version-changed',
    });
    const pending = request('readPreview', {
      requestId: 'cancel-me',
      relativePath: 'file.txt',
      location: { line: Number.MAX_SAFE_INTEGER },
    });
    const rejected = assert.rejects(pending, { code: 'cancelled' });
    await request('cancelRequest', { targetRequestId: 'cancel-me' });
    await rejected;
    await writeFile(join(f.root, 'file.txt'), 'x'.repeat(FILE_LIMITS.seekScanBytes + 65536));
    const waitForExecution = async () => {
      const end = performance.now() + 3000;
      while (service.diagnostics().activeSeeks === 0) {
        assert.ok(performance.now() < end, '定位必须实际取得执行位');
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    };
    const superseded = request('readPreview', {
      relativePath: 'file.txt',
      location: { line: 5000 },
    });
    const supersededRejected = assert.rejects(superseded, { code: 'cancelled' });
    await waitForExecution();
    const latest = (await request('readPreview', {
      relativePath: 'file.txt',
      location: { line: 1 },
    })) as PreviewResult;
    await supersededRejected;
    assert.ok('content' in latest && latest.location?.kind === 'located');
    const closing = request('readPreview', { relativePath: 'file.txt', location: { line: 5000 } });
    const closed = assert.rejects(closing, { code: 'view-closed' });
    await waitForExecution();
    await request('disposeView');
    await closed;
    assert.equal(service.diagnostics().activeSeeks, 0);
    assert.equal(service.diagnostics().queuedSeeks, 0);
    assert.equal(service.diagnostics().pendingRequests, 0);
  } finally {
    await service.dispose();
    await f.close();
  }
});
