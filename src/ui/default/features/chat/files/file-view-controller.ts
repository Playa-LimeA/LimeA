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
  ExternalFileApplication,
} from '../../../../../shared/contracts/files';
import {
  isNewerWatchStatus,
  selectSubscriptionPaths,
} from '../../../../../shared/contracts/files.ts';
import type { FileReference } from '../../../../../shared/file-reference';

export interface TabReadingState {
  canonicalPath: string;
  code?: { line: number; offset: number; windowStartLine: number };
  markdown?: { windowStartLine: number; scrollTop: number };
}

export interface FileReveal {
  navigationId: string;
  line: number;
  endLine?: number;
  scroll: boolean;
}

export interface FileViewState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: FileErrorCode | null;
  openingExternally: boolean;
  externalOpenError: { relativePath: string; code: FileErrorCode } | null;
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
  markdownMode: 'code' | 'preview';
  codeOverride: { navigationId: string; canonicalPath: string; mode: 'code' } | null;
  reveal: FileReveal | null;
}
const initial = (): FileViewState => ({
  status: 'idle',
  error: null,
  openingExternally: false,
  externalOpenError: null,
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
  markdownMode: 'preview',
  codeOverride: null,
  reveal: null,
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
  private sessionId: string | null = null;
  private workspaceRoot: string | null = null;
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
  private reading = new Map<string, TabReadingState>();
  private aliases = new Map<string, string>();
  private intentRevision = 0;
  private navigation: {
    navigationId: string;
    revision: number;
    reference: FileReference;
  } | null = null;
  private failedNavigation: FileReference | null = null;
  private refreshQueued = false;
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
  setActive(
    active: boolean,
    workspaceId: string | null,
    sessionId: string | null = null,
    root: string | null = null,
  ) {
    const changed =
      workspaceId !== this.workspaceId ||
      sessionId !== this.sessionId ||
      root !== this.workspaceRoot;
    if (active === this.active && !changed) return;
    this.deactivate();
    this.workspaceId = workspaceId;
    this.sessionId = sessionId;
    this.workspaceRoot = root;
    this.active = active;
    if (changed) {
      this.reading.clear();
      this.aliases.clear();
      this.failedNavigation = null;
      this.update(initial());
    }
    if (active && workspaceId) void this.open();
  }
  private deactivate() {
    this.intentRevision++;
    this.navigation = null;
    this.refreshQueued = false;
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
      openingExternally: false,
      externalOpenError: null,
      preview: null,
      highlight: null,
      directories: new Map(),
      loading: new Set(),
      watches: new Map(),
      previewLoading: false,
      searching: false,
      codeOverride: null,
      reveal: null,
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
    const startupIntent = this.intentRevision;
    this.sequence = 0;
    this.subscriptionRevision = 0;
    this.appliedRevision = 0;
    this.update({ status: 'loading', error: null, directoryErrors: new Map() });
    this.stopEvents = this.api.onEvent((event) => this.onEvent(event));
    try {
      const opened = await this.api.request({
        type: 'openView',
        workspaceId,
        ...(this.sessionId ? { sessionId: this.sessionId } : {}),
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
      if (this.value.current && startupIntent === this.intentRevision && !this.navigation)
        void this.readFile(this.value.current, this.intentRevision);
      if (this.value.query.trim()) this.scheduleSearch();
    } catch (error) {
      if (generation === this.generation) this.update({ status: 'error', error: code(error) });
    }
  }
  retry = () => {
    if (this.active && this.workspaceId) {
      const failed = this.failedNavigation;
      if (this.value.status === 'error' || !this.context) {
        this.deactivate();
        void this.open();
      }
      if (failed) void this.navigate(crypto.randomUUID(), failed).catch(() => {});
      else if (this.value.status === 'ready' && this.value.current)
        void this.readFile(this.value.current, this.intentRevision);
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
  private canonicalPath(path: string) {
    return this.aliases.get(path) ?? path;
  }
  resolvePath = (path: string) => this.canonicalPath(path);
  canOpenExternally = (relativePath: string) => {
    const path = this.canonicalPath(relativePath);
    return (
      this.active &&
      this.context !== null &&
      this.value.status === 'ready' &&
      (path === '.' || (this.value.current === path && this.value.preview?.relativePath === path))
    );
  };

  openExternally = async (path: string, application: ExternalFileApplication): Promise<boolean> => {
    if (this.value.openingExternally || !this.canOpenExternally(path)) return false;
    const generation = this.generation;
    const relativePath = this.canonicalPath(path);
    this.update({ openingExternally: true, externalOpenError: null });
    try {
      await this.call('openExternally', { relativePath, application });
      return true;
    } catch (error) {
      if (generation === this.generation)
        this.update({ externalOpenError: { relativePath, code: code(error) } });
      return false;
    } finally {
      if (generation === this.generation) this.update({ openingExternally: false });
    }
  };

  getReadingState = (path: string): TabReadingState | undefined => {
    const state = this.reading.get(this.canonicalPath(path));
    return state
      ? {
          ...state,
          ...(state.code ? { code: { ...state.code } } : {}),
          ...(state.markdown ? { markdown: { ...state.markdown } } : {}),
        }
      : undefined;
  };
  rememberCodePosition = (path: string, position: NonNullable<TabReadingState['code']>) => {
    const canonicalPath = this.canonicalPath(path);
    if (!this.value.tabs.includes(canonicalPath)) return;
    this.reading.set(canonicalPath, {
      ...this.reading.get(canonicalPath),
      canonicalPath,
      code: { ...position },
    });
  };
  rememberMarkdownPosition = (path: string, position: NonNullable<TabReadingState['markdown']>) => {
    const canonicalPath = this.canonicalPath(path);
    if (!this.value.tabs.includes(canonicalPath)) return;
    this.reading.set(canonicalPath, {
      ...this.reading.get(canonicalPath),
      canonicalPath,
      markdown: { ...position },
    });
  };
  private beginIntent() {
    this.intentRevision++;
    this.navigation = null;
    this.failedNavigation = null;
    this.refreshQueued = false;
    this.cancel(this.previewRequest);
    this.cancel(this.highlightRequest);
    this.previewRequest = '';
    this.highlightRequest = '';
    this.update({ codeOverride: null, reveal: null, previewLoading: false });
    return this.intentRevision;
  }
  cancelNavigation = () => {
    this.beginIntent();
  };
  clearReveal = () => {
    if (
      this.value.codeOverride?.canonicalPath === this.value.current &&
      this.value.markdownMode === 'preview' &&
      /\.(?:md|markdown|mdown|mkd|mkdn)$/i.test(this.value.current)
    ) {
      // 结束临时代码覆盖时，恢复的是预览模式原窗口，不能把深行源码片段套旧滚动量。
      this.setMarkdownMode('preview');
      return;
    }
    this.update({ reveal: null, codeOverride: null });
  };
  consumeReveal = (navigationId: string) => {
    if (this.value.reveal?.navigationId === navigationId && this.value.reveal.scroll)
      this.update({ reveal: { ...this.value.reveal, scroll: false } });
  };
  setMarkdownMode = (mode: 'code' | 'preview') => {
    const revision = this.beginIntent();
    this.update({ markdownMode: mode });
    if (this.context && this.value.status === 'ready' && this.value.current)
      void this.readFile(this.value.current, revision);
  };
  private async waitForReady(revision: number) {
    const generation = this.generation;
    const check = () => {
      if (revision !== this.intentRevision || generation !== this.generation || !this.active)
        return 'cancelled';
      if (this.value.status === 'error') return this.value.error ?? 'io-failed';
      if (this.value.status === 'ready' && this.context) return 'ready';
      return null;
    };
    const result = check();
    if (result) return result;
    return new Promise<'ready' | FileErrorCode>((resolve) => {
      const stop = this.subscribe(() => {
        const result = check();
        if (result) {
          stop();
          resolve(result);
        }
      });
    });
  }
  navigate = async (navigationId: string, reference: FileReference) => {
    const revision = this.beginIntent();
    this.navigation = { navigationId, revision, reference };
    try {
      const readiness = await this.waitForReady(revision);
      if (revision !== this.intentRevision || !this.active) return;
      if (readiness !== 'ready') {
        if (readiness !== 'cancelled')
          throw Object.assign(new Error(readiness), { code: readiness });
        return;
      }
      if (reference.location)
        this.update({
          codeOverride: {
            navigationId,
            canonicalPath: this.canonicalPath(reference.relativePath),
            mode: 'code',
          },
        });
      this.expandAncestors(reference.relativePath);
      await this.readFile(reference.relativePath, revision, undefined, reference.location);
    } catch (error) {
      if (revision === this.intentRevision && code(error) !== 'cancelled')
        this.failedNavigation = reference;
      throw error;
    } finally {
      if (this.navigation?.revision === revision) {
        this.navigation = null;
        // 显式导航已经核对本次文件身份；期间的聚焦核对合并进它，不再重读覆盖定位结果。
        this.refreshQueued = false;
      }
    }
  };
  openFile = async (path: string, cursor?: string) => {
    const revision = this.beginIntent();
    if (!this.context || this.value.status !== 'ready') return;
    await this.readFile(path, revision, cursor);
  };
  private restoreLocation(path: string) {
    const state = this.getReadingState(path);
    const mode = this.value.codeOverride?.canonicalPath === path ? 'code' : this.value.markdownMode;
    if (/\.(?:md|markdown|mdown|mkd|mkdn)$/i.test(path) && mode === 'preview')
      return state?.markdown
        ? { line: state.markdown.windowStartLine, contextBefore: 0 }
        : undefined;
    return state?.code ? { line: state.code.line } : undefined;
  }
  private async readFile(
    requestedPath: string,
    revision: number,
    cursor?: string,
    location?: FileReference['location'],
  ) {
    if (!this.context || revision !== this.intentRevision) return;
    const path = this.canonicalPath(requestedPath);
    this.cancel(this.previewRequest);
    this.cancel(this.highlightRequest);
    const generation = this.generation,
      requestId = `preview:${crypto.randomUUID()}`;
    this.previewRequest = requestId;
    this.highlightRequest = '';
    const sameFile = this.value.preview?.relativePath === path;
    this.update({
      current: path,
      ...(!sameFile ? { preview: null, highlight: null, previewStale: false } : {}),
      previewLoading: true,
      error: null,
      ...(this.value.reveal && !location
        ? { reveal: { ...this.value.reveal, scroll: false } }
        : {}),
    });
    void this.syncSubscriptions();
    try {
      const restoredLocation = cursor ? undefined : (location ?? this.restoreLocation(path));
      const preview = await this.call(
        'readPreview',
        {
          relativePath: path,
          ...(cursor ? { cursor } : {}),
          ...(restoredLocation ? { location: restoredLocation } : {}),
        },
        requestId,
      );
      if (
        generation !== this.generation ||
        this.previewRequest !== requestId ||
        revision !== this.intentRevision
      )
        return;
      const canonicalPath = preview.relativePath;
      this.aliases.set(requestedPath, canonicalPath);
      this.aliases.set(path, canonicalPath);
      const oldReading = this.reading.get(path);
      if (canonicalPath !== path && oldReading) {
        this.reading.delete(path);
        if (!this.reading.has(canonicalPath))
          this.reading.set(canonicalPath, { ...oldReading, canonicalPath });
      }
      const currentTabs = this.value.tabs.map((tab) => (tab === path ? canonicalPath : tab));
      const tabs = [...new Set([...currentTabs, canonicalPath])].slice(-12);
      for (const key of this.reading.keys()) if (!tabs.includes(key)) this.reading.delete(key);
      for (const [alias, target] of this.aliases)
        if (!tabs.includes(target)) this.aliases.delete(alias);
      while (this.aliases.size > 96) this.aliases.delete(this.aliases.keys().next().value!);
      let reveal = this.value.reveal;
      if (location) {
        const found = 'content' in preview ? preview.location : undefined;
        reveal =
          found?.kind === 'located' && this.navigation?.revision === revision
            ? {
                navigationId: this.navigation.navigationId,
                line: found.resolvedStartLine,
                endLine: found.resolvedEndLine,
                scroll: true,
              }
            : null;
      }
      this.update({
        preview,
        highlight: null,
        previewLoading: false,
        previewStale: false,
        current: canonicalPath,
        tabs,
        reveal,
        ...(this.value.codeOverride
          ? { codeOverride: { ...this.value.codeOverride, canonicalPath } }
          : {}),
      });
      if (preview.relativePath !== path) void this.syncSubscriptions();
      void this.highlightPreview(preview, generation);
    } catch (error) {
      if (
        generation === this.generation &&
        this.previewRequest === requestId &&
        revision === this.intentRevision &&
        code(error) !== 'cancelled'
      ) {
        this.update({ previewLoading: false, error: code(error) });
        if (this.navigation?.revision === revision) throw error;
      }
    } finally {
      if (this.previewRequest === requestId) this.previewRequest = '';
      if (this.refreshQueued && !this.navigation && !this.previewRequest) {
        this.refreshQueued = false;
        if (!this.value.error) this.refresh();
      }
    }
  }
  private async highlightPreview(preview: PreviewResult, generation: number) {
    if (generation !== this.generation || this.value.preview?.previewId !== preview.previewId)
      return;
    const requestId = `highlight:${crypto.randomUUID()}`;
    this.highlightRequest = requestId;
    try {
      const highlight = await this.call(
        'highlightPreview',
        { previewId: preview.previewId },
        requestId,
      );
      if (
        generation === this.generation &&
        this.highlightRequest === requestId &&
        highlight.previewId === preview.previewId &&
        highlight.fileVersion === preview.fileVersion &&
        this.value.preview?.previewId === preview.previewId &&
        this.value.preview.fileVersion === preview.fileVersion
      )
        this.update({ highlight });
    } catch {
      // 高亮是有界预览的增强项；取消、版本变化和后台失败都保留已显示原文。
    } finally {
      if (this.highlightRequest === requestId) this.highlightRequest = '';
    }
  }
  closeFile = (path: string, activateNeighbor = true) => {
    path = this.canonicalPath(path);
    this.reading.delete(path);
    for (const [alias, target] of this.aliases) if (target === path) this.aliases.delete(alias);
    const previous = this.value.tabs,
      tabs = previous.filter((tab) => tab !== path);
    this.update({ tabs });
    if (this.value.current === path) {
      const next = activateNeighbor ? tabs[Math.max(0, previous.indexOf(path) - 1)] : undefined;
      if (next) void this.openFile(next);
      else {
        this.beginIntent();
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
  private expandAncestors(path: string) {
    const expanded = new Set(this.value.expanded),
      parts = path.split('/');
    parts.pop();
    for (let i = 1; i <= parts.length; i++) expanded.add(parts.slice(0, i).join('/'));
    this.update({ expanded, query: '', search: null });
    this.setExpanded(expanded);
    for (let i = 1; i <= parts.length; i++) this.enqueueDirectory(parts.slice(0, i).join('/'));
  }
  revealFile = async (path: string) => {
    this.expandAncestors(path);
    await this.openFile(path);
  };
  refresh = () => {
    void this.loadDirectory('.', true);
    for (const path of this.value.expanded) this.enqueueDirectory(path);
    if (this.navigation || this.previewRequest) this.refreshQueued = true;
    else if (this.value.current) void this.readFile(this.value.current, this.intentRevision);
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
      const interrupted = this.navigation?.reference;
      this.deactivate();
      if (interrupted) this.failedNavigation = interrupted;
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
      // 事件缺口需要重建订阅与快照，不能复用仅重读当前文件的用户重试入口。
      this.deactivate();
      void this.open();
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
