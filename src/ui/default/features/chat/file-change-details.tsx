import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { RadioGroup as RadioGroupPrimitive } from 'radix-ui';
import {
  Check,
  ChevronsDownUp,
  ChevronsUpDown,
  Columns2,
  ListTree,
  RefreshCw,
  Rows2,
  SlidersHorizontal,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { ChatMessage } from '../../../../shared/contracts/chat';
import type { FileChangeCard, FileChangeCardFile } from '../../../../shared/contracts/file-changes';
import type { FileChangeDiff } from '../../../../shared/contracts/file-change-diff';
import { FileIcon } from '../../components/file-icon';
import { Button } from '../../components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';
import { Switch } from '../../components/ui/switch';
import { FileChangeCounts, FileChangeFileState, FileChangeState } from './file-change-summary';
import { FileChangeTree } from './file-change-tree';
import { FileChangeDiffProvider, FileChangeDiffView } from './file-change-diff-view';
import { createFileChangeDiffLoader, type FileChangeDiffLoader } from './file-change-diff-loader';
import { fileChangeMutationRevision } from './use-file-change-card';
import './file-changes.css';

export interface FileChangeDetailsIdentity {
  sessionId: string;
  runId: string;
  path?: string;
}

function FileDiffBody({
  file,
  loader,
  layout,
  wrap,
  active,
}: {
  file: FileChangeCardFile;
  loader: FileChangeDiffLoader | null;
  layout: 'split' | 'unified';
  wrap: boolean;
  active: boolean;
}) {
  const { t } = useTranslation('shell');
  const [revision, setRevision] = useState(0);
  const [entry, setEntry] = useState<{
    loader: FileChangeDiffLoader;
    diff: FileChangeDiff | null;
    error: boolean;
  } | null>(null);
  useEffect(() => {
    if (!active) return;
    let valid = true;
    setEntry((previous) => (previous?.loader === loader ? previous : null));
    if (!loader) return;
    const controller = new AbortController();
    void loader.load(file.path, controller.signal).then(
      (diff) => {
        if (valid) setEntry({ loader, diff, error: false });
      },
      () => {
        if (valid) setEntry({ loader, diff: null, error: true });
      },
    );
    return () => {
      valid = false;
      controller.abort();
    };
  }, [loader, file.path, revision, active]);
  const visible = !active || entry?.loader === loader ? entry : null;
  if (!visible)
    return (
      <div className="file-change-empty" role="status" aria-busy="true">
        {t('chat.fileChanges.loading')}
      </div>
    );
  if (visible.error)
    return (
      <div className="file-change-error" role="status">
        <span>{t('chat.fileChanges.diffLoadFailed')}</span>
        <Button variant="ghost" size="sm" onClick={() => setRevision((value) => value + 1)}>
          <RefreshCw aria-hidden="true" />
          {t('chat.fileChanges.retry')}
        </Button>
      </div>
    );
  if (visible.diff?.status === 'ready')
    return <FileChangeDiffView diff={visible.diff} layout={layout} wrap={wrap} />;
  return (
    <div className="file-change-empty" role="status">
      {t(`chat.fileChanges.diffReason.${visible.diff?.reason ?? 'diff-failed'}`)}
    </div>
  );
}

function FileChangeDetailsContent({
  services,
  identity,
  refreshToken,
  active = true,
}: {
  services: DesktopApi;
  identity: FileChangeDetailsIdentity;
  refreshToken?: FileChangeCard | null;
  active?: boolean;
}) {
  const { t } = useTranslation('shell');
  const { sessionId, runId, path } = identity;
  const [card, setCard] = useState<FileChangeCard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [nextOffset, setNextOffset] = useState(0);
  const [pageLoading, setPageLoading] = useState(false);
  const [pageError, setPageError] = useState(false);
  const [selectedPath, setSelectedPath] = useState<string | null>(path ?? null);
  const [expanded, setExpanded] = useState(() => new Set(path ? [path] : []));
  const [layoutPreference, setLayoutPreference] = useState<'split' | 'unified' | null>(null);
  const [wrap, setWrap] = useState(false);
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const [treePreference, setTreePreference] = useState<boolean | null>(null);
  const [width, setWidth] = useState(0);
  const [previewWidth, setPreviewWidth] = useState(0);
  const container = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  const loadingPage = useRef(false);
  const pendingReveal = useRef(path ?? null);
  const selected = useRef(selectedPath);
  selected.current = selectedPath;
  const treeId = useId(),
    ignoreId = useId(),
    wrapId = useId();
  const treeVisible = treePreference ?? width >= 760;
  const layout = layoutPreference ?? (previewWidth >= 640 ? 'split' : 'unified');
  const files = useMemo(() => card?.files ?? [], [card]);
  const treeFiles = useMemo(
    () =>
      files.map((file) => ({
        path: file.path,
        kind:
          file.availability === 'unknown'
            ? ('unknown' as const)
            : !file.existedBefore
              ? ('added' as const)
              : ('modified' as const),
      })),
    [files],
  );
  const [loaderEntry, setLoaderEntry] = useState<{
    value: FileChangeDiffLoader;
    services: DesktopApi;
    ignoreWhitespace: boolean;
    revision: number;
    refreshToken: FileChangeCard | null | undefined;
  } | null>(null);
  useEffect(() => {
    const value = createFileChangeDiffLoader(services, { sessionId, runId }, ignoreWhitespace);
    setLoaderEntry({ value, services, ignoreWhitespace, revision, refreshToken });
    return () => value.dispose();
  }, [services, sessionId, runId, ignoreWhitespace, revision, refreshToken]);
  const loader =
    loaderEntry?.services === services &&
    loaderEntry.ignoreWhitespace === ignoreWhitespace &&
    loaderEntry.revision === revision &&
    loaderEntry.refreshToken === refreshToken
      ? loaderEntry.value
      : null;
  useEffect(() => {
    const root = container.current,
      preview = scroller.current;
    if (!active || !root || !preview) return;
    const observer = new ResizeObserver(() => {
      setWidth(root.clientWidth);
      setPreviewWidth(preview.clientWidth);
    });
    observer.observe(root);
    observer.observe(preview);
    setWidth(root.clientWidth);
    setPreviewWidth(preview.clientWidth);
    return () => observer.disconnect();
  }, [active]);
  useEffect(() => {
    if (!active) return;
    const id = ++generation.current;
    setLoading(true);
    setError(false);
    setPageError(false);
    setPageLoading(false);
    loadingPage.current = false;
    void services.getFileChanges({ sessionId, runId, limit: 500 }).then(
      (value) => {
        if (generation.current !== id) return;
        if (value.sessionId !== sessionId || value.runId !== runId) {
          setError(true);
          setLoading(false);
          return;
        }
        setCard(value);
        setNextOffset(value.files.length);
        if (selected.current && !value.files.some((file) => file.path === selected.current))
          pendingReveal.current = selected.current;
        setSelectedPath((current) => {
          if (!value.total) return null;
          if (
            current &&
            (value.files.length < value.total || value.files.some((file) => file.path === current))
          )
            return current;
          return value.files[0]?.path ?? null;
        });
        setLoading(false);
      },
      () => {
        if (generation.current === id) {
          setError(true);
          setLoading(false);
        }
      },
    );
    return () => {
      generation.current = id + 1;
    };
  }, [services, sessionId, runId, revision, refreshToken, active]);
  const virtualizer = useVirtualizer({
    count: files.length,
    getScrollElement: () => scroller.current,
    estimateSize: (index) => (expanded.has(files[index]!.path) ? 360 : 52),
    getItemKey: (index) => files[index]!.path,
    overscan: 2,
  });
  useEffect(() => {
    if (!identity.path) return;
    setSelectedPath(identity.path);
    setExpanded((previous) => new Set(previous).add(identity.path!));
    pendingReveal.current = identity.path;
  }, [identity]);
  const reveal = useCallback(
    (target: string) => {
      setSelectedPath(target);
      setExpanded((previous) => new Set(previous).add(target));
      pendingReveal.current = target;
      if (width < 760) setTreePreference(false);
    },
    [width],
  );
  const loadMore = useCallback(() => {
    if (!active || !card || loadingPage.current || loading || nextOffset >= card.total) return;
    const id = generation.current;
    loadingPage.current = true;
    setPageLoading(true);
    setPageError(false);
    void services.getFileChanges({ sessionId, runId, offset: nextOffset, limit: 500 }).then(
      (value) => {
        if (generation.current !== id) return;
        if (
          value.sessionId !== sessionId ||
          value.runId !== runId ||
          (!value.files.length && nextOffset < value.total)
        )
          setPageError(true);
        else {
          setCard((previous) => {
            if (!previous) return value;
            const entries = new Map(previous.files.map((file) => [file.path, file]));
            for (const file of value.files) entries.set(file.path, file);
            return { ...value, files: [...entries.values()] };
          });
          setNextOffset(nextOffset + value.files.length);
        }
        loadingPage.current = false;
        setPageLoading(false);
      },
      () => {
        if (generation.current === id) {
          loadingPage.current = false;
          setPageLoading(false);
          setPageError(true);
        }
      },
    );
  }, [card, loading, nextOffset, services, sessionId, runId, active]);
  useEffect(() => {
    const target = pendingReveal.current;
    if (!active || !target || loading || pageLoading || !card) return;
    const index = files.findIndex((file) => file.path === target);
    if (index >= 0) {
      virtualizer.scrollToIndex(index, { align: 'start' });
      pendingReveal.current = null;
    } else if (nextOffset < card.total) {
      if (!pageError) loadMore();
    } else {
      pendingReveal.current = null;
      setSelectedPath(files[0]?.path ?? null);
    }
  }, [
    files,
    expanded,
    virtualizer,
    loading,
    pageLoading,
    card,
    nextOffset,
    pageError,
    loadMore,
    active,
  ]);
  const allCollapsed = !files.some((file) => expanded.has(file.path));
  return (
    <section
      className="file-change-details"
      aria-label={t('chat.fileChanges.title')}
      ref={container}
    >
      <div
        className="file-change-toolbar"
        role="toolbar"
        aria-label={t('chat.fileChanges.viewOptions')}
      >
        {card && (
          <div className="file-change-details-status file-change-toolbar-status">
            <span>{t('chat.fileChanges.changed', { count: card.total })}</span>
            <FileChangeCounts added={card.netAdded} deleted={card.netDeleted} />
            <FileChangeState status={card.status} />
          </div>
        )}
        <Popover>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              title={t('chat.fileChanges.viewOptions')}
              aria-label={t('chat.fileChanges.viewOptions')}
            >
              <SlidersHorizontal aria-hidden="true" />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            className="file-change-settings"
            align="end"
            aria-label={t('chat.fileChanges.viewOptions')}
          >
            <RadioGroupPrimitive.Root
              value={layout}
              onValueChange={(value) => setLayoutPreference(value as 'split' | 'unified')}
              aria-label={t('chat.fileChanges.layout')}
            >
              {(['split', 'unified'] as const).map((value) => {
                const Icon = value === 'split' ? Columns2 : Rows2;
                return (
                  <RadioGroupPrimitive.Item
                    value={value}
                    key={value}
                    className="file-change-settings-option"
                  >
                    <Icon size={15} aria-hidden="true" />
                    <span>{t(`chat.fileChanges.${value}`)}</span>
                    {layout === value && <Check size={14} aria-hidden="true" />}
                  </RadioGroupPrimitive.Item>
                );
              })}
            </RadioGroupPrimitive.Root>
            <div className="file-change-settings-divider" />
            <label className="file-change-settings-option" htmlFor={ignoreId}>
              <span>{t('chat.fileChanges.ignoreWhitespace')}</span>
              <Switch
                id={ignoreId}
                size="sm"
                checked={ignoreWhitespace}
                onCheckedChange={setIgnoreWhitespace}
              />
            </label>
            <label className="file-change-settings-option" htmlFor={wrapId}>
              <span>{t('chat.fileChanges.wrapLines')}</span>
              <Switch id={wrapId} size="sm" checked={wrap} onCheckedChange={setWrap} />
            </label>
            <p className="file-change-settings-note">
              {t('chat.fileChanges.ignoreWhitespaceHint')}
            </p>
          </PopoverContent>
        </Popover>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={!files.length}
          title={t(allCollapsed ? 'chat.fileChanges.expandAll' : 'chat.fileChanges.collapseAll')}
          aria-label={t(
            allCollapsed ? 'chat.fileChanges.expandAll' : 'chat.fileChanges.collapseAll',
          )}
          onClick={() =>
            setExpanded(allCollapsed ? new Set(files.map((file) => file.path)) : new Set())
          }
        >
          {allCollapsed ? (
            <ChevronsUpDown aria-hidden="true" />
          ) : (
            <ChevronsDownUp aria-hidden="true" />
          )}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={loading}
          title={t('chat.fileChanges.refresh')}
          aria-label={t('chat.fileChanges.refresh')}
          onClick={() => setRevision((value) => value + 1)}
        >
          <RefreshCw aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-pressed={treeVisible}
          aria-controls={treeId}
          title={t('chat.fileChanges.toggleTree')}
          aria-label={t('chat.fileChanges.toggleTree')}
          onClick={() => setTreePreference(!treeVisible)}
        >
          <ListTree aria-hidden="true" />
        </Button>
      </div>
      {!!card?.diffMissing && (
        <div className="file-change-overview">
          <p>{t('chat.fileChanges.partialCounts', { count: card.diffMissing })}</p>
        </div>
      )}
      {error && (
        <div className="file-change-error" role="status">
          <span>{t('chat.fileChanges.loadFailed')}</span>
          <Button variant="ghost" size="sm" onClick={() => setRevision((value) => value + 1)}>
            {t('chat.fileChanges.retry')}
          </Button>
        </div>
      )}
      <div className="file-change-review-body" data-tree-visible={treeVisible}>
        <div
          className="file-change-review-scroll"
          ref={scroller}
          aria-label={t('chat.fileChanges.files')}
          aria-busy={loading}
          tabIndex={0}
        >
          {loading && !card && (
            <p className="file-change-empty" role="status">
              {t('chat.fileChanges.loading')}
            </p>
          )}
          {card && !card.total && (
            <p className="file-change-empty">{t('chat.fileChanges.noFiles')}</p>
          )}
          <FileChangeDiffProvider>
            <div className="file-change-review-list" style={{ height: virtualizer.getTotalSize() }}>
              {virtualizer.getVirtualItems().map((row) => {
                const file = files[row.index]!,
                  isExpanded = expanded.has(file.path);
                const name = file.path.split(/[\\/]/).at(-1) || file.path;
                const folder = file.path.slice(0, -name.length).replace(/[\\/]$/, '');
                return (
                  <article
                    key={row.key}
                    data-index={row.index}
                    ref={virtualizer.measureElement}
                    className="file-change-review-file"
                    data-selected={file.path === selectedPath}
                    style={{ top: row.start }}
                  >
                    <button
                      type="button"
                      className="file-change-review-file-heading"
                      title={file.path}
                      aria-expanded={isExpanded}
                      onClick={() => {
                        setSelectedPath(file.path);
                        setExpanded((previous) => {
                          const next = new Set(previous);
                          if (next.has(file.path)) next.delete(file.path);
                          else next.add(file.path);
                          return next;
                        });
                      }}
                    >
                      {isExpanded ? (
                        <ChevronsDownUp className="file-change-chevron" aria-hidden="true" />
                      ) : (
                        <ChevronsUpDown className="file-change-chevron" aria-hidden="true" />
                      )}
                      <FileIcon path={file.path} size="var(--ui-icon-sm)" />
                      <span className="file-change-path file-change-file-label">
                        <span className="file-change-name">{name}</span>
                        {folder && <span className="file-change-location">{folder}</span>}
                        {file.sourceTasks?.length ? (
                          <span className="file-change-location">
                            {t('subagents.title')} · {file.sourceTasks.join('、')}
                          </span>
                        ) : null}
                      </span>
                      <FileChangeCounts added={file.netAdded} deleted={file.netDeleted} />
                    </button>
                    {isExpanded && (
                      <div className="file-change-review-file-content">
                        <FileChangeFileState file={file} />
                        <FileDiffBody
                          file={file}
                          loader={loader}
                          layout={layout}
                          wrap={wrap}
                          active={active}
                        />
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </FileChangeDiffProvider>
          {card && nextOffset < card.total && (
            <div className="file-change-pagination">
              <p>{t('chat.fileChanges.loadedFiles', { count: files.length, total: card.total })}</p>
              {pageError && <p role="status">{t('chat.fileChanges.loadFailed')}</p>}
              <Button
                variant="ghost"
                size="sm"
                disabled={pageLoading || loading}
                onClick={loadMore}
              >
                {t(
                  pageLoading
                    ? 'chat.fileChanges.loading'
                    : pageError
                      ? 'chat.fileChanges.retry'
                      : 'chat.fileChanges.loadMore',
                )}
              </Button>
            </div>
          )}
        </div>
        {treeVisible && (
          <aside className="file-change-review-tree" id={treeId}>
            <FileChangeTree files={treeFiles} current={selectedPath} onOpen={reveal} />
            {card && nextOffset < card.total && (
              <p className="file-change-tree-scope">
                {t('chat.fileChanges.loadedFiles', { count: files.length, total: card.total })}
              </p>
            )}
          </aside>
        )}
      </div>
    </section>
  );
}

export function FileChangeDetails(props: {
  services: DesktopApi;
  identity: FileChangeDetailsIdentity;
  refreshToken?: FileChangeCard | null;
  active?: boolean;
}) {
  return (
    <FileChangeDetailsContent
      key={JSON.stringify([props.identity.sessionId, props.identity.runId])}
      {...props}
    />
  );
}

/** 入口始终只读当前会话最新一轮，消息卡片仍可明确打开历史轮次。 */
export function LatestFileChangeDetails({
  services,
  sessionId,
  messages,
  active = true,
}: {
  services: DesktopApi;
  sessionId: string | null;
  messages: ChatMessage[];
  active?: boolean;
}) {
  const { t } = useTranslation('shell');
  const revision = fileChangeMutationRevision(messages);
  const request = useRef(0);
  const [entry, setEntry] = useState<{
    sessionId: string;
    card: FileChangeCard | null;
    loading: boolean;
    error: boolean;
  } | null>(null);
  const refresh = useCallback(async () => {
    const id = ++request.current;
    if (!sessionId) return;
    setEntry((previous) => ({
      sessionId,
      card: previous?.sessionId === sessionId ? previous.card : null,
      loading: true,
      error: false,
    }));
    try {
      const card = await services.getLatestFileChanges({ sessionId });
      if (id !== request.current) return;
      if (card && card.sessionId !== sessionId) throw new Error('file-change-identity-mismatch');
      setEntry((previous) => ({
        sessionId,
        card:
          previous && JSON.stringify(previous.card) === JSON.stringify(card) ? previous.card : card,
        loading: false,
        error: false,
      }));
    } catch {
      if (id !== request.current) return;
      setEntry({ sessionId, card: null, loading: false, error: true });
    }
  }, [services, sessionId]);
  useEffect(() => {
    if (!active) return;
    void refresh();
    return () => {
      request.current += 1;
    };
  }, [refresh, revision, active]);
  useEffect(
    () =>
      active
        ? services.onChatEvent((event) => {
            if (event.type === 'run-finished' && event.sessionId === sessionId) void refresh();
          })
        : undefined,
    [services, sessionId, refresh, active],
  );
  const current = entry?.sessionId === sessionId ? entry : null;
  const card = current?.card;
  const cardSessionId = card?.sessionId;
  const cardRunId = card?.runId;
  const identity = useMemo(
    () => (cardSessionId && cardRunId ? { sessionId: cardSessionId, runId: cardRunId } : null),
    [cardSessionId, cardRunId],
  );
  if (identity && card)
    return (
      <FileChangeDetails
        services={services}
        identity={identity}
        refreshToken={card}
        active={active}
      />
    );
  const loading = !!sessionId && (!current || current.loading);
  return (
    <section className="file-change-details" aria-label={t('chat.fileChanges.title')}>
      {current?.error ? (
        <div className="file-change-error" role="status">
          <span>{t('chat.fileChanges.loadFailed')}</span>
          <Button variant="ghost" size="sm" onClick={() => void refresh()}>
            {t('chat.fileChanges.retry')}
          </Button>
        </div>
      ) : (
        <p className="file-change-empty" role="status" aria-busy={loading}>
          {t(loading ? 'chat.fileChanges.loading' : 'chat.fileChanges.noSessionChanges')}
        </p>
      )}
    </section>
  );
}
