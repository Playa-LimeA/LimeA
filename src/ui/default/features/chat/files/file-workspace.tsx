import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  useDeferredValue,
  lazy,
  Suspense,
} from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight, FolderTree, Info, RefreshCw, Search, X } from 'lucide-react';
import type { FileExternalOpenIcons } from '../../../../../shared/contracts/files';
import type { Workspace } from '../../../../../shared/contracts/workspaces';
import type { FileNavigationRequest } from '../../../../../shared/file-reference';
import { FileIcon } from '../../../components/file-icon';
import { MarkdownViewToggle } from '../../../components/markdown-view-toggle';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '../../../components/ui/popover';
import type { FileViewController } from './file-view-controller';
import { FileExternalOpen } from './file-external-open';
import { FilePreview } from './file-preview';
import { ImageViewer } from '../../../components/image-viewer';
import { SnapshotImage } from './snapshot-image';
import type { LocalImagesApi } from '../../../../../shared/contracts/local-images';
import type { ImageAnnotationsApi } from '../../../../../shared/contracts/image-annotation';
import type { WorkspacePanelTab } from '../workspace-panel-tabs';
import { FileTree } from './file-tree';
import type { FileTreeNode as TreeNode } from './file-tree-data';

const FileMarkdownPreview = lazy(() =>
  import('./file-markdown-preview').then((module) => ({ default: module.FileMarkdownPreview })),
);

export function FileWorkspace({
  active,
  mode,
  controller,
  selectedFilePath,
  onOpenFile,
  workspace,
  pendingNavigation,
  onNavigationComplete,
  snapshot,
  getExternalOpenIcons,
  getMessageImage,
  annotations,
  onInsertText,
  draftSessionId,
}: {
  active: boolean;
  mode: 'browser' | 'preview';
  controller: FileViewController;
  selectedFilePath: string | null;
  onOpenFile: (path: string, reveal?: boolean) => void;
  workspace: Workspace | null;
  pendingNavigation: Omit<FileNavigationRequest, 'sessionId'> | null;
  onNavigationComplete: (navigationId: string) => void;
  snapshot?: Extract<WorkspacePanelTab, { kind: 'image' }> | undefined;
  getExternalOpenIcons?: (() => Promise<FileExternalOpenIcons>) | undefined;
  getMessageImage?: LocalImagesApi['getMessageImage'];
  annotations?: ImageAnnotationsApi | undefined;
  onInsertText?: ((text: string, sessionId: string) => boolean) | undefined;
  draftSessionId?: string | null | undefined;
}) {
  const { t } = useTranslation('shell');
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const currentPath = state.current;
  const workspaceRef = useRef<HTMLDivElement>(null);
  const consumedNavigation = useRef<string | null>(null);
  const renderedMode = useRef<{ previewId: string; mode: 'code' | 'preview' } | null>(null);
  const [treeVisible, setTreeVisible] = useState(true);
  const markdownMode =
    state.codeOverride?.canonicalPath === currentPath ? 'code' : state.markdownMode;
  const treeId = useId(),
    searchId = useId(),
    externalOpenErrorId = useId();
  const workspaceId = workspace?.workspaceId ?? null;
  const workspaceRoot = workspace?.root ?? null;
  const externalTarget =
    active && workspace && !snapshot
      ? mode === 'browser'
        ? '.'
        : selectedFilePath === '.'
          ? null
          : selectedFilePath
      : null;
  const externalError =
    externalTarget && state.externalOpenError?.relativePath === externalTarget
      ? state.externalOpenError.code
      : null;
  const snapshotPath =
    snapshot?.snapshot.workspaceId === workspaceId ? snapshot?.snapshot.relativePath : undefined;
  useEffect(() => {
    const node = workspaceRef.current;
    if (!active || mode !== 'preview' || !node) return;
    let narrow = false;
    const resize = () => {
      const next = node.clientWidth > 0 && node.clientWidth <= 450;
      if (next && !narrow) setTreeVisible(false);
      narrow = next;
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    return () => observer.disconnect();
  }, [active, mode]);
  useEffect(() => {
    if (active && snapshotPath && state.status === 'ready') {
      if (workspaceRef.current && workspaceRef.current.clientWidth <= 450) setTreeVisible(false);
      void controller.revealFile(snapshotPath);
    }
  }, [active, snapshotPath, state.status, controller]);
  useEffect(() => {
    controller.setActive(active, workspaceId, draftSessionId, workspaceRoot);
    return controller.dispose;
  }, [controller, active, workspaceId, draftSessionId, workspaceRoot]);
  useEffect(() => {
    if (
      !active ||
      !pendingNavigation ||
      pendingNavigation.workspaceId !== workspaceId ||
      consumedNavigation.current === pendingNavigation.navigationId
    )
      return;
    consumedNavigation.current = pendingNavigation.navigationId;
    if (workspaceRef.current && workspaceRef.current.clientWidth <= 450) setTreeVisible(false);
    void controller
      .navigate(pendingNavigation.navigationId, pendingNavigation.reference)
      .catch(() => undefined)
      .finally(() => onNavigationComplete(pendingNavigation.navigationId));
  }, [active, controller, onNavigationComplete, pendingNavigation, workspaceId]);
  useEffect(() => {
    if (!active) return;
    const focused = () => controller.refresh();
    window.addEventListener('focus', focused);
    return () => window.removeEventListener('focus', focused);
  }, [controller, active]);
  const nodes = useMemo(() => {
    function children(path: string): TreeNode[] {
      const snapshot = state.directories.get(path),
        error = state.directoryErrors.get(path);
      if (error || !snapshot || snapshot.kind === 'too-large')
        return [
          {
            relativePath: `status:${path}`,
            name:
              error === 'cache-limit'
                ? t('files.cacheLimit')
                : error
                  ? t('files.error')
                  : snapshot?.kind === 'too-large'
                    ? t('files.directoryTooLarge')
                    : t('files.loading'),
            kind: 'unknown',
            placeholder: path,
          },
        ];
      return snapshot.entries.map((entry) =>
        entry.kind === 'directory'
          ? {
              ...entry,
              children: state.expanded.has(entry.relativePath)
                ? children(entry.relativePath)
                : [
                    {
                      relativePath: `status:${entry.relativePath}`,
                      name: t('files.loading'),
                      kind: 'unknown',
                      placeholder: entry.relativePath,
                    },
                  ],
            }
          : entry,
      );
    }
    return state.status === 'ready' ? children('.') : [];
  }, [state.directories, state.directoryErrors, state.expanded, state.status, t]);
  // 大集合构造放入可中断的后台渲染，输入和按钮反馈不等待整棵可见分支建模。
  const deferredNodes = useDeferredValue(nodes);
  function openFile(path: string) {
    if (pendingNavigation) onNavigationComplete(pendingNavigation.navigationId);
    onOpenFile(path);
    if (workspaceRef.current && workspaceRef.current.clientWidth <= 450) setTreeVisible(false);
  }
  const parts = (snapshot?.snapshot.relativePath ?? snapshot?.path ?? state.current)
      .split(/[\\/]/)
      .filter(Boolean),
    preview = state.preview;
  if (preview && (!state.previewLoading || renderedMode.current?.previewId !== preview.previewId))
    renderedMode.current = { previewId: preview.previewId, mode: markdownMode };
  const visibleMode =
    preview && renderedMode.current?.previewId === preview.previewId
      ? renderedMode.current.mode
      : markdownMode;
  const isMarkdown = /\.(?:md|markdown|mdown|mkd|mkdn)$/i.test(currentPath);
  const reading = controller.getReadingState(preview?.relativePath ?? currentPath);
  const rootLimited = state.directories.get('.')?.kind === 'too-large';
  const limited =
    state.limited ||
    [...state.watches.values()].some(
      (watch) => watch.watchState !== 'watched' && watch.reason !== 'initializing',
    );
  const workspaceName = workspace?.root.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
  const imagePreview = mode === 'preview' && (Boolean(snapshot) || preview?.kind === 'image');
  return (
    <div className="file-workspace" ref={workspaceRef} data-mode={mode}>
      <div className="file-workspace-toolbar">
        {imagePreview ? (
          <div className="image-file-heading">
            <FileIcon path={parts.at(-1) ?? 'image.png'} size={15} />
            <span title={parts.at(-1)}>{parts.at(-1)}</span>
          </div>
        ) : (
          <nav aria-label={t('files.breadcrumb')} className="file-breadcrumb">
            {(!snapshot || snapshotPath) && <span>{workspaceName}</span>}
            {(mode === 'preview' ? parts : []).map((part, index) => (
              <span className="file-breadcrumb-part" key={index}>
                <ChevronRight size={11} />
                <span>{part}</span>
              </span>
            ))}
          </nav>
        )}
        <div className="file-workspace-actions">
          {imagePreview && !snapshot && (
            <Popover>
              <PopoverTrigger asChild>
                <Button size="icon-sm" variant="ghost" aria-label={t('files.image.info')}>
                  <Info size={15} />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="image-metadata-popover">
                <p className="image-metadata-path">{currentPath}</p>
              </PopoverContent>
            </Popover>
          )}
          {!snapshot && (
            <Button
              aria-label={t('files.refresh')}
              title={t('files.refresh')}
              size="icon-sm"
              variant="ghost"
              onClick={controller.refresh}
              disabled={state.status !== 'ready'}
            >
              <RefreshCw className="size-icon-sm" />
            </Button>
          )}
          {externalTarget && (
            <FileExternalOpen
              directory={mode === 'browser'}
              ready={controller.canOpenExternally(externalTarget)}
              pending={state.openingExternally}
              errorId={externalError ? externalOpenErrorId : undefined}
              getExternalOpenIcons={getExternalOpenIcons}
              open={(application) => controller.openExternally(externalTarget, application)}
            />
          )}
          {!snapshot && mode === 'preview' && isMarkdown && preview && 'content' in preview && (
            <MarkdownViewToggle onValueChange={controller.setMarkdownMode} value={markdownMode} />
          )}
          {mode === 'preview' && (!snapshot || snapshotPath) && (
            <Button
              aria-controls={treeId}
              aria-expanded={treeVisible}
              aria-label={t(treeVisible ? 'files.hideTree' : 'files.showTree')}
              title={t(treeVisible ? 'files.hideTree' : 'files.showTree')}
              variant="ghost"
              size="icon-sm"
              onClick={() => setTreeVisible((visible) => !visible)}
            >
              <FolderTree className="size-icon-sm" />
            </Button>
          )}
        </div>
      </div>
      {externalError && (
        <div id={externalOpenErrorId} className="file-external-open-error" role="alert">
          {t(`files.errors.${externalError}`, {
            defaultValue: t('files.errors.external-open-failed'),
          })}
        </div>
      )}
      <div
        className="file-workspace-body"
        data-tree-visible={
          (!snapshot || Boolean(snapshotPath)) && (mode === 'browser' || treeVisible)
        }
      >
        {mode === 'preview' && (
          <section className="file-preview-area" aria-label={t('files.preview')}>
            {snapshot && getMessageImage ? (
              <SnapshotImage
                key={snapshot.id}
                snapshot={snapshot.snapshot}
                input={snapshot.input}
                getImage={getMessageImage}
                annotations={annotations}
                onInsertText={onInsertText}
                draftSessionId={draftSessionId}
                onCurrent={snapshotPath ? () => onOpenFile(snapshotPath, true) : undefined}
              />
            ) : !workspace ? (
              <div className="file-preview-empty">
                <p>{t('files.noWorkspace')}</p>
              </div>
            ) : state.status === 'loading' || (state.previewLoading && !preview) ? (
              <div className="file-workspace-loading" role="status">
                {t('files.loading')}
              </div>
            ) : state.status === 'error' ? (
              <div className="file-preview-empty" role="alert">
                <p>{t('files.error')}</p>
                <Button variant="ghost" onClick={controller.retry}>
                  {t('files.retry')}
                </Button>
              </div>
            ) : (
              <>
                {state.previewLoading && preview && (
                  <div className="file-preview-notice" role="status">
                    <span>{t('files.locationChecking')}</span>
                  </div>
                )}
                {state.previewStale && (
                  <div className="file-preview-notice" role="status">
                    <span>{t('files.changed')}</span>
                    <Button size="sm" variant="ghost" onClick={controller.refresh}>
                      {t('files.refresh')}
                    </Button>
                  </div>
                )}
                {state.error && (
                  <div className="file-preview-notice" role="alert">
                    <span>
                      {t(`files.errors.${state.error}`, { defaultValue: t('files.error') })}
                    </span>
                    <Button size="sm" variant="ghost" onClick={controller.retry}>
                      {t('files.retry')}
                    </Button>
                  </div>
                )}
                {preview && 'content' in preview ? (
                  <>
                    {isMarkdown && visibleMode === 'preview' ? (
                      <Suspense
                        fallback={
                          <div className="file-workspace-loading" role="status">
                            {t('files.loading')}
                          </div>
                        }
                      >
                        <FileMarkdownPreview
                          key={preview.previewId}
                          content={preview.content}
                          initialScroll={reading?.markdown?.scrollTop ?? 0}
                          onScroll={(top) =>
                            controller.rememberMarkdownPosition(preview.relativePath, {
                              windowStartLine: preview.startLine,
                              scrollTop: top,
                            })
                          }
                        />
                      </Suspense>
                    ) : (
                      <FilePreview
                        key={preview.previewId}
                        preview={preview}
                        highlight={state.highlight}
                        initialScroll={
                          reading?.code
                            ? {
                                lineIndex: Math.max(0, reading.code.line - preview.startLine),
                                offset: reading.code.offset,
                              }
                            : undefined
                        }
                        reveal={state.reveal}
                        onRevealHandled={controller.consumeReveal}
                        onScroll={(position) =>
                          controller.rememberCodePosition(preview.relativePath, {
                            line: preview.startLine + position.lineIndex,
                            offset: position.offset,
                            windowStartLine: preview.startLine,
                          })
                        }
                      />
                    )}
                    {preview.location?.kind === 'located' && state.reveal && (
                      <div className="file-preview-notice file-location-notice" role="status">
                        <span>
                          {t('files.currentFile')} ·{' '}
                          {state.reveal.endLine === undefined ||
                          state.reveal.endLine === state.reveal.line
                            ? t('files.locatedLine', { line: state.reveal.line })
                            : t('files.locatedRange', {
                                line: state.reveal.line,
                                endLine: state.reveal.endLine,
                              })}
                          {!preview.location.rangeComplete ? ` · ${t('files.rangePartial')}` : ''}
                        </span>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={t('files.clearLocation')}
                          onClick={controller.clearReveal}
                        >
                          <X size={12} />
                        </Button>
                      </div>
                    )}
                    {preview.location?.kind === 'line-out-of-range' && (
                      <div className="file-preview-notice" role="status">
                        <span>
                          {t('files.lineOutOfRange', {
                            line: preview.location.requestedLine,
                            total: preview.location.totalLines,
                          })}
                        </span>
                      </div>
                    )}
                    {preview.location?.kind === 'seek-limited' && (
                      <div className="file-preview-notice" role="status">
                        <span>{t('files.seekLimited')}</span>
                      </div>
                    )}
                    {preview.kind === 'truncated' && (
                      <div className="file-preview-notice">
                        <span>
                          {t(preview.reason === 'long-line' ? 'files.longLine' : 'files.truncated')}
                        </span>
                        {preview.nextCursor && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              void controller.openFile(state.current, preview.nextCursor)
                            }
                          >
                            {t('files.nextWindow')}
                          </Button>
                        )}
                      </div>
                    )}
                  </>
                ) : preview?.kind === 'image' ? (
                  <ImageViewer
                    key={preview.fileVersion}
                    image={preview.image}
                    name={state.current}
                  />
                ) : preview ? (
                  <div className="file-preview-empty" role="status">
                    <FileIcon path={state.current} size={28} />
                    <p>
                      {t(preview.kind === 'binary' ? 'files.binary' : 'files.unsupportedEncoding')}
                    </p>
                  </div>
                ) : (
                  !state.error && (
                    <div className="file-preview-empty">
                      <FileIcon path="file.txt" size={28} />
                      <p>{t('files.empty')}</p>
                      <Button variant="ghost" onClick={() => setTreeVisible(true)}>
                        {t('files.browse')}
                      </Button>
                    </div>
                  )
                )}
              </>
            )}
          </section>
        )}
        {(!snapshot || snapshotPath) && (mode === 'browser' || treeVisible) && (
          <aside className="file-explorer" id={treeId} aria-label={t('files.explorer')}>
            <div className="file-explorer-heading">
              <span>{t('files.explorer')}</span>
              <span>{workspaceName}</span>
            </div>
            <div className="file-search">
              <Search aria-hidden="true" size={13} />
              <Input
                id={searchId}
                aria-label={t('files.search')}
                placeholder={t('files.search')}
                title={t('files.searchHint')}
                value={state.query}
                onChange={(event) => controller.setQuery(event.target.value)}
                disabled={state.status !== 'ready'}
              />
              {state.query && (
                <Button
                  aria-label={t('files.clearSearch')}
                  size="icon-xs"
                  variant="ghost"
                  onClick={() => controller.setQuery('')}
                >
                  <X size={12} />
                </Button>
              )}
            </div>
            {state.searchScope !== '.' && (
              <div className="file-search-scope">
                <span title={state.searchScope}>
                  {t('files.searchScope', { path: state.searchScope })}
                </span>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={t('files.clearScope')}
                  onClick={() => controller.setSearchScope('.')}
                >
                  <X size={12} />
                </Button>
              </div>
            )}
            {state.query.trim() ? (
              <div className="file-search-results">
                {state.searching && (
                  <p className="file-tree-empty" role="status">
                    {t('files.searching')}
                  </p>
                )}
                {state.search?.kind === 'partial' && (
                  <p className="file-tree-empty" role="status">
                    {t('files.partialSearch')}
                  </p>
                )}
                {state.search?.freshness === 'stale' && (
                  <p className="file-tree-empty" role="status">
                    {t('files.searchStale')}
                  </p>
                )}
                {state.search?.results.map((path) => (
                  <button
                    className="file-search-result"
                    type="button"
                    key={path}
                    title={path}
                    onClick={() => {
                      if (pendingNavigation) onNavigationComplete(pendingNavigation.navigationId);
                      onOpenFile(path, true);
                      if (workspaceRef.current && workspaceRef.current.clientWidth <= 450)
                        setTreeVisible(false);
                    }}
                  >
                    <FileIcon path={path} size={14} />
                    <span>{path}</span>
                  </button>
                ))}
                {!state.searching && state.search?.results.length === 0 && (
                  <p className="file-tree-empty">{t('files.noResults')}</p>
                )}
              </div>
            ) : state.status === 'ready' ? (
              <>
                {rootLimited ? (
                  <p className="file-tree-empty">{t('files.directoryTooLarge')}</p>
                ) : (
                  <FileTree
                    nodes={deferredNodes}
                    expanded={state.expanded}
                    current={currentPath}
                    onExpandedChange={controller.setExpanded}
                    onOpen={openFile}
                    onRetry={(path) => {
                      if (state.directories.get(path)?.kind === 'too-large') {
                        controller.setSearchScope(path);
                        document.getElementById(searchId)?.focus();
                      } else void controller.loadDirectory(path, true);
                    }}
                  />
                )}
              </>
            ) : (
              <div className="file-tree-empty" role="status">
                {t(
                  !workspace
                    ? 'files.noWorkspace'
                    : state.status === 'error'
                      ? 'files.error'
                      : 'files.loading',
                )}
              </div>
            )}
          </aside>
        )}
      </div>
      <footer className="file-workspace-status">
        <span title={limited ? t('files.watchLimited') : undefined}>
          {snapshot?.snapshot.size !== undefined
            ? `${snapshot.snapshot.size.toLocaleString()} B`
            : limited
              ? t('files.watchLimited')
              : mode === 'preview' && preview
                ? `${preview.size.toLocaleString()} B${'encoding' in preview ? ' · ' + preview.encoding : ''}`
                : workspaceName}
        </span>
        <span>{t(imagePreview ? 'files.image.originalUnchanged' : 'files.readOnly')}</span>
      </footer>
    </div>
  );
}
