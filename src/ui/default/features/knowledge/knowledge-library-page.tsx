import type { KnowledgeChatRequest } from './knowledge-chat';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  BookOpenText,
  FilePlus2,
  FileText,
  FolderOpen,
  LibraryBig,
  ArrowLeft,
  ListTodo,
  MessageCircle,
  Plus,
  RefreshCw,
  Search,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  KnowledgeDeleteImpact,
  KnowledgeBase,
  KnowledgePage,
  KnowledgeSource,
  KnowledgeTask,
} from '../../../../shared/contracts/knowledge';
import type {
  KnowledgeApi,
  KnowledgeReply,
  KnowledgeRequest,
} from '../../../../shared/contracts/knowledge-api';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Switch } from '../../components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { KnowledgePreview } from './knowledge-preview';
import { KnowledgeBaseForm, type KnowledgeBaseDraft } from './knowledge-base-form';
import { KnowledgeLoading } from './knowledge-loading';

export type KnowledgeTab = 'sources' | 'pages' | 'tasks' | 'settings';
type Tab = KnowledgeTab;
const tabIcons = { sources: FileText, pages: BookOpenText, tasks: ListTodo };
export interface KnowledgeLibraryState {
  tab: KnowledgeTab;
  path: string;
  query: string;
  cursor: string | null;
  searchRequest: Extract<KnowledgeRequest, { action: 'search' }> | null;
  importOpen: boolean;
  scrollTop: number;
  draft?: KnowledgeBaseDraft | undefined;
}
export function emptyLibraryState(): KnowledgeLibraryState {
  return {
    tab: 'sources',
    path: '',
    query: '',
    cursor: null,
    searchRequest: null,
    importOpen: false,
    scrollTop: 0,
  };
}

export function KnowledgeLibraryPage({
  base,
  services,
  active,
  refreshRevision,
  refreshing,
  refreshFailed,
  onRefresh,
  ui,
  onUiChange,
  onBack,
  onChange,
  onDeleted,
  onChat,
}: {
  base: KnowledgeBase;
  services: KnowledgeApi;
  active: boolean;
  refreshRevision: number;
  refreshing: boolean;
  refreshFailed: boolean;
  onRefresh(): void;
  ui: KnowledgeLibraryState;
  onUiChange(patch: Partial<KnowledgeLibraryState>): void;
  onBack(scrollTop: number): void;
  onChange(reply: KnowledgeReply): void;
  onDeleted(): void;
  onChat(request: KnowledgeChatRequest): void;
}) {
  const { t } = useTranslation('shell');
  const baseId = base.baseId;
  const { tab, path, query, cursor, searchRequest, importOpen } = ui;
  const setCursor = (cursor: string | null) => onUiChange({ cursor });
  const setSearchRequest = (searchRequest: KnowledgeLibraryState['searchRequest']) =>
    onUiChange({ searchRequest });
  const setQuery = (query: string) => onUiChange({ query });
  const setPath = (path: string) => onUiChange({ path });
  const page = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const pathInput = useRef<HTMLInputElement>(null);
  const focusImport = useRef(false);
  const initialScroll = useRef<number | null>(ui.scrollTop);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    if (importOpen && focusImport.current) {
      pathInput.current?.focus();
      focusImport.current = false;
    }
  }, [importOpen]);
  function showImport() {
    if (importOpen) pathInput.current?.focus();
    else {
      focusImport.current = true;
      onUiChange({ importOpen: true });
    }
  }
  const [snapshot, setSnapshot] = useState<KnowledgeReply | null>(null);
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<KnowledgeRequest | null>(null);
  useLayoutEffect(() => {
    if (initialScroll.current === null || loading || (tab !== 'settings' && !snapshot)) return;
    if (page.current) page.current.scrollTop = initialScroll.current;
    initialScroll.current = null;
  }, [loading, snapshot, tab]);
  const [deleting, setDeleting] = useState(false);
  const [impact, setImpact] = useState<KnowledgeDeleteImpact | null>(null);
  const [keepHumanPages, setKeepHumanPages] = useState(true);
  const [confirmName, setConfirmName] = useState('');
  const [versionsRequest, setVersionsRequest] = useState<Extract<
    KnowledgeRequest,
    { action: 'listSourceVersions' | 'listPageVersions' }
  > | null>(null);
  const [versions, setVersions] = useState<KnowledgeReply | null>(null);
  const [versionsFailed, setVersionsFailed] = useState(false);
  const [taskRequest, setTaskRequest] = useState<Extract<
    KnowledgeRequest,
    { action: 'readTask' }
  > | null>(null);
  const [taskDetails, setTaskDetails] = useState<KnowledgeReply | null>(null);
  const [taskDetailsFailed, setTaskDetailsFailed] = useState(false);
  useEffect(() => {
    if (!taskRequest) return;
    let current = true;
    setTaskDetails(null);
    setTaskDetailsFailed(false);
    void services
      .knowledgeRequest(taskRequest)
      .then((reply) => {
        if (current) setTaskDetails(reply);
      })
      .catch(() => {
        if (current) setTaskDetailsFailed(true);
      });
    return () => {
      current = false;
    };
  }, [services, taskRequest]);
  useEffect(() => {
    if (!versionsRequest) return;
    let current = true;
    setVersions(null);
    setVersionsFailed(false);
    void services
      .knowledgeRequest(versionsRequest)
      .then((reply) => {
        if (current) setVersions(reply);
      })
      .catch(() => {
        if (current) setVersionsFailed(true);
      });
    return () => {
      current = false;
    };
  }, [services, versionsRequest]);
  useEffect(() => {
    if (!deleting || !baseId) return;
    let current = true;
    setImpact(null);
    void services
      .knowledgeRequest({ action: 'getDeleteImpact', baseId })
      .then((reply) => {
        if (current) setImpact(reply.impact ?? null);
      })
      .catch(() => {
        if (current) setError(t('knowledge.failed'));
      });
    return () => {
      current = false;
    };
  }, [services, deleting, baseId, t]);

  useEffect(() => {
    if (!active || tab === 'settings') {
      setSnapshot(null);
      setLoading(false);
      return;
    }
    let current = true;
    setLoading(true);
    setError('');
    setSnapshot(null);
    const request: KnowledgeRequest = searchRequest ?? {
      action: tab === 'sources' ? 'listSources' : tab === 'pages' ? 'listPages' : 'listTasks',
      baseId,
      limit: 20,
      ...(cursor ? { cursor } : {}),
    };
    void services
      .knowledgeRequest(request)
      .then((reply) => {
        if (current) setSnapshot(reply);
      })
      .catch(() => {
        if (current) setError(t('knowledge.failed'));
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [services, active, baseId, tab, cursor, revision, refreshRevision, searchRequest, t]);

  async function mutate(request: KnowledgeRequest, after?: (reply: KnowledgeReply) => void) {
    setPending(true);
    setError('');
    try {
      const reply = await services.knowledgeRequest(request);
      if (request.action === 'updateBase') onChange(reply);
      after?.(reply);
      setRevision((value) => value + 1);
    } catch {
      setError(t('knowledge.failed'));
    } finally {
      setPending(false);
    }
  }
  function changeTab(value: Tab) {
    if (pending) return;
    onUiChange({ tab: value, cursor: null, searchRequest: null, query: '' });
  }
  function importInChat() {
    if (!base || !path.trim()) return;
    onChat({
      context: {
        type: 'knowledge',
        version: 1,
        action: 'import',
        baseId,
        baseName: base.name,
        path: path.trim(),
      },
      content: t('knowledge.taskContext.prompt.import'),
    });
  }
  function openSource(source: KnowledgeSource) {
    if (source.currentVersionId)
      setPreview({ action: 'readSource', baseId, sourceVersionId: source.currentVersionId });
  }
  function renderSource(source: KnowledgeSource) {
    return (
      <div className="knowledge-row" key={source.sourceId}>
        <FileText aria-hidden="true" className="size-icon-sm" />
        <div className="knowledge-row-copy">
          <strong>{source.name}</strong>
          <p>
            {t(`knowledge.sourceStatus.${source.status}`)}
            {!source.currentVersionId ? ` · ${t('knowledge.sourcePending')}` : ''}
          </p>
        </div>
        <Button
          variant="outline"
          disabled={!source.currentVersionId}
          onClick={() => openSource(source)}
        >
          {t('knowledge.original')}
        </Button>
        <Button
          variant="ghost"
          onClick={() =>
            setVersionsRequest({
              action: 'listSourceVersions',
              baseId,
              sourceId: source.sourceId,
              limit: 20,
            })
          }
        >
          {t('knowledge.versions')}
        </Button>
        <Button
          variant="ghost"
          disabled={pending}
          onClick={() =>
            void mutate({
              action: 'updateSource',
              baseId,
              sourceId: source.sourceId,
              enabled: source.status !== 'active',
            })
          }
        >
          {t(source.status === 'active' ? 'knowledge.disable' : 'knowledge.enable')}
        </Button>
      </div>
    );
  }
  function renderPage(page: KnowledgePage) {
    return (
      <div className="knowledge-row" key={page.pageId}>
        <BookOpenText aria-hidden="true" className="size-icon-sm" />
        <div className="knowledge-row-copy">
          <strong>{page.title}</strong>
          <p>
            {t(page.maintenance === 'human' ? 'knowledge.human' : 'knowledge.model')}
            {page.stale ? ` · ${t('knowledge.stale')}` : ''}
          </p>
        </div>
        <Button
          variant="outline"
          onClick={() =>
            setPreview({
              action: 'readPage',
              baseId,
              pageId: page.pageId,
              revisionId: page.revisionId,
            })
          }
        >
          {t('knowledge.view')}
        </Button>
        <Button
          variant="ghost"
          onClick={() =>
            setVersionsRequest({
              action: 'listPageVersions',
              baseId,
              pageId: page.pageId,
              limit: 20,
            })
          }
        >
          {t('knowledge.versions')}
        </Button>
      </div>
    );
  }
  function renderTask(task: KnowledgeTask) {
    return (
      <div className="knowledge-row knowledge-task-row" key={task.taskId}>
        <ListTodo aria-hidden="true" className="size-icon-sm" />
        <div className="knowledge-row-copy">
          <strong>{task.goal}</strong>
          <p>
            {t(`knowledge.taskStatus.${task.status}`)} ·{' '}
            {t('knowledge.taskFacts', {
              sources: task.versionIds.length,
              ranges: task.ranges.length,
              runs: task.runIds.length,
            })}
          </p>
          {task.issues.length > 0 && (
            <ul>
              {task.issues.map((issue, index) => (
                <li key={index}>{issue}</li>
              ))}
            </ul>
          )}
        </div>
        <Button
          variant="ghost"
          onClick={() =>
            setTaskRequest({ action: 'readTask', baseId, taskId: task.taskId, limit: 10 })
          }
        >
          {t('knowledge.details')}
        </Button>
        {['pending', 'active'].includes(task.status) && (
          <Button
            variant="outline"
            disabled={pending}
            onClick={() => void mutate({ action: 'pauseTask', baseId, taskId: task.taskId })}
          >
            {t('knowledge.pause')}
          </Button>
        )}
        {!['completed', 'partial', 'cancelled'].includes(task.status) && (
          <Button variant="outline" disabled={pending} onClick={() => void continueTask(task)}>
            {t('knowledge.continue')}
          </Button>
        )}
      </div>
    );
  }
  async function continueTask(task: KnowledgeTask) {
    setPending(true);
    setError('');
    try {
      const reply = await services.knowledgeRequest({
        action: 'readTask',
        baseId: task.baseId,
        taskId: task.taskId,
        limit: 1,
      });
      if (!reply.taskSession) {
        setError(t('knowledge.sessionMissing'));
        return;
      }
      onChat({
        context: {
          type: 'knowledge',
          version: 1,
          action: 'continue',
          baseId: task.baseId,
          baseName: base.name,
          taskId: task.taskId,
          goal: task.goal,
        },
        content: t('knowledge.taskContext.prompt.continue'),
        sessionId: reply.taskSession.sessionId,
        mode: reply.taskSession.conversationMode,
      });
    } catch {
      setError(t('knowledge.failed'));
    } finally {
      setPending(false);
    }
  }
  const list =
    tab === 'sources' ? snapshot?.sources : tab === 'pages' ? snapshot?.pages : snapshot?.tasks;
  const EmptyIcon = tabIcons[tab === 'settings' ? 'sources' : tab];

  return (
    <section ref={page} className="settings-page knowledge-settings-page knowledge-library-page">
      <div className="settings-page-content">
        <Button
          className="knowledge-config-back"
          variant="ghost"
          size="sm"
          disabled={pending}
          onClick={() => onBack(initialScroll.current ?? page.current?.scrollTop ?? 0)}
        >
          <ArrowLeft aria-hidden="true" className="size-icon-sm" />
          {t('knowledge.backToLibrary')}
        </Button>
        <header className="settings-page-header knowledge-page-header knowledge-library-heading">
          <div>
            <h1 ref={heading} tabIndex={-1}>
              <LibraryBig aria-hidden="true" />
              {base.name}
            </h1>
            <p>{base.purpose || t('knowledge.noPurpose')}</p>
            {base.status !== 'active' && (
              <span className="knowledge-base-status">
                {t(base.status === 'disabled' ? 'knowledge.disabled' : 'knowledge.deleting')}
              </span>
            )}
          </div>
          <div className="knowledge-actions">
            <Button
              variant="ghost"
              size="icon"
              aria-label={t('knowledge.refresh')}
              title={t('knowledge.refresh')}
              disabled={pending || loading || refreshing}
              onClick={onRefresh}
            >
              <RefreshCw aria-hidden="true" className="size-icon-sm" />
            </Button>
            <Button
              variant="outline"
              disabled={pending || base.status !== 'active'}
              onClick={() =>
                onChat({
                  context: {
                    type: 'knowledge',
                    version: 1,
                    action: 'ask',
                    baseId,
                    baseName: base.name,
                  },
                  content: t('knowledge.taskContext.prompt.ask'),
                })
              }
            >
              <MessageCircle aria-hidden="true" className="size-icon-sm" />
              {t('knowledge.ask')}
            </Button>
            <Button disabled={pending || base.status !== 'active'} onClick={showImport}>
              <Plus aria-hidden="true" className="size-icon-sm" />
              {t('knowledge.addSources')}
            </Button>
          </div>
        </header>
        {(error || refreshFailed) && (
          <p role="alert" className="knowledge-error">
            {error || t('knowledge.failed')}
          </p>
        )}
        <div className="knowledge-workspace">
          {importOpen && (
            <form
              className="knowledge-import"
              onSubmit={(event) => {
                event.preventDefault();
                importInChat();
              }}
            >
              <label className="knowledge-import-label" htmlFor="knowledge-source-path">
                <FilePlus2 aria-hidden="true" className="size-icon-md" />
                {t('knowledge.addSources')}
              </label>
              <div className="knowledge-import-controls">
                <div className="knowledge-path-field">
                  <FolderOpen aria-hidden="true" className="size-icon-sm" />
                  <Input
                    id="knowledge-source-path"
                    ref={pathInput}
                    aria-label={t('knowledge.path')}
                    aria-describedby="knowledge-import-hint"
                    placeholder={t('knowledge.pathPlaceholder')}
                    value={path}
                    onChange={(event) => setPath(event.target.value)}
                  />
                </div>
                <Button type="submit" disabled={!path.trim() || base.status !== 'active'}>
                  {t('knowledge.import')}
                  <ArrowRight aria-hidden="true" className="size-icon-sm" />
                </Button>
              </div>
              <p id="knowledge-import-hint">{t('knowledge.importHint')}</p>
            </form>
          )}
          <Tabs
            value={tab}
            onValueChange={(value) => changeTab(value as Tab)}
            className="knowledge-browser"
          >
            <div className="knowledge-browser-toolbar">
              <TabsList
                className="knowledge-tabs"
                variant="line"
                aria-label={t('settings.knowledgeBase')}
              >
                {(['sources', 'pages', 'tasks', 'settings'] as const).map((value) => (
                  <TabsTrigger key={value} value={value} disabled={pending}>
                    {t(`knowledge.${value}`)}
                  </TabsTrigger>
                ))}
              </TabsList>
              {tab !== 'settings' && (
                <form
                  className="knowledge-search"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (query.trim())
                      setSearchRequest({ action: 'search', baseId, query: query.trim(), limit: 8 });
                  }}
                >
                  <Search aria-hidden="true" className="size-icon-sm" />
                  <Input
                    aria-label={t('knowledge.search')}
                    placeholder={t('knowledge.search')}
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                  <Button
                    type="submit"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t('knowledge.search')}
                    disabled={!query.trim()}
                  >
                    <ArrowRight aria-hidden="true" className="size-icon-sm" />
                  </Button>
                </form>
              )}
            </div>
            {searchRequest && (
              <div className="knowledge-search-summary">
                <span>{t('knowledge.searchResults', { query: searchRequest.query })}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setSearchRequest(null);
                    setQuery('');
                  }}
                >
                  {t('knowledge.clearSearch')}
                </Button>
              </div>
            )}
            <TabsContent value={tab} className="knowledge-list" aria-busy={loading}>
              {tab === 'settings' ? (
                <div className="knowledge-library-settings">
                  <KnowledgeBaseForm
                    base={base}
                    services={services}
                    draft={ui.draft ?? { name: base.name, purpose: base.purpose }}
                    onDraftChange={(draft) => onUiChange({ draft })}
                    onCancel={() => onUiChange({ draft: undefined })}
                    onSavingChange={setPending}
                    disabled={pending}
                    onSaved={(reply) => {
                      onUiChange({ draft: undefined });
                      onChange(reply);
                    }}
                  />
                  <div className="knowledge-management-row">
                    <div>
                      <h3>{t('knowledge.availability')}</h3>
                      <p>{t('knowledge.availabilityHint')}</p>
                    </div>
                    <Button
                      variant="outline"
                      disabled={pending || base.status === 'deleting'}
                      onClick={() =>
                        void mutate({
                          action: 'updateBase',
                          baseId,
                          enabled: base.status !== 'active',
                        })
                      }
                    >
                      {t(base.status === 'active' ? 'knowledge.disable' : 'knowledge.enable')}
                    </Button>
                  </div>
                  <div className="knowledge-management-row">
                    <div>
                      <h3>{t('knowledge.delete')}</h3>
                      <p>{t('knowledge.deleteSettingsHint')}</p>
                    </div>
                    <Button
                      variant="ghost"
                      className="knowledge-delete"
                      disabled={pending}
                      onClick={() => {
                        setConfirmName('');
                        setKeepHumanPages(true);
                        setDeleting(true);
                      }}
                    >
                      {t('knowledge.delete')}
                    </Button>
                  </div>
                </div>
              ) : loading ? (
                <KnowledgeLoading />
              ) : searchRequest ? (
                <>
                  {snapshot?.search?.items.map((hit) => (
                    <div className="knowledge-row" key={`${hit.kind}:${hit.id}`}>
                      <div className="knowledge-row-copy">
                        <strong>{hit.title}</strong>
                        <p>{hit.excerpt}</p>
                        <span>
                          {t(
                            hit.kind === 'checkpoint'
                              ? 'knowledge.note'
                              : hit.kind === 'page'
                                ? 'knowledge.pages'
                                : 'knowledge.sources',
                          )}
                        </span>
                      </div>
                      {hit.versionId ? (
                        <Button
                          variant="outline"
                          onClick={() =>
                            setPreview({
                              action: 'readSource',
                              baseId,
                              sourceVersionId: hit.versionId!,
                            })
                          }
                        >
                          {t('knowledge.original')}
                        </Button>
                      ) : (
                        hit.pageId && (
                          <Button
                            variant="outline"
                            onClick={() =>
                              setPreview({
                                action: 'readPage',
                                baseId,
                                pageId: hit.pageId!,
                                ...(hit.revisionId ? { revisionId: hit.revisionId } : {}),
                              })
                            }
                          >
                            {t('knowledge.view')}
                          </Button>
                        )
                      )}
                    </div>
                  ))}
                  {snapshot?.search?.items.length === 0 && (
                    <div className="knowledge-empty">
                      <Search aria-hidden="true" />
                      <h3>{t('knowledge.noResults')}</h3>
                      <p>
                        {t(
                          snapshot?.search?.complete
                            ? 'knowledge.searchHint'
                            : 'knowledge.searchIncomplete',
                        )}
                      </p>
                    </div>
                  )}
                  {snapshot?.search?.nextCursor && (
                    <Button
                      variant="outline"
                      onClick={() =>
                        setSearchRequest({
                          ...searchRequest,
                          cursor: snapshot.search!.nextCursor!,
                        })
                      }
                    >
                      {t('knowledge.next')}
                    </Button>
                  )}
                </>
              ) : (
                <>
                  {snapshot?.sources?.items.map(renderSource)}
                  {snapshot?.pages?.items.map(renderPage)}
                  {snapshot?.tasks?.items.map(renderTask)}
                  {list?.items.length === 0 && (
                    <div className="knowledge-empty">
                      <EmptyIcon aria-hidden="true" strokeWidth={1.5} />
                      <h3>{t(`knowledge.emptyTitle.${tab}`)}</h3>
                      <p>{t(`knowledge.empty.${tab}`)}</p>
                      {tab === 'sources' && (
                        <Button
                          variant="outline"
                          disabled={pending || base.status !== 'active'}
                          onClick={showImport}
                        >
                          <Plus aria-hidden="true" className="size-icon-sm" />
                          {t('knowledge.addSources')}
                        </Button>
                      )}
                    </div>
                  )}
                  <div className="knowledge-actions knowledge-pagination">
                    {cursor && (
                      <Button variant="outline" onClick={() => setCursor(null)}>
                        {t('knowledge.first')}
                      </Button>
                    )}
                    {list?.nextCursor && (
                      <Button variant="outline" onClick={() => setCursor(list.nextCursor)}>
                        {t('knowledge.next')}
                      </Button>
                    )}
                  </div>
                </>
              )}
            </TabsContent>
          </Tabs>
          {tab === 'tasks' && (
            <p className="knowledge-notice knowledge-task-notice">{t('knowledge.pauseHint')}</p>
          )}
        </div>
        <KnowledgePreview api={services} request={preview} onClose={() => setPreview(null)} />
        <Dialog
          open={Boolean(taskRequest)}
          onOpenChange={(open) => {
            if (!open) setTaskRequest(null);
          }}
        >
          <DialogContent className="knowledge-preview-dialog">
            <DialogHeader>
              <DialogTitle>{taskDetails?.task?.goal ?? t('knowledge.tasks')}</DialogTitle>
              <DialogDescription>{t('knowledge.taskDetailsHint')}</DialogDescription>
            </DialogHeader>
            {!taskDetails && !taskDetailsFailed && <p role="status">{t('knowledge.loading')}</p>}
            {taskDetailsFailed && <p role="alert">{t('knowledge.failed')}</p>}
            {taskDetails?.task && <p>{t(`knowledge.taskStatus.${taskDetails.task.status}`)}</p>}
            {taskDetails?.checkpoints?.items.map((checkpoint) => (
              <section key={checkpoint.checkpointId}>
                <h3>{new Date(checkpoint.createdAt).toLocaleString()}</h3>
                <pre className="knowledge-source-text">{checkpoint.note}</pre>
                <p className="knowledge-notice">
                  {t('knowledge.checkpointFacts', {
                    ranges: checkpoint.ranges.length,
                    pages: checkpoint.pageIds.length,
                  })}
                </p>
              </section>
            ))}
            {taskDetails?.checkpoints?.nextCursor && taskRequest && (
              <Button
                variant="outline"
                onClick={() =>
                  setTaskRequest({ ...taskRequest, cursor: taskDetails.checkpoints!.nextCursor! })
                }
              >
                {t('knowledge.next')}
              </Button>
            )}
          </DialogContent>
        </Dialog>
        <Dialog
          open={Boolean(versionsRequest)}
          onOpenChange={(open) => {
            if (!open) setVersionsRequest(null);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('knowledge.versions')}</DialogTitle>
              <DialogDescription>{t('knowledge.versionsHint')}</DialogDescription>
            </DialogHeader>
            {!versions && !versionsFailed && <p role="status">{t('knowledge.loading')}</p>}
            {versionsFailed && <p role="alert">{t('knowledge.failed')}</p>}
            <div className="knowledge-version-list">
              {versions?.versions?.items.map((version) => (
                <div className="knowledge-row" key={version.versionId}>
                  <div className="knowledge-row-copy">
                    <strong>{new Date(version.createdAt).toLocaleString()}</strong>
                    <p>
                      {version.format.toUpperCase()} · {version.byteLength.toLocaleString()} B ·{' '}
                      {version.status}
                    </p>
                  </div>
                  <Button
                    disabled={version.status !== 'sealed'}
                    variant="outline"
                    onClick={() => {
                      setVersionsRequest(null);
                      setPreview({
                        action: 'readSource',
                        baseId,
                        sourceVersionId: version.versionId,
                      });
                    }}
                  >
                    {t('knowledge.original')}
                  </Button>
                </div>
              ))}
              {versions?.pageVersions?.items.map((version) => (
                <div className="knowledge-row" key={version.revisionId}>
                  <div className="knowledge-row-copy">
                    <strong>{version.title}</strong>
                    <p>{new Date(version.createdAt).toLocaleString()}</p>
                  </div>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setVersionsRequest(null);
                      setPreview({
                        action: 'readPage',
                        baseId,
                        pageId: version.pageId,
                        revisionId: version.revisionId,
                      });
                    }}
                  >
                    {t('knowledge.view')}
                  </Button>
                </div>
              ))}
            </div>
            {(versions?.versions?.nextCursor || versions?.pageVersions?.nextCursor) &&
              versionsRequest && (
                <Button
                  variant="outline"
                  onClick={() =>
                    setVersionsRequest({
                      ...versionsRequest,
                      cursor: versions.versions?.nextCursor ?? versions.pageVersions!.nextCursor!,
                    })
                  }
                >
                  {t('knowledge.next')}
                </Button>
              )}
          </DialogContent>
        </Dialog>
        <Dialog
          open={deleting}
          onOpenChange={(open) => {
            if (!pending) setDeleting(open);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('knowledge.delete')}</DialogTitle>
              <DialogDescription>
                {t('knowledge.deleteHint', { name: base?.name ?? '' })}
              </DialogDescription>
            </DialogHeader>
            {impact ? (
              <p>
                {t('knowledge.deleteImpact', {
                  sources: impact.sources,
                  pages: impact.pages,
                  tasks: impact.tasks,
                  bytes: impact.byteLength.toLocaleString(),
                })}
              </p>
            ) : (
              <p role="status">{t('knowledge.loading')}</p>
            )}
            {Boolean(impact?.humanPages) && (
              <label className="knowledge-actions">
                <Switch checked={keepHumanPages} onCheckedChange={setKeepHumanPages} />
                {t('knowledge.keepHuman', { count: impact!.humanPages })}
              </label>
            )}
            <Input
              aria-label={t('knowledge.confirmName')}
              value={confirmName}
              onChange={(event) => setConfirmName(event.target.value)}
            />
            <DialogFooter>
              <Button
                variant="destructive"
                disabled={pending || !impact || confirmName !== base?.name}
                onClick={() =>
                  void mutate({ action: 'deleteBase', baseId, confirmName, keepHumanPages }, () => {
                    setDeleting(false);
                    onDeleted();
                  })
                }
              >
                {t('knowledge.delete')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </section>
  );
}
