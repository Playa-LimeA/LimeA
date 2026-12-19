import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { FileViewController } from './file-view-controller.ts';
import { openFileReferenceExternally } from './use-external-file-reference.ts';
import type {
  FileEvent,
  FilesApi,
  FileRequest,
  OpenFileView,
  PreviewResult,
} from '../../../../../shared/contracts/files.ts';

const root: OpenFileView = {
  backendEpoch: 'epoch',
  viewId: 'view',
  generation: 2,
  requestId: 'open',
  initialSnapshotId: 'snapshot',
  initialSequence: 0,
  rootSnapshot: {
    snapshotId: 'snapshot',
    relativePath: '.',
    sourceRevision: 0,
    baseSequence: 0,
    stale: false,
    kind: 'complete',
    entries: [],
    totalCount: 0,
    watchStatus: {
      relativePath: '.',
      watchState: 'watched',
      subscriptionRevision: 0,
      statusRevision: 1,
    },
  },
};
test('首次原始快照落地即确认；旧订阅响应和同代次旧状态不得回滚', async () => {
  let eventListener: ((event: FileEvent) => void) | undefined;
  const calls: FileRequest[] = [];
  const sync = Promise.withResolvers<never>();
  const api: FilesApi['files'] = {
    async request(input) {
      calls.push(input);
      if (input.type === 'openView') return { ...root, generation: input.generation } as never;
      if (input.type === 'ackSnapshot') {
        assert.equal(controller.getSnapshot().status, 'loading');
        assert.equal(controller.getSnapshot().directories.get('.')?.snapshotId, 'snapshot');
        return null as never;
      }
      if (input.type === 'syncSubscriptions') return sync.promise;
      return null as never;
    },
    onEvent(listener) {
      eventListener = listener;
      return () => {
        eventListener = undefined;
      };
    },
  };
  const controller = new FileViewController(api);
  controller.setActive(true, 'workspace');
  await delay(0);
  assert.deepEqual(
    calls.slice(0, 3).map((call) => call.type),
    ['openView', 'ackSnapshot', 'syncSubscriptions'],
  );
  const generation = (calls[0] as { generation: number }).generation;
  eventListener?.({
    backendEpoch: 'epoch',
    viewId: 'view',
    generation,
    sequence: 1,
    changes: [
      {
        type: 'watch-state-changed',
        watchStatus: {
          relativePath: '.',
          watchState: 'watched',
          subscriptionRevision: 1,
          statusRevision: 3,
        },
      },
    ],
  });
  sync.resolve({
    appliedRevision: 1,
    watchStatuses: [
      {
        relativePath: '.',
        watchState: 'snapshot-only',
        reason: 'initializing',
        subscriptionRevision: 1,
        statusRevision: 2,
      },
    ],
  } as never);
  await delay(0);
  assert.equal(controller.getSnapshot().watches.get('.')?.watchState, 'watched');
  controller.setActive(false, 'workspace');
  await delay(0);
  assert.equal(calls.at(-1)?.type, 'disposeView');
  assert.equal(eventListener, undefined);
});

test('收起时尚未返回的 openView 会释放迟到视图，不提交后续请求', async () => {
  const opened = Promise.withResolvers<never>();
  const calls: FileRequest[] = [];
  const controller = new FileViewController({
    request: async (input) => {
      calls.push(input);
      return input.type === 'openView' ? opened.promise : (null as never);
    },
    onEvent: () => () => {},
  });
  controller.setActive(true, 'workspace');
  controller.setActive(false, 'workspace');
  opened.resolve(root as never);
  await delay(0);
  assert.deepEqual(
    calls.map((call) => call.type),
    ['openView', 'disposeView'],
  );
  assert.equal(controller.getSnapshot().status, 'idle');
});

const externalReference = {
  sessionId: 'source-session',
  workspaceId: 'source-workspace',
  relativePath: 'docs/中文 (示例).txt',
  application: 'vscode',
} as const;

test('聊天引用按消息的会话与工作区打开外部文件，失败仍释放视图且不加载预览', async () => {
  const calls: FileRequest[] = [];
  const failure = new Error('external-app-unavailable');
  const files: Pick<FilesApi['files'], 'request'> = {
    async request(input: FileRequest) {
      calls.push(input);
      if (input.type === 'openView') return { ...root, generation: input.generation } as never;
      if (input.type === 'openExternally') throw failure;
      if (input.type === 'disposeView') throw new Error('view-closed');
      return null as never;
    },
  };
  await assert.rejects(
    openFileReferenceExternally(files, externalReference, new AbortController().signal),
    failure,
  );
  assert.deepEqual(
    calls.map(({ type }) => type),
    ['openView', 'ackSnapshot', 'openExternally', 'disposeView'],
  );
  assert.partialDeepStrictEqual(calls, [
    { sessionId: 'source-session', workspaceId: 'source-workspace' },
    { viewId: root.viewId, initialSnapshotId: root.initialSnapshotId },
    { viewId: root.viewId, relativePath: 'docs/中文 (示例).txt', application: 'vscode' },
    { viewId: root.viewId },
  ]);
});

test('外部打开期间切换会话会立即释放已取得的视图，迟到的视图也只释放一次', async () => {
  for (const stage of ['openView', 'ackSnapshot', 'openExternally'] as const) {
    const calls: string[] = [];
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const abort = new AbortController();
    const files: Pick<FilesApi['files'], 'request'> = {
      async request(input: FileRequest) {
        calls.push(input.type);
        if (input.type === stage) {
          started.resolve();
          await finish.promise;
        }
        return (input.type === 'openView' ? root : null) as never;
      },
    };
    const pending = openFileReferenceExternally(files, externalReference, abort.signal);
    await started.promise;
    abort.abort();
    if (stage !== 'openView') assert.equal(calls.at(-1), 'disposeView');
    finish.resolve();
    await pending;
    const stages = ['openView', 'ackSnapshot', 'openExternally'];
    assert.deepEqual(calls, [...stages.slice(0, stages.indexOf(stage) + 1), 'disposeView']);
  }
});

test('外部打开固定本次目标并合并在途点击，切换视图后忽略迟到错误', async () => {
  const requests: FileRequest[] = [];
  let pending = Promise.withResolvers<never>();
  const controller = new FileViewController({
    async request(input: FileRequest) {
      requests.push(input);
      if (input.type === 'openView') return { ...root, generation: input.generation } as never;
      if (input.type === 'syncSubscriptions')
        return { appliedRevision: input.subscriptionRevision, watchStatuses: [] } as never;
      if (input.type === 'openExternally') return pending.promise;
      return null as never;
    },
    onEvent: () => () => {},
  });
  controller.setActive(true, 'workspace');
  await delay(0);
  assert.equal(await controller.openExternally('unselected.ts', 'file-manager'), false);
  const openRoot = controller.openExternally('.', 'vscode');
  assert.equal(controller.getSnapshot().openingExternally, true);
  assert.equal(await controller.openExternally('.', 'file-manager'), false);
  const opens = () => requests.filter((input) => input.type === 'openExternally');
  assert.deepEqual(
    opens().map(({ relativePath, application }) => ({ relativePath, application })),
    [{ relativePath: '.', application: 'vscode' }],
  );
  pending.reject(Object.assign(new Error('no handler'), { code: 'external-app-unavailable' }));
  assert.equal(await openRoot, false);
  assert.deepEqual(controller.getSnapshot().externalOpenError, {
    relativePath: '.',
    code: 'external-app-unavailable',
  });

  pending = Promise.withResolvers<never>();
  const oldRequest = pending;
  const interrupted = controller.openExternally('.', 'file-manager');
  controller.setActive(true, 'other-workspace');
  await delay(0);
  pending = Promise.withResolvers<never>();
  const newViewRequest = controller.openExternally('.', 'file-manager');
  oldRequest.reject(Object.assign(new Error('view closed'), { code: 'view-closed' }));
  assert.equal(await interrupted, false);
  assert.equal(controller.getSnapshot().externalOpenError, null);
  assert.equal(controller.getSnapshot().openingExternally, true);
  pending.resolve(null as never);
  assert.equal(await newViewRequest, true);
  assert.equal(controller.getSnapshot().openingExternally, false);
  controller.dispose();
});

test('外部打开使用已核对的文件路径，适用于二进制和其他编码的预览', async () => {
  const requests: string[] = [];
  let pending = Promise.withResolvers<PreviewResult>();
  const controller = new FileViewController({
    async request(input: FileRequest) {
      if (input.type === 'openView') return { ...root, generation: input.generation } as never;
      if (input.type === 'syncSubscriptions')
        return { appliedRevision: input.subscriptionRevision, watchStatuses: [] } as never;
      if (input.type === 'readPreview') return pending.promise as Promise<never>;
      if (input.type === 'openExternally') requests.push(input.relativePath);
      return null as never;
    },
    onEvent: () => () => {},
  });
  controller.setActive(true, 'workspace');
  await delay(0);

  const first = controller.openFile('ASSET.BIN');
  assert.equal(await controller.openExternally('ASSET.BIN', 'vscode'), false);
  const binary: PreviewResult = {
    previewId: 'asset',
    fileVersion: 'asset-version',
    relativePath: 'Asset.bin',
    kind: 'binary',
    reason: 'nul',
    size: 8,
  };
  pending.resolve(binary);
  await first;
  assert.equal(await controller.openExternally('ASSET.BIN', 'vscode'), true);

  pending = Promise.withResolvers<PreviewResult>();
  const refresh = controller.openFile('Asset.bin');
  assert.equal(controller.getSnapshot().previewLoading, true);
  assert.equal(await controller.openExternally('Asset.bin', 'file-manager'), true);
  pending.resolve(binary);
  await refresh;

  pending = Promise.withResolvers<PreviewResult>();
  const next = controller.openFile('NOTES.TXT');
  assert.equal(controller.canOpenExternally('Asset.bin'), false);
  assert.equal(await controller.openExternally('NOTES.TXT', 'vscode'), false);
  pending.resolve({
    previewId: 'notes',
    fileVersion: 'notes-version',
    relativePath: 'Notes.txt',
    kind: 'unsupported',
    encodingHint: 'UTF-16',
    supportedEncodings: ['UTF-8'],
    size: 8,
  });
  await next;
  assert.equal(await controller.openExternally('NOTES.TXT', 'vscode'), true);
  assert.deepEqual(requests, ['Asset.bin', 'Asset.bin', 'Notes.txt']);
  controller.dispose();
});

test('折叠后移除旧监听降级状态，不能持续误报自动刷新受限', async () => {
  const controller = new FileViewController({
    async request(input: FileRequest) {
      if (input.type === 'openView') return { ...root, generation: input.generation } as never;
      if (input.type === 'syncSubscriptions')
        return {
          appliedRevision: input.subscriptionRevision,
          watchStatuses: input.directories.map((relativePath) => ({
            relativePath,
            watchState: relativePath === '.' ? 'watched' : 'error',
            subscriptionRevision: input.subscriptionRevision,
            statusRevision: input.subscriptionRevision,
            ...(relativePath === '.' ? {} : { reason: 'permission' }),
          })),
        } as never;
      if (input.type === 'listDirectory')
        return { ...root.rootSnapshot, relativePath: input.relativePath } as never;
      return null as never;
    },
    onEvent: () => () => {},
  });
  controller.setActive(true, 'workspace');
  await delay(0);
  controller.setExpanded(new Set(['src']));
  await delay(0);
  assert.equal(controller.getSnapshot().watches.get('src')?.watchState, 'error');
  controller.setExpanded(new Set());
  await delay(0);
  assert.deepEqual([...controller.getSnapshot().watches.keys()], ['.']);
  controller.dispose();
});

test('预览回传实际大小写后关联标签与失效事件，不把 Windows 别名当成另一份内容', async () => {
  let listener: ((event: FileEvent) => void) | undefined;
  let generation = 0;
  const controller = new FileViewController({
    async request(input: FileRequest) {
      if (input.type === 'openView') {
        generation = input.generation;
        return { ...root, generation } as never;
      }
      if (input.type === 'syncSubscriptions')
        return { appliedRevision: input.subscriptionRevision, watchStatuses: [] } as never;
      if (input.type === 'readPreview')
        return {
          previewId: 'preview',
          fileVersion: 'version',
          relativePath: 'Src/File.txt',
          kind: 'text',
          content: 'case',
          size: 4,
          startLine: 1,
          encoding: 'UTF-8',
          language: 'text',
        } as never;
      if (input.type === 'highlightPreview')
        return {
          previewId: 'preview',
          fileVersion: 'version',
          kind: 'plain',
          reason: 'language',
        } as never;
      return null as never;
    },
    onEvent(callback) {
      listener = callback;
      return () => {
        listener = undefined;
      };
    },
  });
  controller.setActive(true, 'workspace');
  await delay(0);
  await controller.openFile('src/file.TXT');
  assert.equal(controller.getSnapshot().current, 'Src/File.txt');
  assert.deepEqual(controller.getSnapshot().tabs, ['Src/File.txt']);
  listener?.({
    backendEpoch: 'epoch',
    viewId: 'view',
    generation,
    sequence: 1,
    changes: [
      {
        type: 'preview-invalidated',
        relativePath: 'Src/File.txt',
        fileVersion: 'version',
        reason: 'change',
      },
    ],
  });
  assert.equal(controller.getSnapshot().previewStale, true);
  controller.dispose();
});

type ReadRequest = Extract<FileRequest, { type: 'readPreview' }>;
function textPreview(input: ReadRequest, previewId: string = crypto.randomUUID()): PreviewResult {
  const line = input.location?.line ?? 1;
  const startLine = Math.max(1, line - (input.location?.contextBefore ?? 20));
  return {
    previewId,
    fileVersion: 'version',
    relativePath: input.relativePath,
    kind: 'text',
    content: Array.from({ length: 40 }, (_, index) => `line ${startLine + index}`).join('\n'),
    lineCount: 40,
    size: 100_000,
    startLine,
    encoding: 'UTF-8',
    language: 'text',
    ...(input.location
      ? {
          location: {
            kind: 'located' as const,
            requestedLine: line,
            ...(input.location.endLine ? { requestedEndLine: input.location.endLine } : {}),
            resolvedStartLine: line,
            resolvedEndLine: Math.min(input.location.endLine ?? line, startLine + 39),
            rangeComplete: (input.location.endLine ?? line) <= startLine + 39,
          },
        }
      : {}),
  };
}
function fixture(
  options: {
    read?: (input: ReadRequest) => Promise<PreviewResult> | PreviewResult;
    open?: (input: Extract<FileRequest, { type: 'openView' }>) => Promise<OpenFileView>;
    sync?: (input: Extract<FileRequest, { type: 'syncSubscriptions' }>) => Promise<unknown> | null;
  } = {},
) {
  const calls: FileRequest[] = [];
  const controller = new FileViewController({
    async request(input: FileRequest) {
      calls.push(input);
      if (input.type === 'openView')
        return (
          options.open ? await options.open(input) : { ...root, generation: input.generation }
        ) as never;
      if (input.type === 'syncSubscriptions') {
        const pending = options.sync?.(input);
        if (pending) return (await pending) as never;
        return { appliedRevision: input.subscriptionRevision, watchStatuses: [] } as never;
      }
      if (input.type === 'listDirectory')
        return { ...root.rootSnapshot, relativePath: input.relativePath } as never;
      if (input.type === 'readPreview')
        return (options.read ? await options.read(input) : textPreview(input)) as never;
      if (input.type === 'highlightPreview')
        return {
          previewId: input.previewId,
          fileVersion: 'version',
          kind: 'plain',
          reason: 'language',
        } as never;
      return null as never;
    },
    onEvent: () => () => {},
  });
  return { controller, calls, reads: () => calls.filter((input) => input.type === 'readPreview') };
}

test('深行阅读锚点跨标签、同文件核对和视图恢复；代码与 Markdown 独立记账', async () => {
  const { controller, reads } = fixture();
  controller.setActive(true, 'workspace');
  await delay(0);
  await controller.openFile('deep.ts');
  controller.rememberCodePosition('deep.ts', { line: 5003, offset: 13, windowStartLine: 4980 });
  await controller.openFile('other.ts');
  await controller.openFile('deep.ts');
  assert.deepEqual(reads().at(-1)?.location, { line: 5003 });
  const previousPreview = controller.getSnapshot().preview;
  controller.refresh();
  assert.equal(controller.getSnapshot().preview, previousPreview);
  assert.equal(controller.getSnapshot().previewLoading, true);
  await delay(0);
  assert.deepEqual(reads().at(-1)?.location, { line: 5003 });
  controller.setActive(false, 'workspace');
  controller.setActive(true, 'workspace');
  await delay(0);
  assert.deepEqual(reads().at(-1)?.location, { line: 5003 });
  assert.equal(controller.getReadingState('deep.ts')?.code?.offset, 13);

  await controller.openFile('readme.md');
  controller.rememberMarkdownPosition('readme.md', { windowStartLine: 3001, scrollTop: 87 });
  controller.rememberCodePosition('readme.md', { line: 3051, offset: 7, windowStartLine: 3031 });
  await controller.openFile('other.ts');
  await controller.openFile('readme.md');
  assert.deepEqual(reads().at(-1)?.location, { line: 3001, contextBefore: 0 });
  controller.setMarkdownMode('code');
  await controller.openFile('other.ts');
  await controller.openFile('readme.md');
  assert.deepEqual(reads().at(-1)?.location, { line: 3051 });
  assert.equal(controller.getReadingState('readme.md')?.markdown?.scrollTop, 87);
  controller.closeFile('readme.md');
  assert.equal(controller.getReadingState('readme.md'), undefined);
  controller.setActive(true, 'different-workspace');
  assert.equal(controller.getReadingState('deep.ts'), undefined);
  controller.dispose();
});

test('同一片段重复引用依靠 navigationId 重定位，消费旧强调不能覆盖新导航', async () => {
  const { controller } = fixture({ read: (input) => textPreview(input, 'same-preview') });
  controller.setActive(true, 'workspace');
  await delay(0);
  await controller.navigate('first', { relativePath: 'readme.md', location: { line: 42 } });
  assert.equal(controller.getSnapshot().markdownMode, 'preview');
  assert.equal(controller.getSnapshot().codeOverride?.mode, 'code');
  controller.consumeReveal('first');
  assert.equal(controller.getSnapshot().reveal?.scroll, false);
  await controller.navigate('second', { relativePath: 'readme.md', location: { line: 42 } });
  assert.equal(controller.getSnapshot().preview?.previewId, 'same-preview');
  assert.deepEqual(controller.getSnapshot().reveal, {
    navigationId: 'second',
    line: 42,
    endLine: 42,
    scroll: true,
  });
  controller.consumeReveal('first');
  assert.equal(controller.getSnapshot().reveal?.scroll, true);
  controller.consumeReveal('second');
  controller.rememberCodePosition('readme.md', { line: 45, offset: 4, windowStartLine: 22 });
  controller.refresh();
  await delay(0);
  assert.equal(controller.getSnapshot().reveal?.scroll, false);
  assert.equal(controller.getSnapshot().codeOverride?.mode, 'code');
  controller.setMarkdownMode('preview');
  assert.equal(controller.getSnapshot().codeOverride, null);
  assert.equal(controller.getSnapshot().reveal, null);
  controller.dispose();
});

test('同一轮就绪微任务中的后续整文件导航也能取消旧按行覆盖与目录定位', async () => {
  const { controller, reads } = fixture();
  controller.setActive(true, 'workspace');
  await delay(0);
  await Promise.all([
    controller.navigate('old', { relativePath: 'old/README.md', location: { line: 42 } }),
    controller.navigate('new', { relativePath: 'new/README.md' }),
  ]);
  assert.deepEqual(
    reads().map((request) => request.relativePath),
    ['new/README.md'],
  );
  assert.equal(controller.getSnapshot().expanded.has('old'), false);
  assert.equal(controller.getSnapshot().codeOverride, null);
  assert.equal(controller.getSnapshot().reveal, null);
  controller.dispose();
});

test('加载中引用等待 ready；ready 后迟到的启动恢复不取消最新按行读取', async () => {
  const startupGate = Promise.withResolvers<unknown>();
  let blockSync = false;
  const { controller, reads } = fixture({ sync: () => (blockSync ? startupGate.promise : null) });
  controller.setActive(true, 'workspace');
  await delay(0);
  await controller.openFile('old.ts');
  controller.setActive(false, 'workspace');
  blockSync = true;
  controller.setActive(true, 'workspace');
  await delay(0);
  assert.equal(controller.getSnapshot().status, 'ready');
  const before = reads().length;
  await controller.navigate('new-target', { relativePath: 'new.ts', location: { line: 5000 } });
  startupGate.resolve({ appliedRevision: 1, watchStatuses: [] });
  await delay(0);
  assert.deepEqual(
    reads()
      .slice(before)
      .map((input) => input.relativePath),
    ['new.ts'],
  );
  assert.equal(controller.getSnapshot().reveal?.line, 5000);
  controller.dispose();

  const opening = Promise.withResolvers<OpenFileView>();
  const loading = fixture({ open: () => opening.promise });
  loading.controller.setActive(true, 'workspace');
  const navigation = loading.controller.navigate('queued', {
    relativePath: 'ready.ts',
    location: { line: 9 },
  });
  assert.equal(loading.reads().length, 0);
  opening.resolve({ ...root, generation: 2 });
  await navigation;
  assert.equal(loading.controller.getSnapshot().reveal?.navigationId, 'queued');
  loading.controller.dispose();
});

test('按行查找中手动打开其他文件取消旧意图；迟到响应不增加旧标签或强调', async () => {
  const pending = Promise.withResolvers<PreviewResult>();
  const { controller, reads, calls } = fixture({
    read: (input) => (input.relativePath === 'slow.ts' ? pending.promise : textPreview(input)),
  });
  controller.setActive(true, 'workspace');
  await delay(0);
  const navigation = controller.navigate('slow-target', {
    relativePath: 'slow.ts',
    location: { line: 5000 },
  });
  await delay(0);
  const slow = reads().at(-1)!;
  await controller.openFile('manual.ts');
  pending.resolve(textPreview(slow));
  await navigation;
  assert.equal(controller.getSnapshot().current, 'manual.ts');
  assert.deepEqual(controller.getSnapshot().tabs, ['manual.ts']);
  assert.equal(controller.getSnapshot().reveal, null);
  assert.equal(controller.getSnapshot().codeOverride, null);
  assert.ok(
    calls.some(
      (input) => input.type === 'cancelRequest' && input.targetRequestId === slow.requestId,
    ),
  );
  controller.dispose();
});

test('定位失败仅显式 retry 才以新导航身份重试原目标，聚焦核对不取消执行中目标', async () => {
  const pending = Promise.withResolvers<PreviewResult>();
  let first = true;
  const { controller, reads } = fixture({
    read: (input) => {
      if (input.relativePath === 'target.ts' && first) {
        first = false;
        return pending.promise;
      }
      return textPreview(input);
    },
  });
  controller.setActive(true, 'workspace');
  await delay(0);
  const navigation = controller.navigate('failing-target', {
    relativePath: 'target.ts',
    location: { line: 5000 },
  });
  await delay(0);
  controller.refresh();
  pending.reject(Object.assign(new Error('permission-denied'), { code: 'permission-denied' }));
  await assert.rejects(navigation, { code: 'permission-denied' });
  await delay(0);
  assert.equal(reads().length, 1, '失败后的排队刷新不得重放原定位或隐藏错误');
  controller.retry();
  await delay(0);
  assert.equal(reads().length, 2);
  assert.deepEqual(reads().at(-1)?.location, { line: 5000 });
  assert.notEqual(controller.getSnapshot().reveal?.navigationId, 'failing-target');
  assert.equal(controller.getSnapshot().reveal?.line, 5000);
  controller.dispose();
});

test('视图 ready 失败结束待处理导航，显式重试重建视图后恢复原引用', async () => {
  let fail = true;
  const { controller, reads } = fixture({
    open: async (input) => {
      if (fail)
        throw Object.assign(new Error('workspace-unavailable'), { code: 'workspace-unavailable' });
      return { ...root, generation: input.generation };
    },
  });
  controller.setActive(true, 'workspace');
  await assert.rejects(
    controller.navigate('initial-failure', { relativePath: 'later.ts', location: { line: 5000 } }),
    { code: 'workspace-unavailable' },
  );
  assert.equal(controller.getSnapshot().status, 'error');
  assert.equal(reads().length, 0);
  fail = false;
  await delay(0);
  assert.equal(reads().length, 0);
  controller.retry();
  await delay(0);
  assert.equal(controller.getSnapshot().current, 'later.ts');
  assert.equal(controller.getSnapshot().reveal?.line, 5000);
  assert.notEqual(controller.getSnapshot().reveal?.navigationId, 'initial-failure');
  controller.dispose();
});

test('模式选择重建各自已保存窗口，不把深行代码片段当作 Markdown 旧窗口', async () => {
  const { controller, reads } = fixture();
  controller.setActive(true, 'workspace');
  await delay(0);
  await controller.openFile('readme.md');
  controller.rememberMarkdownPosition('readme.md', { windowStartLine: 1, scrollTop: 83 });
  await controller.navigate('deep-markdown', {
    relativePath: 'readme.md',
    location: { line: 5000 },
  });
  controller.rememberCodePosition('readme.md', { line: 5003, offset: 9, windowStartLine: 4980 });
  controller.setMarkdownMode('preview');
  await delay(0);
  assert.deepEqual(reads().at(-1)?.location, { line: 1, contextBefore: 0 });
  assert.equal(controller.getSnapshot().codeOverride, null);
  controller.setMarkdownMode('code');
  await delay(0);
  assert.deepEqual(reads().at(-1)?.location, { line: 5003 });
  assert.equal(controller.getReadingState('readme.md')?.markdown?.scrollTop, 83);
  controller.dispose();
});

test('关闭 Markdown 深行提示恢复原预览窗口，其他文件或原代码模式不额外读取', async () => {
  const { controller, reads } = fixture();
  controller.setActive(true, 'workspace');
  await delay(0);
  await controller.openFile('README.md');
  controller.rememberMarkdownPosition('README.md', { windowStartLine: 3001, scrollTop: 83 });
  await controller.navigate('deep-markdown', {
    relativePath: 'README.md',
    location: { line: 5000 },
  });
  const deepPreview = controller.getSnapshot().preview;
  assert.equal(deepPreview && 'content' in deepPreview ? deepPreview.startLine : null, 4980);
  controller.clearReveal();
  assert.equal(controller.getSnapshot().preview, deepPreview, '核对期间保留旧正文');
  assert.equal(controller.getSnapshot().previewLoading, true);
  await delay(0);
  assert.deepEqual(reads().at(-1)?.location, { line: 3001, contextBefore: 0 });
  const restored = controller.getSnapshot().preview;
  assert.equal(restored && 'content' in restored ? restored.startLine : null, 3001);
  assert.equal(controller.getReadingState('README.md')?.markdown?.scrollTop, 83);
  assert.equal(controller.getSnapshot().codeOverride, null);
  assert.equal(controller.getSnapshot().reveal, null);

  await controller.navigate('source', { relativePath: 'source.ts', location: { line: 5000 } });
  const sourceReads = reads().length;
  controller.clearReveal();
  assert.equal(reads().length, sourceReads, '普通源码关闭强调不重读');
  await controller.openFile('README.md');
  controller.setMarkdownMode('code');
  await delay(0);
  await controller.navigate('already-code', {
    relativePath: 'README.md',
    location: { line: 5000 },
  });
  const codeReads = reads().length;
  controller.clearReveal();
  assert.equal(reads().length, codeReads, '用户原本选择代码模式时不重读');
  assert.equal(controller.getSnapshot().markdownMode, 'code');
  controller.dispose();
});

test('标签及阅读状态最多保留十二份，后台规范路径别名不产生重复标签', async () => {
  const { controller } = fixture({
    read: (input) =>
      textPreview({
        ...input,
        relativePath: input.relativePath === 'ALIAS.ts' ? 'alias.ts' : input.relativePath,
      }),
  });
  controller.setActive(true, 'workspace');
  await delay(0);
  await controller.openFile('alias.ts');
  controller.rememberCodePosition('alias.ts', { line: 42, offset: 1, windowStartLine: 22 });
  await controller.openFile('ALIAS.ts');
  assert.deepEqual(controller.getSnapshot().tabs, ['alias.ts']);
  assert.equal(controller.getReadingState('ALIAS.ts')?.code?.line, 42);
  for (let index = 0; index < 12; index++) {
    const path = `file-${index}.ts`;
    await controller.openFile(path);
    controller.rememberCodePosition(path, { line: 100, offset: 0, windowStartLine: 80 });
  }
  assert.equal(controller.getSnapshot().tabs.length, 12);
  assert.equal(controller.getReadingState('alias.ts'), undefined);
  assert.equal(controller.getReadingState('ALIAS.ts'), undefined);
  controller.dispose();
});

test('外层选择功能标签后关闭当前文件，不隐式读取另一个文件且保留其阅读位置', async () => {
  const { controller, reads } = fixture();
  controller.setActive(true, 'workspace');
  await delay(0);
  await controller.openFile('one.ts');
  controller.rememberCodePosition('one.ts', { line: 42, offset: 1, windowStartLine: 22 });
  await controller.openFile('two.ts');
  const count = reads().length;
  controller.closeFile('two.ts', false);
  assert.equal(reads().length, count);
  assert.deepEqual(controller.getSnapshot().tabs, ['one.ts']);
  assert.equal(controller.getSnapshot().current, '');
  assert.equal(controller.getReadingState('one.ts')?.code?.line, 42);
  controller.dispose();
});
