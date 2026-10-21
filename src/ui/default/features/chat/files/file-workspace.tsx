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
import {
  ArrowLeft,
  ChevronRight,
  CodeXml,
  Eye,
  FolderTree,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import type { DesktopApi } from '../../../../../shared/contracts/app';
import type { Workspace } from '../../../../../shared/contracts/workspaces';
import { FileIcon } from '../../../components/file-icon';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { Select } from '../../../components/ui/select';
import { Tabs, TabsList, TabsTrigger } from '../../../components/ui/tabs';
import { FileViewController } from './file-view-controller';
import { FilePreview, type FileReadingPosition } from './file-preview';
import { FileTree } from './file-tree';
import type { FileTreeNode as TreeNode } from './file-tree-data';

const FileMarkdownPreview = lazy(() =>
  import('./file-markdown-preview').then((module) => ({ default: module.FileMarkdownPreview })),
);

interface ReadingPositions {
  code?: FileReadingPosition;
  preview?: number;
}

export function FileWorkspace({
  active,
  onBack,
  services,
  workspace,
}: {
  active: boolean;
  onBack: () => void;
  services: DesktopApi;
  workspace: Workspace | null;
}) {
  const { t } = useTranslation('shell');
  const controller = useMemo(() => new FileViewController(services.files), [services.files]);
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const currentPath = state.current;
  const workspaceRef = useRef<HTMLDivElement>(null);
  const readingPositions = useRef(new Map<string, ReadingPositions>());
  const [treeVisible, setTreeVisible] = useState(true);
  const [markdownMode, setMarkdownMode] = useState<'code' | 'preview'>('preview');
  const treeId = useId(),
    searchId = useId();
  const workspaceId = workspace?.workspaceId ?? null;
  useEffect(() => {
    controller.setActive(active, workspaceId);
    return controller.dispose;
  }, [controller, active, workspaceId]);
  useEffect(() => {
    if (!active) return;
    const focused = () => controller.refresh();
    window.addEventListener('focus', focused);
    return () => window.removeEventListener('focus', focused);
  }, [controller, active]);
  useEffect(() => {
    const scroller = workspaceRef.current?.querySelector('.file-tabs-scroll');
    if (!active || !scroller) return;
    const reveal = () => {
      if (scroller.clientWidth > 0)
        scroller
          .querySelector('[data-state="active"]')
          ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [currentPath, active]);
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
    void controller.openFile(path);
    if (workspaceRef.current && workspaceRef.current.clientWidth <= 450) setTreeVisible(false);
  }
  const parts = state.current.split('/').filter(Boolean),
    preview = state.preview;
  const isMarkdown = /\.(?:md|markdown|mdown|mkd|mkdn)$/i.test(currentPath);
  function rememberPosition(key: string, patch: ReadingPositions) {
    const previous = readingPositions.current.get(key);
    readingPositions.current.delete(key);
    readingPositions.current.set(key, { ...previous, ...patch });
    while (readingPositions.current.size > 24)
      readingPositions.current.delete(readingPositions.current.keys().next().value!);
  }
  const rootLimited = state.directories.get('.')?.kind === 'too-large';
  const limited =
    state.limited ||
    [...state.watches.values()].some(
      (watch) => watch.watchState !== 'watched' && watch.reason !== 'initializing',
    );
  const workspaceName = workspace?.root.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
  return (
    <Tabs
      className="file-workspace"
      ref={workspaceRef}
      value={state.current}
      onValueChange={openFile}
    >
      <header className="file-workspace-header">
        <Button
          aria-label={t('files.back')}
          title={t('files.back')}
          variant="ghost"
          size="icon-sm"
          onClick={onBack}
        >
          <ArrowLeft className="size-icon-sm" />
        </Button>
        <div className="file-tabs-scroll">
          <TabsList className="file-tabs" aria-label={t('files.openFiles')}>
            {state.tabs.map((path) => (
              <div className="file-tab" key={path}>
                <TabsTrigger className="file-tab-trigger" value={path} title={path}>
                  <FileIcon path={path} size={14} />
                  <span>{path.split('/').at(-1)}</span>
                </TabsTrigger>
                <Button
                  className="file-tab-close"
                  aria-label={t('files.closeFile', { name: path.split('/').at(-1) ?? path })}
                  size="icon-xs"
                  variant="ghost"
                  onClick={() => controller.closeFile(path)}
                >
                  <X size={12} />
                </Button>
              </div>
            ))}
          </TabsList>
        </div>
        <Button
          aria-label={t('files.browse')}
          title={t('files.browse')}
          size="icon-sm"
          variant="ghost"
          onClick={() => {
            setTreeVisible(true);
            requestAnimationFrame(() => document.getElementById(searchId)?.focus());
          }}
        >
          <Plus className="size-icon-sm" />
        </Button>
      </header>
      <div className="file-workspace-toolbar">
        <nav aria-label={t('files.breadcrumb')} className="file-breadcrumb">
          <span>{workspaceName}</span>
          {parts.map((part, index) => (
            <span className="file-breadcrumb-part" key={index}>
              <ChevronRight size={11} />
              <span>{part}</span>
            </span>
          ))}
        </nav>
        <div className="file-workspace-actions">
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
          {isMarkdown && preview && 'content' in preview && (
            <Select
              aria-label={t('files.markdownView')}
              title={t('files.markdownView')}
              className="file-view-select"
              icon={
                markdownMode === 'preview' ? (
                  <Eye className="size-icon-sm" />
                ) : (
                  <CodeXml className="size-icon-sm" />
                )
              }
              onValueChange={setMarkdownMode}
              options={[
                { value: 'code', label: t('files.codeMode') },
                { value: 'preview', label: t('files.previewMode') },
              ]}
              value={markdownMode}
            />
          )}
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
        </div>
      </div>
      <div className="file-workspace-body" data-tree-visible={treeVisible}>
        <section className="file-preview-area" aria-label={t('files.preview')}>
          {!workspace ? (
            <div className="file-preview-empty">
              <p>{t('files.noWorkspace')}</p>
            </div>
          ) : state.status === 'loading' || state.previewLoading ? (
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
              {state.previewStale && (
                <div className="file-preview-notice" role="status">
                  <span>{t('files.changed')}</span>
                  <Button size="sm" variant="ghost" onClick={() => openFile(state.current)}>
                    {t('files.refresh')}
                  </Button>
                </div>
              )}
              {state.error && (
                <div className="file-preview-notice" role="alert">
                  <span>
                    {t(`files.errors.${state.error}`, { defaultValue: t('files.error') })}
                  </span>
                  <Button size="sm" variant="ghost" onClick={() => openFile(state.current)}>
                    {t('files.retry')}
                  </Button>
                </div>
              )}
              {preview && 'content' in preview ? (
                <>
                  {isMarkdown && markdownMode === 'preview' ? (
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
                        initialScroll={
                          readingPositions.current.get(`${currentPath}:${preview.startLine}`)
                            ?.preview ?? 0
                        }
                        onScroll={(top) =>
                          rememberPosition(`${currentPath}:${preview.startLine}`, { preview: top })
                        }
                      />
                    </Suspense>
                  ) : (
                    <FilePreview
                      key={preview.previewId}
                      preview={preview}
                      highlight={state.highlight}
                      initialScroll={
                        readingPositions.current.get(`${currentPath}:${preview.startLine}`)?.code
                      }
                      onScroll={(position) =>
                        rememberPosition(`${currentPath}:${preview.startLine}`, { code: position })
                      }
                    />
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
        {treeVisible && (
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
                      void controller.revealFile(path);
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
          {limited
            ? t('files.watchLimited')
            : preview
              ? `${preview.size.toLocaleString()} B${'encoding' in preview ? ' · ' + preview.encoding : ''}`
              : workspaceName}
        </span>
        <span>{t('files.readOnly')}</span>
      </footer>
    </Tabs>
  );
}
