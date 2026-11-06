import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  BookOpenText,
  FilePlus2,
  FileText,
  FolderOpen,
  LibraryBig,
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
import { Select } from '../../components/ui/select';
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
import { KnowledgePreview } from '../knowledge/knowledge-preview';
import { KnowledgeBaseConfiguration } from '../knowledge/knowledge-base-configuration';
import '../knowledge/knowledge.css';

type Tab = 'sources' | 'pages' | 'tasks';
const tabIcons = { sources: FileText, pages: BookOpenText, tasks: ListTodo };

function KnowledgeLoading() {
  const { t } = useTranslation('shell');
  return (
    <div className="knowledge-loading" role="status" aria-label={t('knowledge.loading')}>
      {[0, 1, 2].map((row) => (
        <div className="knowledge-loading-row" key={row} aria-hidden="true">
          <span />
          <div>
            <span />
            <span />
          </div>
        </div>
      ))}
    </div>
  );
}

export function KnowledgeSettingsPage({
  services,
  active,
  onChat,
}: {
  services: KnowledgeApi & Pick<import('../../../../shared/contracts/chat').ChatApi, 'onChatEvent'>;
  active: boolean;
  onChat(
    content: string,
    sessionId?: string,
    mode?: import('../../../../shared/conversation-modes').ActiveConversationMode,
  ): void;
}) {
  const { t } = useTranslation('shell');
  const [bases, setBases] = useState<KnowledgeBase[]>([]);
  const [basesLoading, setBasesLoading] = useState(true);
  const [baseCursor, setBaseCursor] = useState<string | null>(null);
  const [baseId, setBaseId] = useState('');
  const selectedBaseId = useRef(baseId);
  selectedBaseId.current = baseId;
  const [tab, setTab] = useState<Tab>('sources');
  const [snapshot, setSnapshot] = useState<KnowledgeReply | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [path, setPath] = useState('');
  const pathInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [searchRequest, setSearchRequest] = useState<Extract<
    KnowledgeRequest,
    { action: 'search' }
  > | null>(null);
  const [preview, setPreview] = useState<KnowledgeRequest | null>(null);
  const [configuringBase, setConfiguringBase] = useState<KnowledgeBase | 'new' | null>(null);
  const libraryPage = useRef<HTMLElement>(null);
  const libraryScroll = useRef(0);
  const createTrigger = useRef<HTMLButtonElement>(null);
  const editTrigger = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<'create' | 'edit' | null>(null);
  useEffect(() => {
    if (configuringBase || !returnFocus.current) return;
    const target = returnFocus.current === 'create' ? createTrigger : editTrigger;
    target.current?.focus({ preventScroll: true });
    if (libraryPage.current) libraryPage.current.scrollTop = libraryScroll.current;
    returnFocus.current = null;
  }, [configuringBase]);
  const [deleting, setDeleting] = useState(false);
  const [impact, setImpact] = useState<KnowledgeDeleteImpact | null>(null);
  const [keepHumanPages, setKeepHumanPages] = useState(true);
  const [confirmName, setConfirmName] = useState('');
  const base = bases.find((item) => item.baseId === baseId);
  const seenKnowledgeEvents = useRef(new Set<string>());
  useEffect(() => {
    if (!active) return;
    return services.onChatEvent((event) => {
      if (event.type === 'run-finished') {
        setRevision((value) => value + 1);
        return;
      }
      if (event.type !== 'message-stream') return;
      let changed = false;
      for (const part of event.parts) {
        const result = part.tool?.result;
        if (
          part.tool?.status !== 'succeeded' ||
          result?.type !== 'knowledge' ||
          (result.baseId && result.baseId !== baseId)
        )
          continue;
        const key = `${part.tool.executionId}:${part.tool.finishedAt}`;
        if (seenKnowledgeEvents.current.has(key)) continue;
        seenKnowledgeEvents.current.add(key);
        changed = true;
      }
      while (seenKnowledgeEvents.current.size > 256)
        seenKnowledgeEvents.current.delete(seenKnowledgeEvents.current.values().next().value!);
      if (changed) setRevision((value) => value + 1);
    });
  }, [services, active, baseId]);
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
    if (!active) return;
    let current = true;
    setBasesLoading(true);
    setError('');
    void services
      .knowledgeRequest({ action: 'listBases', limit: 50 })
      .then(async (reply) => {
        if (!current) return;
        if (!reply.bases) throw new Error('knowledge-list-missing');
        const items = [...reply.bases.items];
        const selected = selectedBaseId.current;
        if (selected && !items.some((item) => item.baseId === selected)) {
          try {
            const existing = await services.knowledgeRequest({
              action: 'getBase',
              baseId: selected,
            });
            if (existing.base) items.push(existing.base);
          } catch {
            /* 已删除的库在下一快照中失去选中状态。 */
          }
        }
        if (!current) return;
        setBases(items);
        setBaseCursor(reply.bases.nextCursor);
        setBaseId((previous) =>
          items.some((item) => item.baseId === previous) ? previous : (items[0]?.baseId ?? ''),
        );
      })
      .catch(() => {
        if (current) setError(t('knowledge.failed'));
      })
      .finally(() => {
        if (current) setBasesLoading(false);
      });
    return () => {
      current = false;
    };
  }, [services, active, revision, t]);

  useEffect(() => {
    if (!active || !baseId) {
      setSnapshot(null);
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
  }, [services, active, baseId, tab, cursor, revision, searchRequest, t]);

  async function mutate(request: KnowledgeRequest, after?: (reply: KnowledgeReply) => void) {
    setPending(true);
    setError('');
    try {
      const reply = await services.knowledgeRequest(request);
      after?.(reply);
      setRevision((value) => value + 1);
    } catch {
      setError(t('knowledge.failed'));
    } finally {
      setPending(false);
    }
  }
  function changeBase(value: string) {
    setBaseId(value);
    setCursor(null);
    setSearchRequest(null);
    setQuery('');
    setPath('');
  }
  function changeTab(value: Tab) {
    setTab(value);
    setCursor(null);
    setSearchRequest(null);
    setQuery('');
  }
  function importInChat() {
    if (!base || !path.trim()) return;
    onChat(t('knowledge.importPrompt', { path: path.trim(), name: base.name, baseId }));
  }
  async function loadMoreBases() {
    if (!baseCursor) return;
    setPending(true);
    try {
      const reply = await services.knowledgeRequest({
        action: 'listBases',
        cursor: baseCursor,
        limit: 50,
      });
      if (!reply.bases) throw new Error('knowledge-list-missing');
      setBases((previous) => [
        ...previous,
        ...reply.bases!.items.filter((item) => !previous.some((old) => old.baseId === item.baseId)),
      ]);
      setBaseCursor(reply.bases.nextCursor);
    } catch {
      setError(t('knowledge.failed'));
    } finally {
      setPending(false);
    }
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
      onChat(
        t('knowledge.continuePrompt', { taskId: task.taskId, goal: task.goal }),
        reply.taskSession.sessionId,
        reply.taskSession.conversationMode,
      );
    } catch {
      setError(t('knowledge.failed'));
    } finally {
      setPending(false);
    }
  }
  const list =
    tab === 'sources' ? snapshot?.sources : tab === 'pages' ? snapshot?.pages : snapshot?.tasks;
  const EmptyIcon = tabIcons[tab];
  function startCreating() {
    libraryScroll.current = libraryPage.current?.scrollTop ?? 0;
    returnFocus.current = 'create';
    setConfiguringBase('new');
  }
  if (configuringBase) {
    return (
      <KnowledgeBaseConfiguration
        base={configuringBase === 'new' ? null : configuringBase}
        services={services}
        onBack={() => setConfiguringBase(null)}
        onSaved={(reply) => {
          if (configuringBase === 'new' && reply.base) {
            const createdBase = reply.base;
            setBases((previous) => [...previous, createdBase]);
            changeBase(createdBase.baseId);
            changeTab('sources');
            libraryScroll.current = 0;
            returnFocus.current = 'edit';
          }
          setError('');
          setRevision((value) => value + 1);
          setConfiguringBase(null);
        }}
      />
    );
  }
  return (
    <section ref={libraryPage} className="settings-page knowledge-settings-page">
      <div className="settings-page-content">
        <header className="settings-page-header knowledge-page-header">
          <div>
            <h1>
              <LibraryBig aria-hidden="true" />
              {t('settings.knowledgeBase')}
            </h1>
            <p>{t('knowledge.description')}</p>
          </div>
          <div className="knowledge-actions">
            <Button
              variant="ghost"
              size="icon"
              title={t('knowledge.refresh')}
              aria-label={t('knowledge.refresh')}
              disabled={basesLoading || loading}
              onClick={() => setRevision((value) => value + 1)}
            >
              <RefreshCw aria-hidden="true" className="size-icon-sm" />
            </Button>
            {bases.length > 0 && (
              <Button ref={createTrigger} onClick={startCreating} disabled={pending}>
                <Plus aria-hidden="true" className="size-icon-sm" />
                {t('knowledge.create')}
              </Button>
            )}
          </div>
        </header>
        {error && (
          <p role="alert" className="knowledge-error">
            {error}
          </p>
        )}
        {bases.length === 0 && basesLoading && <KnowledgeLoading />}
        {bases.length === 0 && !basesLoading && !error && (
          <div className="knowledge-welcome">
            <div className="knowledge-welcome-main">
              <div className="knowledge-welcome-icon" aria-hidden="true">
                <BookOpenText strokeWidth={1.4} />
              </div>
              <h2>{t('knowledge.welcomeTitle')}</h2>
              <p>{t('knowledge.welcomeDescription')}</p>
              <Button ref={createTrigger} size="lg" onClick={startCreating}>
                <Plus aria-hidden="true" className="size-icon-md" />
                {t('knowledge.createFirst')}
              </Button>
              <span className="knowledge-welcome-note">{t('knowledge.welcomeHint')}</span>
            </div>
            <div className="knowledge-guide">
              {(['sources', 'pages', 'tasks'] as const).map((value) => {
                const Icon = tabIcons[value];
                return (
                  <div className="knowledge-guide-item" key={value}>
                    <Icon aria-hidden="true" className="size-icon-lg" />
                    <div>
                      <h3>{t(`knowledge.guide.${value}.title`)}</h3>
                      <p>{t(`knowledge.guide.${value}.description`)}</p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {base && (
          <div className="knowledge-workspace">
            <div className="knowledge-library-bar">
              <Select
                aria-label={t('knowledge.selectBase')}
                title={base.name}
                value={baseId}
                icon={<LibraryBig className="size-icon-md" />}
                options={bases.map((item) => ({
                  value: item.baseId,
                  label: `${item.name}${item.status !== 'active' ? ` · ${t('knowledge.disabled')}` : ''}`,
                }))}
                onValueChange={changeBase}
                placeholder={t('knowledge.selectBase')}
              />
              {baseCursor && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={pending}
                  onClick={() => void loadMoreBases()}
                >
                  {t('knowledge.moreBases')}
                </Button>
              )}
              <Button
                variant="outline"
                className="knowledge-ask"
                onClick={() => onChat(t('knowledge.askPrompt', { name: base.name, baseId }))}
              >
                <MessageCircle aria-hidden="true" className="size-icon-sm" />
                {t('knowledge.ask')}
              </Button>
            </div>
            <div className="knowledge-base-summary">
              <div className="knowledge-base-copy">
                <h2>{base.name}</h2>
                <p>{base.purpose || t('knowledge.noPurpose')}</p>
              </div>
              <div className="knowledge-actions">
                <Button
                  ref={editTrigger}
                  variant="ghost"
                  size="sm"
                  disabled={pending}
                  onClick={() => {
                    libraryScroll.current = libraryPage.current?.scrollTop ?? 0;
                    returnFocus.current = 'edit';
                    setConfiguringBase(base);
                  }}
                >
                  {t('knowledge.editBase')}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={pending}
                  onClick={() =>
                    void mutate({ action: 'updateBase', baseId, enabled: base.status !== 'active' })
                  }
                >
                  {t(base.status === 'active' ? 'knowledge.disable' : 'knowledge.enable')}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="knowledge-delete"
                  disabled={pending}
                  onClick={() => {
                    setConfirmName('');
                    setDeleting(true);
                  }}
                >
                  {t('knowledge.delete')}
                </Button>
              </div>
            </div>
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
                  {(['sources', 'pages', 'tasks'] as const).map((value) => (
                    <TabsTrigger key={value} value={value}>
                      {t(`knowledge.${value}`)}
                    </TabsTrigger>
                  ))}
                </TabsList>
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
                {loading ? (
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
                            disabled={base.status !== 'active'}
                            onClick={() => pathInput.current?.focus()}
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
        )}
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
        <Dialog open={deleting} onOpenChange={setDeleting}>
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
                    setBaseId('');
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
