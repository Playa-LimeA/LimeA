import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { FileViewController } from './file-view-controller.ts';
import type {
  FileEvent,
  FilesApi,
  FileRequest,
  OpenFileView,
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
