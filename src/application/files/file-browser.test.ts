import assert from 'node:assert/strict';
import { createFileBrowserSystem } from '../../infrastructure/filesystem/file-browser-system.ts';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm, symlink, rename } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { createFileBrowserService } from './file-browser-service.ts';
import type { FileBrowserSystem } from '../ports/file-browser-system.ts';
import { createFileNameSearch } from '../../infrastructure/filesystem/file-name-search.ts';
import { createFileHighlighter } from '../../infrastructure/filesystem/file-highlight.ts';
import { readBrowserPreview } from '../../infrastructure/filesystem/file-browser-io.ts';
import {
  normalizeRelativePath,
  relativePathSchema,
  selectSubscriptionPaths,
  isNewerWatchStatus,
  fileEventSchema,
  previewResultSchema,
  type FileContext,
  type OpenFileView,
  type DirectorySnapshot,
  type PreviewResult,
  type FileEvent,
  type HighlightResult,
  type FileSearchResult,
} from '../../shared/contracts/files.ts';

async function eventually(check: () => boolean, timeout = 5000) {
  const end = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > end) throw new Error('condition timed out');
    await delay(20);
  }
}
async function fixture(wrapSystem = (system: FileBrowserSystem) => system) {
  const root = await mkdtemp(join(tmpdir(), 'limea-file-browser-'));
  const events: FileEvent[] = [];
  let available = true;
  const service = createFileBrowserService({
    system: wrapSystem(
      createFileBrowserSystem({
        highlightWorkerPath: resolve('out/main/highlight-worker.cjs'),
        searchResourcesDirectory: resolve('out/main/search-resources'),
      }),
    ),
    epoch: 'test-epoch',
    resolveWorkspace: async () => {
      if (!available) throw new Error('workspace revoked');
      return { root };
    },
    emit: (event) => events.push(event),
  });
  const open = async () => {
    const view = (await service.request(
      { type: 'openView', workspaceId: 'workspace', generation: 1, requestId: randomUUID() },
      'test-epoch',
    )) as OpenFileView;
    const context: FileContext = {
      backendEpoch: view.backendEpoch,
      viewId: view.viewId,
      generation: view.generation,
      requestId: randomUUID(),
    };
    const request = (type: string, input: Record<string, unknown> = {}) =>
      service.request({ ...context, requestId: randomUUID(), type, ...input }, 'test-epoch');
    return { view, context, request };
  };
  return {
    root,
    events,
    service,
    open,
    revoke: () => {
      available = false;
    },
    async close() {
      await service.dispose();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('外部打开只解析当前工作区根与真实普通文件', async () => {
  const f = await fixture();
  try {
    const folder = join(f.root, '文档');
    const path = join(folder, '说明 #%.md');
    await mkdir(folder);
    await writeFile(path, '文件');
    await symlink(
      folder,
      join(f.root, 'linked'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const active = await f.open();
    await active.request('ackSnapshot', {
      initialSnapshotId: active.view.initialSnapshotId,
      initialSequence: 0,
    });
    const open = (relativePath: string, application = 'file-manager') =>
      active.request('openExternally', { relativePath, application });
    assert.deepEqual(await open('.'), { path: f.root, kind: 'directory' });
    assert.deepEqual(await open('文档/说明 #%.md', 'vscode'), { path, kind: 'file' });
    await assert.rejects(open('文档'), { code: 'not-regular-file' });
    await assert.rejects(open('linked/说明 #%.md'), { code: 'path-denied' });
    await assert.rejects(open('../outside.txt'), { code: 'invalid-input' });
    await assert.rejects(open('.', 'other-app'), { code: 'invalid-input' });
    await rm(path);
    await assert.rejects(open('文档/说明 #%.md'), { code: 'entry-missing' });
  } finally {
    await f.close();
  }
});

test('外部打开在解析期间拒绝被替换的文件和已关闭的视图', async () => {
  let onInspection: (() => Promise<void> | void) | undefined;
  const f = await fixture((system) => ({
    ...system,
    async inspectExternalTarget(root, relativePath) {
      const inspection = await system.inspectExternalTarget(root, relativePath);
      const change = onInspection;
      onInspection = undefined;
      await change?.();
      return inspection;
    },
  }));
  try {
    const target = join(f.root, 'file.txt');
    await writeFile(target, 'first');
    const active = await f.open();
    await active.request('ackSnapshot', {
      initialSnapshotId: active.view.initialSnapshotId,
      initialSequence: 0,
    });
    const open = () =>
      active.request('openExternally', { relativePath: 'file.txt', application: 'file-manager' });

    onInspection = async () => {
      await rename(target, join(f.root, 'previous.txt'));
      await writeFile(target, 'second');
    };
    await assert.rejects(open(), { code: 'version-changed' });

    let disposed: Promise<unknown> | undefined;
    onInspection = () => {
      disposed = active.request('disposeView');
    };
    await assert.rejects(open(), { code: 'view-closed' });
    assert.ok(disposed);
    await disposed;
  } finally {
    await f.close();
  }
});

test('文件视图撤权后停止监听且不转发原目录的文件名', async () => {
  const f = await fixture();
  try {
    const active = await f.open();
    await active.request('ackSnapshot', {
      initialSnapshotId: active.view.initialSnapshotId,
      initialSequence: 0,
    });
    f.events.length = 0;
    f.revoke();
    await assert.rejects(
      active.request('syncSubscriptions', {
        subscriptionRevision: 1,
        directories: ['.'],
      }),
      { code: 'workspace-changed' },
    );
    await writeFile(join(f.root, 'after-revocation.txt'), 'hidden');
    await eventually(() => f.service.diagnostics().activeViews === 0);
    assert.deepEqual(
      f.events.flatMap(({ changes }) => changes),
      [{ type: 'view-invalidated', reason: 'workspace-changed' }],
    );
  } finally {
    await f.close();
  }
});

test('路径规范、订阅预算与监听状态的两层旧版本保护', () => {
  assert.equal(normalizeRelativePath(''), '.');
  assert.equal(normalizeRelativePath('./中文//😀/'), '中文/😀');
  assert.equal(normalizeRelativePath('src\\组件\\', 'win32'), 'src/组件');
  for (const path of ['..', 'a/../b', '/x', 'C:/x', '\\\\host\\x', 'a\0b'])
    assert.throws(() => normalizeRelativePath(path, 'win32'));
  for (const path of ['', './x', 'a//b', 'a/', 'a\\b', 'x:ads'])
    assert.equal(relativePathSchema.safeParse(path).success, false);
  assert.equal(normalizeRelativePath('A/a'), 'A/a');
  const selected = selectSubscriptionPaths(
    Array.from({ length: 1100 }, (_, i) => `folder-${i}`),
    'active/deep/file.ts',
  );
  assert.equal(selected.length, 1024);
  assert.deepEqual(selected.slice(0, 3), ['.', 'active', 'active/deep']);
  const watched = {
    relativePath: '.',
    watchState: 'watched' as const,
    subscriptionRevision: 3,
    statusRevision: 9,
  };
  assert.equal(
    isNewerWatchStatus({ ...watched, subscriptionRevision: 2, statusRevision: 99 }, watched, 3),
    false,
  );
  assert.equal(
    isNewerWatchStatus({ ...watched, statusRevision: 8, watchState: 'snapshot-only' }, watched, 3),
    false,
  );
  assert.equal(
    isNewerWatchStatus({ ...watched, statusRevision: 10, watchState: 'error' }, watched, 3),
    true,
  );
});

test('只读预览处理多字节分页、BOM、二进制、不支持编码与超长行', async () => {
  const f = await fixture();
  try {
    const original = '中文😀\r\n'.repeat(5000);
    await writeFile(join(f.root, 'utf8.txt'), '\ufeff' + original);
    let position = { byteOffset: 0, startLine: 1 },
      combined = '',
      windows = 0;
    for (;;) {
      const read = await readBrowserPreview(
        f.root,
        'utf8.txt',
        position,
        new AbortController().signal,
      );
      assert.ok('content' in read.result);
      combined += read.result.content;
      windows++;
      assert.ok(Buffer.byteLength(read.result.content) <= 256 * 1024);
      if (!read.next) break;
      position = read.next;
    }
    assert.equal(windows, 3);
    assert.equal(combined, original);
    await writeFile(join(f.root, 'binary'), Buffer.from([0, 1, 2, 3]));
    assert.equal(
      (
        await readBrowserPreview(
          f.root,
          'binary',
          { byteOffset: 0, startLine: 1 },
          new AbortController().signal,
        )
      ).result.kind,
      'binary',
    );
    await writeFile(join(f.root, 'utf16'), Buffer.from([0xff, 0xfe, 0x61, 0]));
    assert.equal(
      (
        await readBrowserPreview(
          f.root,
          'utf16',
          { byteOffset: 0, startLine: 1 },
          new AbortController().signal,
        )
      ).result.kind,
      'unsupported',
    );
    await writeFile(join(f.root, 'gbk'), Buffer.from([0xd6, 0xd0, 0xce, 0xc4]));
    assert.equal(
      (
        await readBrowserPreview(
          f.root,
          'gbk',
          { byteOffset: 0, startLine: 1 },
          new AbortController().signal,
        )
      ).result.kind,
      'unsupported',
    );
    await writeFile(join(f.root, 'long'), '😀'.repeat(100_000));
    const long = (
      await readBrowserPreview(
        f.root,
        'long',
        { byteOffset: 0, startLine: 1 },
        new AbortController().signal,
      )
    ).result;
    assert.ok('content' in long);
    assert.equal(long.kind, 'truncated');
    assert.equal(long.reason, 'long-line');
    assert.ok(Buffer.byteLength(long.content) <= 8192);
    // 引号和反斜杠在通信中会膨胀，限制的是序列化后的窗口而非原始字节。
    await writeFile(join(f.root, 'escaped.txt'), ('"\\'.repeat(4000) + '\n').repeat(40));
    const escaped = (
      await readBrowserPreview(
        f.root,
        'escaped.txt',
        { byteOffset: 0, startLine: 1 },
        new AbortController().signal,
      )
    ).result;
    assert.equal(previewResultSchema.safeParse(escaped).success, true);
    assert.ok(Buffer.byteLength(JSON.stringify(escaped)) <= 256 * 1024);
    await writeFile(join(f.root, 'large.txt'), 'line with 中文😀\n'.repeat(600_000));
    const large = await readBrowserPreview(
      f.root,
      'large.txt',
      { byteOffset: 0, startLine: 1 },
      new AbortController().signal,
    );
    assert.ok(large.result.size >= 10 * 1024 * 1024);
    assert.equal(large.result.kind, 'truncated');
    assert.ok('content' in large.result && large.result.content.length < 256 * 1024);
    assert.ok(large.next);
    await writeFile(join(f.root, 'large.txt'), 'replaced');
    await assert.rejects(
      readBrowserPreview(f.root, 'large.txt', large.next, new AbortController().signal),
      { code: 'version-changed' },
    );
    if (process.platform === 'win32') {
      await writeFile(join(f.root, 'MixedCase.txt'), 'case');
      const mixed = await readBrowserPreview(
        f.root,
        'mixedcase.TXT',
        { byteOffset: 0, startLine: 1 },
        new AbortController().signal,
      );
      assert.equal(mixed.result.relativePath, 'MixedCase.txt');
    }
  } finally {
    await f.close();
  }
});

test('根快照确认、真实失效事件、跨视图预览绑定与退出后资源归零', { timeout: 30_000 }, async () => {
  const f = await fixture();
  try {
    await mkdir(join(f.root, 'src'));
    await writeFile(join(f.root, 'src', 'data.json'), '{"名称":"中文😀🚀"}\r\n');
    const a = await f.open();
    await assert.rejects(a.request('listDirectory', { relativePath: '.' }), {
      code: 'invalid-input',
    });
    await assert.rejects(
      a.request('ackSnapshot', { initialSnapshotId: 'wrong', initialSequence: 0 }),
      { code: 'invalid-input' },
    );
    await writeFile(join(f.root, 'before-ack.txt'), 'queued');
    await delay(250);
    assert.equal(f.events.length, 0);
    await a.request('ackSnapshot', {
      initialSnapshotId: a.view.initialSnapshotId,
      initialSequence: a.view.initialSequence,
    });
    await eventually(() =>
      f.events.some((event) =>
        event.changes.some((change) => change.type === 'directory-invalidated'),
      ),
    );
    for (const event of f.events) assert.equal(fileEventSchema.safeParse(event).success, true);
    const sync = (await a.request('syncSubscriptions', {
      subscriptionRevision: 1,
      directories: ['.', 'src'],
    })) as { appliedRevision: number; watchStatuses: unknown[] };
    assert.equal(sync.appliedRevision, 1);
    assert.equal('snapshots' in sync, false);
    const directory = (await a.request('listDirectory', {
      relativePath: 'src',
    })) as DirectorySnapshot;
    assert.equal(directory.entries[0]?.relativePath, 'src/data.json');
    const preview = (await a.request('readPreview', {
      relativePath: 'src/data.json',
    })) as PreviewResult;
    const highlight = (await a.request('highlightPreview', {
      previewId: preview.previewId,
    })) as HighlightResult;
    assert.equal(highlight.kind, 'highlighted', JSON.stringify(highlight));
    if (highlight.kind === 'highlighted' && 'content' in preview)
      for (const token of highlight.tokens.flat())
        assert.equal(
          preview.content.slice(token.offset, token.offset + token.content.length),
          token.content,
        );
    const b = await f.open();
    await b.request('ackSnapshot', {
      initialSnapshotId: b.view.initialSnapshotId,
      initialSequence: 0,
    });
    await assert.rejects(b.request('highlightPreview', { previewId: preview.previewId }), {
      code: 'version-changed',
    });
    await writeFile(join(f.root, 'src', 'data.json'), '{"changed":true}');
    await eventually(() =>
      f.events.some((event) =>
        event.changes.some((change) => change.type === 'preview-invalidated'),
      ),
    );
    await assert.rejects(a.request('highlightPreview', { previewId: preview.previewId }), {
      code: 'version-changed',
    });
    await assert.rejects(
      f.service.request(
        { ...a.context, type: 'listDirectory', relativePath: '.', backendEpoch: 'old-epoch' },
        'test-epoch',
      ),
      { code: 'backend-restarted' },
    );
    await assert.rejects(a.request('listDirectory', { relativePath: '../outside' }), {
      code: 'invalid-input',
    });
    await a.request('disposeView');
    await b.request('disposeView');
    const diagnostics = f.service.diagnostics();
    assert.equal(diagnostics.activeViews, 0);
    assert.equal(diagnostics.physicalWatchers, 0);
    assert.equal(diagnostics.pendingRequests, 0);
    assert.equal(diagnostics.highlightWorkers, 0);
    const count = f.events.length;
    await writeFile(join(f.root, 'after-dispose'), 'none');
    await delay(250);
    assert.equal(f.events.length, count);
  } finally {
    await f.close();
  }
});

test(
  '代码高亮冷启动覆盖类型与组件语法，重复切换后仍返回当前窗口的标记',
  { timeout: 30_000 },
  async () => {
    const f = await fixture();
    const sources = {
      'platform.ts': [
        "import { platform } from 'node:os';",
        "type OS = 'windows' | 'macos' | 'linux' | 'unknown';",
        'interface OSInfo { os: OS; label: string; supported: boolean }',
        'export function detectOS(): OSInfo {',
        '  const names: Record<string, OS> = { win32: "windows", darwin: "macos", linux: "linux" };',
        '  const os = names[platform()] ?? "unknown";',
        '  return { os, label: `系统：${os} 😀`, supported: os !== "unknown" };',
        '}',
        '',
      ].join('\r\n'),
      'card.tsx': [
        "import { useMemo } from 'react';",
        'interface Props { name: string; active?: boolean }',
        'export function Card({ name, active = true }: Props) {',
        '  const label = useMemo(() => `你好 ${name} 😀`, [name]);',
        '  return <section data-active={active} style={{ color: "#abcdef" }}>',
        '    <h1>{label}</h1><button onClick={() => console.log(name)}>查看</button>',
        '  </section>;',
        '}',
        '',
      ].join('\n'),
    };
    try {
      for (const [path, content] of Object.entries(sources))
        await writeFile(join(f.root, path), content);
      const view = await f.open();
      await view.request('ackSnapshot', {
        initialSnapshotId: view.view.initialSnapshotId,
        initialSequence: view.view.initialSequence,
      });
      for (const path of ['platform.ts', 'card.tsx', 'platform.ts', 'card.tsx']) {
        const preview = (await view.request('readPreview', {
          relativePath: path,
        })) as PreviewResult;
        const highlight = (await view.request('highlightPreview', {
          previewId: preview.previewId,
        })) as HighlightResult;
        assert.equal(highlight.kind, 'highlighted', `${path}: ${JSON.stringify(highlight)}`);
        assert.equal(highlight.previewId, preview.previewId);
        assert.equal(highlight.fileVersion, preview.fileVersion);
        if (highlight.kind === 'highlighted' && 'content' in preview) {
          assert.ok(new Set(highlight.tokens.flat().map((token) => token.color)).size > 1);
          for (const token of highlight.tokens.flat())
            assert.equal(
              preview.content.slice(token.offset, token.offset + token.content.length),
              token.content,
            );
          assert.equal(
            highlight.tokens.map((line) => line.map((token) => token.content).join('')).join('\n'),
            preview.content.replaceAll('\r\n', '\n'),
          );
        }
        assert.equal(f.service.diagnostics().highlightWorkers, 0);
      }
    } finally {
      await f.close();
    }
  },
);

test('高亮计算超时与取消均等待线程退出', { timeout: 15_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-highlight-timeout-'));
  const script = join(root, 'worker.cjs');
  const highlighter = createFileHighlighter(script);
  try {
    await writeFile(
      script,
      `const { parentPort } = require('node:worker_threads');
parentPort.postMessage({ type: 'ready' });
parentPort.once('message', () => { while (true) {} });`,
    );
    await writeFile(join(root, 'sample.ts'), 'export const value = 42;\n');
    const { result: preview } = await readBrowserPreview(
      root,
      'sample.ts',
      { byteOffset: 0, startLine: 1 },
      new AbortController().signal,
    );
    const timeout = await highlighter.highlight(preview, new AbortController().signal);
    assert.equal(timeout.kind, 'plain');
    if (timeout.kind === 'plain') assert.equal(timeout.reason, 'timeout');
    assert.equal(highlighter.count(), 0);
    const controller = new AbortController();
    const pending = highlighter.highlight(preview, controller.signal);
    await eventually(() => highlighter.count() === 1);
    controller.abort();
    const cancelled = await pending;
    assert.equal(cancelled.kind, 'plain');
    if (cancelled.kind === 'plain') assert.equal(cancelled.reason, 'cancelled');
    assert.equal(highlighter.count(), 0);
  } finally {
    await highlighter.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('链接拒绝跟随，搜索复用忽略规则且普通目录排除依赖与产物', async () => {
  const f = await fixture();
  const outside = await mkdtemp(join(tmpdir(), 'limea-file-outside-'));
  try {
    await writeFile(join(outside, 'secret.txt'), 'secret');
    await symlink(
      outside,
      join(f.root, 'linked'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    for (const dir of ['src', 'node_modules', '.git', 'dist']) {
      await mkdir(join(f.root, dir));
      await writeFile(join(f.root, dir, 'needle.txt'), dir);
    }
    await writeFile(join(f.root, '.gitignore'), '.env\n');
    await writeFile(join(f.root, '.env'), 'hidden');
    const a = await f.open();
    await a.request('ackSnapshot', {
      initialSnapshotId: a.view.initialSnapshotId,
      initialSequence: 0,
    });
    assert.equal(
      a.view.rootSnapshot.entries.find((entry) => entry.name === 'linked')?.kind,
      'symlink',
    );
    await assert.rejects(a.request('readPreview', { relativePath: 'linked/secret.txt' }), {
      code: 'path-denied',
    });
    const search = (await a.request('searchFiles', { query: 'needle' })) as FileSearchResult;
    assert.deepEqual(search.results, ['src/needle.txt']);
    assert.equal(search.kind, 'complete');
    const hidden = (await a.request('searchFiles', { query: '.env' })) as FileSearchResult;
    assert.equal(hidden.results.length, 0);
  } finally {
    await f.close();
    await rm(outside, { recursive: true, force: true });
  }
});

test('共享扫描取消单个消费者保留其他结果，局部权限失败返回 partial，最后退出无进程', async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-shared-search-'));
  const script = join(root, 'engine.cjs');
  await writeFile(
    script,
    "process.stdout.write('alpha.txt\\0');setTimeout(()=>{process.stdout.write('beta.txt\\0');process.stderr.write('unreadable (os error 5)');process.exitCode=2;},400);",
  );
  const search = createFileNameSearch(undefined, {
    resolveEngine: async () => process.execPath,
    spawn: (engine) => spawn(engine, [script], { stdio: 'pipe', windowsHide: true }),
  });
  try {
    const a = new AbortController(),
      b = new AbortController();
    const first = search.search('workspace', root, 'alpha', undefined, a.signal);
    const rejected = assert.rejects(first, { code: 'cancelled' });
    await eventually(() => search.diagnostics().rgChildren === 1);
    const second = search.search('workspace', root, 'beta', undefined, b.signal);
    assert.equal(search.diagnostics().consumers, 2);
    a.abort();
    const result = await second;
    await rejected;
    assert.equal(result.kind, 'partial');
    assert.equal(result.reason, 'permission');
    assert.deepEqual(result.results, ['beta.txt']);
    assert.equal(search.diagnostics().rgChildren, 0);
    assert.equal(search.diagnostics().consumers, 0);
    assert.equal(search.diagnostics().candidateBytes, 0);
    const last = new AbortController();
    const pending = search.search('workspace', root, 'alpha', undefined, last.signal);
    const cancelled = assert.rejects(pending, { code: 'cancelled' });
    await eventually(() => search.diagnostics().rgChildren === 1);
    last.abort();
    await cancelled;
    assert.equal(search.diagnostics().rgChildren, 0);
  } finally {
    await search.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('未确认的根快照超时释放，已移出根的目录句柄不继续监听', { timeout: 15_000 }, async () => {
  const f = await fixture();
  const outside = await mkdtemp(join(tmpdir(), 'limea-file-moved-'));
  try {
    const unacknowledged = await f.open();
    await eventually(() => f.service.diagnostics().activeViews === 0, 6500);
    await assert.rejects(unacknowledged.request('listDirectory', { relativePath: '.' }), {
      code: 'view-closed',
    });
    await mkdir(join(f.root, 'src'));
    await writeFile(join(f.root, 'src', 'file.txt'), 'inside');
    const a = await f.open();
    await a.request('ackSnapshot', {
      initialSnapshotId: a.view.initialSnapshotId,
      initialSequence: 0,
    });
    await a.request('syncSubscriptions', { subscriptionRevision: 1, directories: ['.', 'src'] });
    await a.request('listDirectory', { relativePath: 'src' });
    await rename(join(f.root, 'src'), join(outside, 'moved'));
    await eventually(() => f.service.diagnostics().physicalWatchers === 1);
    await assert.rejects(a.request('readPreview', { relativePath: 'src/file.txt' }), {
      code: 'entry-missing',
    });
    const count = f.events.length;
    await delay(300);
    const settled = f.events.length;
    assert.ok(settled >= count);
    await writeFile(join(outside, 'moved', 'file.txt'), 'outside');
    await delay(300);
    assert.equal(f.events.length, settled);
  } finally {
    await f.close();
    await rm(outside, { recursive: true, force: true });
  }
});
