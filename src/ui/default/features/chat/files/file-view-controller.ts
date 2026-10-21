import type {
  FilesApi,
  FileContext,
  FileCall,
  FileRequest,
  FileResults,
  DirectorySnapshot,
  PreviewResult,
  HighlightResult,
  WatchStatus,
  FileSearchResult,
  FileEvent,
  FileErrorCode,
} from '../../../../../shared/contracts/files';
import {
  isNewerWatchStatus,
  selectSubscriptionPaths,
} from '../../../../../shared/contracts/files.ts';

export interface FileViewState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: FileErrorCode | null;
  directories: Map<string, DirectorySnapshot>;
  loading: Set<string>;
  directoryErrors: Map<string, FileErrorCode | 'cache-limit'>;
  expanded: Set<string>;
  tabs: string[];
  current: string;
  preview: PreviewResult | null;
  highlight: HighlightResult | null;
  previewLoading: boolean;
  previewStale: boolean;
  query: string;
  searchScope: string;
  search: FileSearchResult | null;
  searching: boolean;
  watches: Map<string, WatchStatus>;
  limited: boolean;
}
const initial = (): FileViewState => ({
  status: 'idle',
  error: null,
  directories: new Map(),
  loading: new Set(),
  directoryErrors: new Map(),
  expanded: new Set(),
  tabs: [],
  current: '',
  preview: null,
  highlight: null,
  previewLoading: false,
  previewStale: false,
  query: '',
  searchScope: '.',
  search: null,
  searching: false,
  watches: new Map(),
  limited: false,
});
function markFileView(name: string) {
  const key = `file-browser:${name}`;
  performance.clearMarks(key);
  performance.mark(key);
}
function code(error: unknown): FileErrorCode {
  return error && typeof error === 'object' && 'code' in error
    ? (error.code as FileErrorCode)
    : 'io-failed';
}
export class FileViewController {
  private value = initial();
  private listeners = new Set<() => void>();
  private context: FileContext | null = null;
  private generation = 0;
  private workspaceId: string | null = null;
  private active = false;
  private stopEvents: (() => void) | null = null;
  private sequence = 0;
  private subscriptionRevision = 0;
  private appliedRevision = 0;
  private observed = new Map<string, number>();
  private pendingWatches = new Map<string, WatchStatus>();
  private directoryRequests = new Map<string, string>();
  private directoryQueue = new Set<string>();
  private forceDirectories = new Set<string>();
  private previewRequest = '';
  private highlightRequest = '';
  private searchRequest = '';
  private queryTimer: ReturnType<typeof setTimeout> | undefined;
  private api: FilesApi['files'];
  constructor(api: FilesApi['files']) {
    this.api = api;
  }
  getSnapshot = () => this.value;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(patch: Partial<FileViewState>) {
    this.value = { ...this.value, ...patch };
    for (const listener of this.listeners) listener();
  }
  private async call<K extends FileRequest['type']>(
    type: K,
    payload: Record<string, unknown> = {},
    requestId = `${type}:${crypto.randomUUID()}`,
  ): Promise<FileResults[K]> {
    if (!this.context) throw Object.assign(new Error('view-closed'), { code: 'view-closed' });
    return this.api.request({ ...this.context, ...payload, type, requestId } as FileCall<K>);
  }
  private cancel(requestId: string) {
    if (requestId && this.context)
      void this.call('cancelRequest', { targetRequestId: requestId }).catch(() => {});
  }
  private acceptWatch(status: WatchStatus) {
    if (status.subscriptionRevision > this.appliedRevision) {
      const pending = this.pendingWatches.get(status.relativePath);
      if (isNewerWatchStatus(status, pending, this.appliedRevision))
        this.pendingWatches.set(status.relativePath, status);
      return;
    }
    if (
      !isNewerWatchStatus(status, this.value.watches.get(status.relativePath), this.appliedRevision)
    )
      return;
    const watches = new Map(this.value.watches);
    watches.set(status.relativePath, status);
    this.update({ watches });
  }
  setActive(active: boolean, workspaceId: string | null) {
    if (active === this.active && workspaceId === this.workspaceId) return;
    const changed = workspaceId !== this.workspaceId;
    this.deactivate();
    this.workspaceId = workspaceId;
    this.active = active;
    if (changed) this.update(initial());
    if (active && workspaceId) void this.open();
  }
  private deactivate() {
    this.generation++;
    clearTimeout(this.queryTimer);
    this.stopEvents?.();
    this.stopEvents = null;
    const context = this.context;
    this.context = null;
    this.directoryRequests.clear();
    this.directoryQueue.clear();
    this.forceDirectories.clear();
    this.observed.clear();
    this.pendingWatches.clear();
    this.previewRequest = '';
    this.highlightRequest = '';
    this.searchRequest = '';
    if (context)
      void this.api
        .request({ ...context, type: 'disposeView', requestId: crypto.randomUUID() })
        .catch(() => {});
    this.update({
      status: 'idle',
      preview: null,
      highlight: null,
      directories: new Map(),
      loading: new Set(),
      watches: new Map(),
      previewLoading: false,
      searching: false,
    });
  }
  dispose = () => {
    this.active = false;
    this.deactivate();
  };
  private async open() {
    markFileView('open-start');
    const generation = ++this.generation;
    const workspaceId = this.workspaceId!;
    this.sequence = 0;
    this.subscriptionRevision = 0;
    this.appliedRevision = 0;
    this.update({ status: 'loading', error: null, directoryErrors: new Map() });
    this.stopEvents = this.api.onEvent((event) => this.onEvent(event));
    try {
      const opened = await this.api.request({
        type: 'openView',
        workspaceId,
        generation,
        requestId: crypto.randomUUID(),
      });
      markFileView('snapshot-received');
      const context = {
        backendEpoch: opened.backendEpoch,
        viewId: opened.viewId,
        generation,
        requestId: opened.requestId,
      };
      if (generation !== this.generation || !this.active) {
        await this.api.request({ ...context, type: 'disposeView', requestId: crypto.randomUUID() });
        return;
      }
      this.context = context;
      // 原始快照落地就确认，集合构造和绘制都不参与确认边界。
      this.update({ directories: new Map([['.', opened.rootSnapshot]]) });
      await this.call('ackSnapshot', {
        initialSnapshotId: opened.initialSnapshotId,
        initialSequence: opened.initialSequence,
      });
      markFileView('ack-received');
      if (generation !== this.generation) return;
      this.acceptWatch(opened.rootSnapshot.watchStatus);
      this.update({ status: 'ready' });
      this.pumpDirectories();
      await this.syncSubscriptions();
      if (generation !== this.generation) return;
      for (const path of this.value.expanded) this.enqueueDirectory(path);
      if (this.value.current) void this.openFile(this.value.current);
      if (this.value.query.trim()) this.scheduleSearch();
    } catch (error) {
      if (generation === this.generation) this.update({ status: 'error', error: code(error) });
    }
  }
  retry = () => {
    if (this.active && this.workspaceId) {
      this.deactivate();
      void this.open();
    }
  };
  private async syncSubscriptions() {
    const generation = this.generation;
    const selected = selectSubscriptionPaths(this.value.expanded, this.value.current);
    const revision = ++this.subscriptionRevision;
    this.update({ limited: [...this.value.expanded].some((path) => !selected.includes(path)) });
    try {
      const reply = await this.call('syncSubscriptions', {
        directories: selected,
        subscriptionRevision: revision,
      });
      if (generation !== this.generation || reply.appliedRevision < this.appliedRevision) return;
      this.appliedRevision = reply.appliedRevision;
      const desired = new Set(reply.watchStatuses.map((status) => status.relativePath));
      this.update({
        watches: new Map(
          [...this.value.watches].filter(
            ([path, status]) =>
              desired.has(path) && status.subscriptionRevision >= this.appliedRevision,
          ),
        ),
      });
      for (const status of [...reply.watchStatuses, ...this.pendingWatches.values()])
        this.acceptWatch(status);
      for (const [path, status] of this.pendingWatches)
        if (status.subscriptionRevision <= this.appliedRevision) this.pendingWatches.delete(path);
    } catch (error) {
      if (generation === this.generation && code(error) !== 'cancelled')
        this.update({ error: code(error) });
    }
  }
  setExpanded = (expanded: Set<string>) => {
    const previous = this.value.expanded;
    this.update({ expanded });
    const generation = this.generation;
    void this.syncSubscriptions().then(() => {
      if (generation !== this.generation) return;
      for (const path of expanded)
        if (!previous.has(path) && this.value.expanded.has(path)) this.enqueueDirectory(path);
    });
  };
  private enqueueDirectory(path: string) {
    if (!this.context || this.directoryRequests.has(path)) return;
    this.directoryQueue.add(path);
    this.pumpDirectories();
  }
  private pumpDirectories() {
    if (!this.context || this.value.status !== 'ready') return;
    while (this.directoryRequests.size < 4 && this.directoryQueue.size) {
      const path = this.directoryQueue.values().next().value!;
      this.directoryQueue.delete(path);
      void this.loadDirectory(path);
    }
  }
  loadDirectory = async (path: string, refresh = false) => {
    if (!this.context) return;
    if (refresh) this.forceDirectories.add(path);
    if (this.directoryRequests.has(path)) {
      if (refresh) this.directoryQueue.add(path);
      return;
    }
    if (this.directoryRequests.size >= 4) {
      this.directoryQueue.add(path);
      return;
    }
    const generation = this.generation,
      requestId = `directory:${crypto.randomUUID()}`;
    this.directoryRequests.set(path, requestId);
    const force = this.forceDirectories.delete(path);
    const loading = new Set(this.value.loading);
    loading.add(path);
    this.update({ loading });
    try {
      const result = await this.call(
        'listDirectory',
        { relativePath: path, ...(force ? { refresh: true } : {}) },
        requestId,
      );
      if (generation !== this.generation || this.directoryRequests.get(path) !== requestId) return;
      if (result.sourceRevision < (this.observed.get(path) ?? 0) || result.stale) {
        this.directoryQueue.add(path);
        return;
      }
      const directories = new Map(this.value.directories);
      directories.delete(path);
      directories.set(path, result);
      const bytes = () =>
        [...directories.values()].reduce(
          (sum, directory) =>
            sum +
            directory.entries.reduce(
              (n, entry) => n + entry.relativePath.length * 2 + entry.name.length * 2 + 64,
              0,
            ),
          0,
        );
      while (directories.size > 64 || bytes() > 16 * 1024 * 1024) {
        const evict = [...directories.keys()].find(
          (key) => key !== '.' && !this.value.expanded.has(key),
        );
        if (!evict) {
          directories.delete(path);
          const directoryErrors = new Map(this.value.directoryErrors);
          directoryErrors.set(path, 'cache-limit');
          this.update({ directories, directoryErrors });
          return;
        }
        directories.delete(evict);
      }
      const directoryErrors = new Map(this.value.directoryErrors);
      directoryErrors.delete(path);
      this.update({ directories, directoryErrors });
      this.acceptWatch(result.watchStatus);
    } catch (error) {
      if (generation === this.generation && code(error) !== 'cancelled') {
        const directoryErrors = new Map(this.value.directoryErrors);
        directoryErrors.set(path, code(error));
        this.update({ directoryErrors });
      }
    } finally {
      if (generation === this.generation) {
        this.directoryRequests.delete(path);
        const loading = new Set(this.value.loading);
        loading.delete(path);
        this.update({ loading });
        this.pumpDirectories();
      }
    }
  };
  openFile = async (path: string, cursor?: string) => {
    if (!this.context) return;
    this.cancel(this.previewRequest);
    this.cancel(this.highlightRequest);
    const generation = this.generation,
      requestId = `preview:${crypto.randomUUID()}`;
    this.previewRequest = requestId;
    const tabs = this.value.tabs.includes(path)
      ? this.value.tabs
      : [...this.value.tabs.slice(-11), path];
    this.update({
      tabs,
      current: path,
      preview: null,
      highlight: null,
      previewLoading: true,
      previewStale: false,
      error: null,
    });
    void this.syncSubscriptions();
    try {
      const preview = await this.call(
        'readPreview',
        { relativePath: path, ...(cursor ? { cursor } : {}) },
        requestId,
      );
      if (generation !== this.generation || this.previewRequest !== requestId) return;
      this.update({
        preview,
        previewLoading: false,
        current: preview.relativePath,
        tabs: [
          ...new Set(this.value.tabs.map((tab) => (tab === path ? preview.relativePath : tab))),
        ],
      });
      if (preview.relativePath !== path) void this.syncSubscriptions();
      const highlightId = `highlight:${crypto.randomUUID()}`;
      this.highlightRequest = highlightId;
      const highlight = await this.call(
        'highlightPreview',
        { previewId: preview.previewId },
        highlightId,
      );
      if (
        generation === this.generation &&
        this.previewRequest === requestId &&
        this.highlightRequest === highlightId
      )
        this.update({ highlight });
    } catch (error) {
      if (
        generation === this.generation &&
        this.previewRequest === requestId &&
        code(error) !== 'cancelled'
      )
        this.update({ previewLoading: false, error: code(error) });
    }
  };
  closeFile = (path: string) => {
    const previous = this.value.tabs,
      tabs = previous.filter((tab) => tab !== path);
    this.update({ tabs });
    if (this.value.current === path) {
      const next = tabs[Math.max(0, previous.indexOf(path) - 1)];
      if (next) void this.openFile(next);
      else {
        this.cancel(this.previewRequest);
        this.cancel(this.highlightRequest);
        this.previewRequest = '';
        this.highlightRequest = '';
        this.update({
          current: '',
          preview: null,
          highlight: null,
          previewLoading: false,
          error: null,
        });
        void this.syncSubscriptions();
      }
    }
  };
  setQuery = (query: string) => {
    this.update({ query });
    this.scheduleSearch();
  };
  setSearchScope = (searchScope: string) => {
    this.cancel(this.searchRequest);
    this.searchRequest = '';
    this.update({ searchScope, search: null });
    this.scheduleSearch();
  };
  private scheduleSearch() {
    clearTimeout(this.queryTimer);
    if (!this.value.query.trim()) {
      this.cancel(this.searchRequest);
      this.searchRequest = '';
      this.update({ search: null, searching: false });
      return;
    }
    this.queryTimer = setTimeout(() => {
      void this.search();
    }, 200);
  }
  private async search(refresh = false) {
    if (!this.context) return;
    const generation = this.generation,
      requestId = `search:${crypto.randomUUID()}`,
      old = this.searchRequest;
    this.searchRequest = requestId;
    this.update({ searching: true });
    // 先发新查询，再取消旧消费者，保留共享扫描的连续引用。
    const pending = this.call(
      'searchFiles',
      {
        query: this.value.query.trim(),
        scope: this.value.searchScope,
        ...(refresh ? { refresh: true } : {}),
      },
      requestId,
    );
    this.cancel(old);
    try {
      const search = await pending;
      if (generation === this.generation && this.searchRequest === requestId)
        this.update({ search, searching: false, error: null });
    } catch (error) {
      if (
        generation === this.generation &&
        this.searchRequest === requestId &&
        code(error) !== 'cancelled'
      )
        this.update({ searching: false, error: code(error) });
    }
  }
  revealFile = async (path: string) => {
    const expanded = new Set(this.value.expanded),
      parts = path.split('/');
    parts.pop();
    for (let i = 1; i <= parts.length; i++) expanded.add(parts.slice(0, i).join('/'));
    this.update({ expanded, query: '', search: null });
    this.setExpanded(expanded);
    for (let i = 1; i <= parts.length; i++) this.enqueueDirectory(parts.slice(0, i).join('/'));
    await this.openFile(path);
  };
  refresh = () => {
    void this.loadDirectory('.', true);
    for (const path of this.value.expanded) this.enqueueDirectory(path);
    if (this.value.current) void this.openFile(this.value.current);
    if (this.value.query.trim()) void this.search(true);
  };
  private onEvent(event: FileEvent) {
    if (
      !this.context ||
      event.backendEpoch !== this.context.backendEpoch ||
      event.viewId !== this.context.viewId ||
      event.generation !== this.generation
    )
      return;
    const invalid = event.changes.find((change) => change.type === 'view-invalidated');
    if (invalid && invalid.type === 'view-invalidated') {
      this.deactivate();
      this.update({
        status: 'error',
        error:
          invalid.reason === 'backend-restarted' ? 'backend-restarted' : 'workspace-unavailable',
      });
      return;
    }
    if (event.sequence <= this.sequence) return;
    if (
      event.sequence !== this.sequence + 1 ||
      event.changes.some((change) => change.type === 'resync-required')
    ) {
      this.retry();
      return;
    }
    this.sequence = event.sequence;
    for (const change of event.changes) {
      if (change.type === 'directory-invalidated') {
        this.observed.set(
          change.relativePath,
          Math.max(this.observed.get(change.relativePath) ?? 0, change.sourceRevision),
        );
        if (
          (change.relativePath === '.' || this.value.expanded.has(change.relativePath)) &&
          (this.value.directories.get(change.relativePath)?.sourceRevision ?? -1) <
            change.sourceRevision
        )
          this.enqueueDirectory(change.relativePath);
      } else if (change.type === 'watch-state-changed') this.acceptWatch(change.watchStatus);
      else if (change.type === 'preview-invalidated' && change.relativePath === this.value.current)
        this.update({ previewStale: true });
      else if (change.type === 'search-stale' && this.value.search)
        this.update({ search: { ...this.value.search, freshness: 'stale' } });
    }
  }
}
