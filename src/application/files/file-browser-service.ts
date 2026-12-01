import { randomUUID } from 'node:crypto';
import {
  FileBrowserError,
  FILE_LIMITS,
  fileRequestSchema,
  type FileRequest,
  type FileEvent,
  type FileChange,
  type WatchStatus,
  type DirectorySnapshot,
  type PreviewResult,
  type OpenFileView,
} from '../../shared/contracts/files.ts';
import type { FileBrowserSystem, PreviewPosition } from '../ports/file-browser-system.ts';

interface Subscription {
  ready: Promise<void>;
  release?: () => Promise<void>;
}
interface Preview {
  result: PreviewResult;
  identity: string;
  invalid: boolean;
}
interface View {
  id: string;
  workspaceId: string;
  sessionId?: string;
  root: string;
  rootIdentity: string;
  searchKey: string;
  generation: number;
  acked: boolean;
  closed: boolean;
  initialSnapshotId: string;
  ackTimer?: ReturnType<typeof setTimeout>;
  eventTimer?: ReturnType<typeof setTimeout>;
  sequence: number;
  revision: number;
  source: Map<string, number>;
  statuses: Map<string, WatchStatus>;
  desired: Set<string>;
  subscriptions: Map<string, Subscription>;
  watchQueue: Set<string>;
  watchTasks: Set<Promise<void>>;
  releases: Set<Promise<unknown>>;
  changes: Map<string, FileChange>;
  overflow: boolean;
  pending: Map<
    string,
    {
      controller: AbortController;
      done: Promise<unknown>;
      kind: FileRequest['type'];
      attached: Promise<void>;
    }
  >;
  previews: Map<string, Preview>;
  cursors: Map<string, { relativePath: string; position: PreviewPosition; fileVersion: string }>;
  directoryReads: number;
  highlightRequest?: string;
  seekRequest?: string;
}
export function createFileBrowserService(options: {
  epoch: string;
  resolveWorkspace: (workspaceId: string, sessionId?: string) => Promise<{ root: string }>;
  emit: (event: FileEvent) => void;
  /** 读取、监听、高亮、搜索与按行定位等系统能力，由后台装配注入基础设施实现。 */
  system: FileBrowserSystem;
}) {
  const views = new Map<string, View>();
  const system = options.system;
  let closing = false;

  function assertView(view: View) {
    if (view.closed || views.get(view.id) !== view || closing)
      throw new FileBrowserError('view-closed');
  }
  async function verifyRoot(view: View) {
    assertView(view);
    const current = await options
      .resolveWorkspace(view.workspaceId, view.sessionId)
      .catch(() => null);
    if (current?.root !== view.root) throw new FileBrowserError('workspace-changed');
    if ((await system.rootIdentity(view.root)) !== view.rootIdentity)
      throw new FileBrowserError('workspace-changed');
    assertView(view);
  }
  async function flush(view: View) {
    if (!view.acked || view.closed) return;
    try {
      await verifyRoot(view);
    } catch {
      if (!view.closed && !closing) {
        options.emit({
          backendEpoch: options.epoch,
          viewId: view.id,
          generation: view.generation,
          sequence: ++view.sequence,
          changes: [{ type: 'view-invalidated', reason: 'workspace-changed' }],
        });
        await disposeView(view);
      }
      return;
    }
    clearTimeout(view.eventTimer);
    delete view.eventTimer;
    const changes: FileChange[] = view.overflow
      ? [{ type: 'resync-required', reason: 'event-budget' }]
      : [...view.changes.values()];
    view.changes.clear();
    view.overflow = false;
    if (changes.length)
      options.emit({
        backendEpoch: options.epoch,
        viewId: view.id,
        generation: view.generation,
        sequence: ++view.sequence,
        changes,
      });
  }
  function queue(view: View, key: string, change: FileChange) {
    if (view.closed || view.overflow) return;
    view.changes.set(key, change);
    if (
      view.changes.size > 256 ||
      Buffer.byteLength(JSON.stringify([...view.changes.values()])) > 256 * 1024
    ) {
      view.changes.clear();
      view.overflow = true;
    }
    if (view.acked && !view.eventTimer)
      view.eventTimer = setTimeout(() => {
        void flush(view);
      }, 150);
  }
  function setStatus(
    view: View,
    path: string,
    watchState: WatchStatus['watchState'],
    reason?: WatchStatus['reason'],
  ) {
    if (view.closed) return;
    const previous = view.statuses.get(path);
    const status: WatchStatus = {
      relativePath: path,
      watchState,
      subscriptionRevision: view.revision,
      statusRevision: (previous?.statusRevision ?? 0) + 1,
      ...(reason ? { reason } : {}),
    };
    view.statuses.set(path, status);
    queue(view, 'watch:' + path, { type: 'watch-state-changed', watchStatus: status });
  }
  function watchStatus(view: View, path: string): WatchStatus {
    return (
      view.statuses.get(path) ?? {
        relativePath: path,
        watchState: 'snapshot-only',
        reason: 'limit',
        subscriptionRevision: view.revision,
        statusRevision: 0,
      }
    );
  }
  function invalidatePreview(view: View, path: string, reason: string) {
    for (const preview of view.previews.values())
      if (
        path === '.' ||
        preview.result.relativePath === path ||
        preview.result.relativePath.startsWith(path + '/')
      ) {
        preview.invalid = true;
        queue(view, 'preview:' + preview.result.relativePath, {
          type: 'preview-invalidated',
          relativePath: preview.result.relativePath,
          fileVersion: preview.result.fileVersion,
          reason,
        });
      }
    for (const [id, cursor] of view.cursors)
      if (
        path === '.' ||
        cursor.relativePath === path ||
        cursor.relativePath.startsWith(path + '/')
      )
        view.cursors.delete(id);
  }
  function invalidateDirectory(view: View, path: string, reason: string) {
    const sourceRevision = (view.source.get(path) ?? 0) + 1;
    view.source.set(path, sourceRevision);
    queue(view, 'directory:' + path, {
      type: 'directory-invalidated',
      relativePath: path,
      sourceRevision,
      reason,
    });
  }
  function onChange(view: View, directory: string, event: string, absolute: string) {
    if (view.closed || !view.desired.has(directory)) return;
    const path = system.relativePath(view.root, absolute);
    if (path === '..' || path.startsWith('../')) return;
    invalidatePreview(view, path, event);
    if (event !== 'change') {
      // 原生目录句柄可能跟随被移走的 inode；父层 rename 后先释放对应分支，再按当前根重建。
      for (const [subpath, subscription] of view.subscriptions)
        if (subpath !== directory && (subpath === path || subpath.startsWith(path + '/'))) {
          view.subscriptions.delete(subpath);
          releaseSubscription(view, subscription);
          if (view.desired.has(subpath)) view.watchQueue.add(subpath);
        }
      pumpWatches(view);
      invalidateDirectory(view, directory, event);
      // 同一工作区所有视图共用候选缓存，也向其他消费者传递 stale。
      for (const other of views.values())
        if (other.searchKey === view.searchKey)
          queue(other, 'search', { type: 'search-stale', scopeKey: '.', reason: event });
      system.invalidateSearch(
        view.searchKey,
        event === 'unlink' || event === 'unlinkDir' ? path : undefined,
      );
    } else if (['.gitignore', '.ignore', '.rgignore'].includes(path.split('/').at(-1)!)) {
      system.invalidateSearch(view.searchKey);
      for (const other of views.values())
        if (other.searchKey === view.searchKey)
          queue(other, 'search', { type: 'search-stale', scopeKey: '.', reason: 'ignore-policy' });
    }
    if (path === '.' && event === 'unlinkDir')
      queue(view, 'root', { type: 'view-invalidated', reason: 'workspace-unavailable' });
  }
  async function startWatch(view: View, path: string) {
    if (view.closed || !view.desired.has(path) || view.subscriptions.has(path)) return;
    if (/^[\\]{2}/.test(view.root)) {
      setStatus(view, path, 'snapshot-only', 'network');
      return;
    }
    const subscription: Subscription = { ready: Promise.resolve() };
    view.subscriptions.set(path, subscription);
    setStatus(view, path, 'snapshot-only', 'initializing');
    subscription.ready = (async () => {
      try {
        const absolute = await system.resolvePath(view.root, path);
        if (view.closed || view.subscriptions.get(path) !== subscription) return;
        const lease = system.acquireWatch(absolute, {
          change: (event, changed) => onChange(view, path, event, changed),
          error: (error) => {
            if (view.closed || view.subscriptions.get(path) !== subscription) return;
            setStatus(
              view,
              path,
              'error',
              system.failure(error).code === 'permission-denied' ? 'permission' : 'io',
            );
            invalidateDirectory(view, path, 'watch-error');
            void lease.release();
          },
        });
        subscription.release = lease.release;
        const ready = await lease.ready;
        if (view.closed || view.subscriptions.get(path) !== subscription) {
          await lease.release();
          return;
        }
        if (watchStatus(view, path).watchState !== 'error') {
          setStatus(
            view,
            path,
            ready ? 'watched' : 'snapshot-only',
            ready ? undefined : 'ready-timeout',
          );
          if (ready) invalidateDirectory(view, path, 'watch-ready');
        }
      } catch (error) {
        if (view.subscriptions.get(path) === subscription)
          setStatus(
            view,
            path,
            'error',
            system.failure(error).code === 'permission-denied' ? 'permission' : 'io',
          );
      }
    })();
    await subscription.ready;
  }
  function pumpWatches(view: View) {
    while (!view.closed && view.watchTasks.size < 4 && view.watchQueue.size) {
      const path = view.watchQueue.values().next().value!;
      view.watchQueue.delete(path);
      if (!view.desired.has(path) || [...view.desired].indexOf(path) >= FILE_LIMITS.watchers)
        continue;
      const task = startWatch(view, path).finally(() => {
        view.watchTasks.delete(task);
        pumpWatches(view);
      });
      view.watchTasks.add(task);
    }
  }
  function releaseSubscription(view: View, subscription: Subscription) {
    const task = subscription.release
      ? subscription.release()
      : subscription.ready.then(() => subscription.release?.());
    view.releases.add(task);
    void task.finally(() => view.releases.delete(task)).catch(() => {});
  }
  async function sync(view: View, revision: number, requested: string[]) {
    if (revision <= view.revision)
      return {
        appliedRevision: view.revision,
        watchStatuses: [...view.desired].map((path) => watchStatus(view, path)),
      };
    const desired = new Set(['.', ...requested]);
    if (desired.size > FILE_LIMITS.subscriptionPaths) throw new FileBrowserError('invalid-input');
    if (
      view.statuses.size + [...desired].filter((path) => !view.statuses.has(path)).length >
      4096
    ) {
      queue(view, 'resync', { type: 'resync-required', reason: 'path-history-budget' });
      throw new FileBrowserError('invalid-input');
    }
    view.revision = revision;
    const watched = new Set([...desired].slice(0, FILE_LIMITS.watchers));
    const previous = view.desired;
    view.desired = desired;
    for (const [path, subscription] of view.subscriptions)
      if (!watched.has(path)) {
        view.subscriptions.delete(path);
        releaseSubscription(view, subscription);
      }
    view.watchQueue.clear();
    for (const path of desired) {
      if (!previous.has(path)) view.source.set(path, (view.source.get(path) ?? 0) + 1);
      if (!watched.has(path)) setStatus(view, path, 'snapshot-only', 'limit');
      else if (view.subscriptions.has(path)) {
        const status = watchStatus(view, path);
        setStatus(view, path, status.watchState, status.reason);
      } else {
        setStatus(view, path, 'snapshot-only', 'initializing');
        view.watchQueue.add(path);
      }
    }
    pumpWatches(view);
    return {
      appliedRevision: view.revision,
      watchStatuses: [...desired].map((path) => watchStatus(view, path)),
    };
  }
  async function snapshot(
    view: View,
    path: string,
    signal: AbortSignal,
    waitForReady = true,
  ): Promise<DirectorySnapshot> {
    if (view.directoryReads >= 4) throw new FileBrowserError('invalid-input');
    view.directoryReads++;
    try {
      await verifyRoot(view);
      const pending = view.subscriptions.get(path)?.ready;
      if (pending && waitForReady) await pending;
      signal.throwIfAborted();
      assertView(view);
      const sourceRevision = view.source.get(path) ?? 0;
      const data = await system.readDirectory(view.root, path, signal);
      assertView(view);
      return {
        ...data,
        snapshotId: randomUUID(),
        sourceRevision,
        baseSequence: view.sequence,
        watchStatus: watchStatus(view, data.relativePath),
        stale: (view.source.get(path) ?? 0) !== sourceRevision,
      };
    } finally {
      view.directoryReads--;
    }
  }
  async function disposeView(view: View): Promise<null> {
    if (view.closed) return null;
    view.closed = true;
    views.delete(view.id);
    view.watchQueue.clear();
    clearTimeout(view.ackTimer);
    clearTimeout(view.eventTimer);
    for (const request of view.pending.values())
      request.controller.abort(new FileBrowserError('view-closed'));
    await Promise.allSettled([...view.pending.values()].map((request) => request.done));
    for (const subscription of view.subscriptions.values()) releaseSubscription(view, subscription);
    await Promise.allSettled([...view.watchTasks, ...view.releases]);
    view.subscriptions.clear();
    view.changes.clear();
    view.previews.clear();
    view.cursors.clear();
    return null;
  }
  async function open(input: Extract<FileRequest, { type: 'openView' }>): Promise<OpenFileView> {
    if (closing || views.size >= 8) throw new FileBrowserError('invalid-input');
    const workspace = await options
      .resolveWorkspace(input.workspaceId, input.sessionId)
      .catch(() => {
        throw new FileBrowserError('workspace-unavailable');
      });
    const rootIdentity = await system.rootIdentity(workspace.root);
    if (closing) throw new FileBrowserError('view-closed');
    const view: View = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      root: workspace.root,
      rootIdentity,
      searchKey: `${options.epoch}:${input.workspaceId}:${workspace.root}:${rootIdentity}:ignore-v1`,
      generation: input.generation,
      acked: false,
      closed: false,
      initialSnapshotId: '',
      sequence: 0,
      revision: 0,
      source: new Map(),
      statuses: new Map(),
      desired: new Set(['.']),
      subscriptions: new Map(),
      watchQueue: new Set(),
      watchTasks: new Set(),
      releases: new Set(),
      changes: new Map(),
      overflow: false,
      pending: new Map(),
      previews: new Map(),
      cursors: new Map(),
      directoryReads: 0,
    };
    views.set(view.id, view);
    try {
      const rootWatch = startWatch(view, '.');
      view.watchTasks.add(rootWatch);
      void rootWatch.finally(() => view.watchTasks.delete(rootWatch)).catch(() => {});
      // 路径核对/句柄建立若迟到，首屏先返回明确状态；ready 的失效版本补读覆盖这个窗口。
      let initialWait: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          rootWatch,
          new Promise<void>((resolve) => {
            initialWait = setTimeout(resolve, 100);
          }),
        ]);
      } finally {
        clearTimeout(initialWait);
      }
      const rootSnapshot = await snapshot(view, '.', AbortSignal.timeout(15_000), false);
      view.initialSnapshotId = rootSnapshot.snapshotId;
      view.ackTimer = setTimeout(() => {
        void disposeView(view);
      }, 5000);
      return {
        backendEpoch: options.epoch,
        viewId: view.id,
        generation: view.generation,
        requestId: input.requestId,
        initialSnapshotId: rootSnapshot.snapshotId,
        initialSequence: 0,
        rootSnapshot,
      };
    } catch (error) {
      await disposeView(view);
      throw error;
    }
  }
  async function verifyPreview(view: View, preview: Preview) {
    await verifyRoot(view);
    if (preview.invalid || view.previews.get(preview.result.previewId) !== preview)
      throw new FileBrowserError('version-changed');
    const path = await system.resolvePath(view.root, preview.result.relativePath);
    if ((await system.pathIdentity(path)) !== preview.identity)
      throw new FileBrowserError('version-changed');
    assertView(view);
  }
  async function operate(
    view: View,
    input: Exclude<FileRequest, { type: 'openView' }>,
    signal: AbortSignal,
    attached: () => void,
  ): Promise<unknown> {
    switch (input.type) {
      case 'syncSubscriptions':
        await verifyRoot(view);
        return sync(view, input.subscriptionRevision, input.directories);
      case 'listDirectory':
        if (input.refresh) system.invalidateSearch(view.searchKey);
        return snapshot(view, input.relativePath, signal);
      case 'openExternally': {
        await verifyRoot(view);
        const before = await system.inspectExternalTarget(view.root, input.relativePath);
        signal.throwIfAborted();
        await verifyRoot(view);
        const after = await system.inspectExternalTarget(view.root, input.relativePath);
        if (
          before.path !== after.path ||
          before.kind !== after.kind ||
          before.identity !== after.identity
        )
          throw new FileBrowserError('version-changed');
        return { path: after.path, kind: after.kind };
      }
      case 'readPreview': {
        await verifyRoot(view);
        const cursor = input.cursor ? view.cursors.get(input.cursor) : undefined;
        if (input.cursor && (!cursor || cursor.relativePath !== input.relativePath))
          throw new FileBrowserError('invalid-cursor');
        const read = await system.readPreview(
          view.root,
          input.relativePath,
          cursor?.position ?? { byteOffset: 0, startLine: 1 },
          signal,
          {
            location: input.location,
            expectedRootIdentity: view.rootIdentity,
            owner: view.id,
          },
        );
        assertView(view);
        signal.throwIfAborted();
        if (cursor) read.result.fileVersion = cursor.fileVersion;
        for (const [id, previous] of view.previews)
          if (previous.result.relativePath === read.result.relativePath) view.previews.delete(id);
        if (read.next && (read.result.kind === 'text' || read.result.kind === 'truncated')) {
          const id = randomUUID();
          read.result.nextCursor = id;
          view.cursors.set(id, {
            relativePath: read.result.relativePath,
            position: read.next,
            fileVersion: read.result.fileVersion,
          });
        }
        while (view.cursors.size > 24) view.cursors.delete(view.cursors.keys().next().value!);
        view.previews.set(read.result.previewId, {
          result: read.result,
          identity: read.identity,
          invalid: false,
        });
        while (
          view.previews.size > 12 ||
          [...view.previews.values()].reduce(
            (sum, preview) =>
              sum +
              ('content' in preview.result
                ? Buffer.byteLength(preview.result.content)
                : preview.result.kind === 'image'
                  ? preview.result.image.dataUrl.length
                  : 0),
            0,
          ) >
            8 * 1024 * 1024
        )
          view.previews.delete(view.previews.keys().next().value!);
        return read.result;
      }
      case 'highlightPreview': {
        const preview = view.previews.get(input.previewId);
        if (!preview) throw new FileBrowserError('version-changed');
        await verifyPreview(view, preview);
        const result = await system.highlight(preview.result, signal);
        await verifyPreview(view, preview);
        signal.throwIfAborted();
        return result;
      }
      case 'searchFiles':
        await verifyRoot(view);
        if (input.refresh) system.invalidateSearch(view.searchKey);
        if (input.scope) await system.resolvePath(view.root, input.scope);
        return system.searchNames(
          view.searchKey,
          view.root,
          input.query,
          input.scope,
          signal,
          attached,
        );
      default:
        throw new FileBrowserError('invalid-input');
    }
  }
  return {
    async request(raw: unknown, epoch: string): Promise<unknown> {
      const parsed = fileRequestSchema.safeParse(raw);
      if (!parsed.success) throw new FileBrowserError('invalid-input');
      const input = parsed.data;
      if (epoch !== options.epoch) throw new FileBrowserError('backend-restarted');
      if (input.type === 'openView') return open(input);
      if (input.backendEpoch !== options.epoch) throw new FileBrowserError('backend-restarted');
      const view = views.get(input.viewId);
      if (!view) {
        if (input.type === 'disposeView') return null;
        throw new FileBrowserError('view-closed');
      }
      if (view.generation !== input.generation) throw new FileBrowserError('stale-generation');
      if (input.type === 'disposeView') return disposeView(view);
      if (input.type === 'ackSnapshot') {
        if (input.initialSnapshotId !== view.initialSnapshotId || input.initialSequence !== 0)
          throw new FileBrowserError('invalid-input');
        view.acked = true;
        clearTimeout(view.ackTimer);
        await flush(view);
        return null;
      }
      if (input.type === 'cancelRequest') {
        const target = view.pending.get(input.targetRequestId);
        const replacement =
          target?.kind === 'searchFiles'
            ? [...view.pending.entries()].findLast(
                ([id, pending]) => id !== input.targetRequestId && pending.kind === 'searchFiles',
              )?.[1]
            : undefined;
        // 新请求已登记但尚在根校验时，不能先把旧扫描的最后引用撤掉。
        if (replacement)
          void replacement.attached.then(() =>
            target?.controller.abort(new FileBrowserError('cancelled')),
          );
        else target?.controller.abort(new FileBrowserError('cancelled'));
        return null;
      }
      if (!view.acked || view.pending.has(input.requestId) || view.pending.size >= 16)
        throw new FileBrowserError('invalid-input');
      const controller = new AbortController();
      const attached = Promise.withResolvers<void>();
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(input.type === 'searchFiles' ? 20_000 : 15_000),
      ]);
      const previousHighlight =
        input.type === 'highlightPreview' && view.highlightRequest
          ? view.pending.get(view.highlightRequest)
          : undefined;
      if (input.type === 'highlightPreview') {
        previousHighlight?.controller.abort(new FileBrowserError('cancelled'));
        view.highlightRequest = input.requestId;
      }
      if (input.type === 'readPreview' && input.location) {
        if (view.seekRequest)
          view.pending.get(view.seekRequest)?.controller.abort(new FileBrowserError('cancelled'));
        view.seekRequest = input.requestId;
      }
      const done = Promise.resolve()
        .then(async () => {
          await previousHighlight?.done.catch(() => {});
          signal.throwIfAborted();
          return operate(view, input, signal, () => attached.resolve());
        })
        .then((value) => {
          assertView(view);
          signal.throwIfAborted();
          return value;
        })
        .catch((error: unknown) => {
          if (signal.aborted)
            throw controller.signal.aborted
              ? controller.signal.reason
              : new FileBrowserError('timeout');
          const failure = system.failure(error);
          if (failure.code === 'workspace-changed' || failure.code === 'workspace-unavailable')
            queue(view, 'workspace', { type: 'view-invalidated', reason: failure.code });
          throw failure;
        })
        .finally(() => {
          attached.resolve();
          view.pending.delete(input.requestId);
          if (view.highlightRequest === input.requestId) delete view.highlightRequest;
          if (view.seekRequest === input.requestId) delete view.seekRequest;
        });
      view.pending.set(input.requestId, {
        controller,
        done,
        kind: input.type,
        attached: attached.promise,
      });
      return done;
    },
    diagnostics() {
      return {
        activeViews: views.size,
        logicalSubscriptions: [...views.values()].reduce(
          (n, view) => n + view.subscriptions.size,
          0,
        ),
        pendingRequests: [...views.values()].reduce((n, view) => n + view.pending.size, 0),
        pendingReady: [...views.values()].reduce(
          (n, view) => n + view.watchTasks.size + view.watchQueue.size,
          0,
        ),
        previews: [...views.values()].reduce((n, view) => n + view.previews.size, 0),
        ...system.diagnostics(),
      };
    },
    async dispose() {
      closing = true;
      await Promise.allSettled([...views.values()].map(disposeView));
      await system.dispose();
    },
  };
}
export type FileBrowserService = ReturnType<typeof createFileBrowserService>;
