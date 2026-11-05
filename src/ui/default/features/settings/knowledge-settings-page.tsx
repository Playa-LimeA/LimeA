import { useEffect, useRef, useState } from 'react';
import { BookOpenText, FileText, ListTodo, Plus, RefreshCw, Search } from 'lucide-react';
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { KnowledgePreview } from '../knowledge/knowledge-preview';
import '../knowledge/knowledge.css';

type Tab = 'sources' | 'pages' | 'tasks';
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
  const [query, setQuery] = useState('');
  const [searchRequest, setSearchRequest] = useState<Extract<
    KnowledgeRequest,
    { action: 'search' }
  > | null>(null);
  const [preview, setPreview] = useState<KnowledgeRequest | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [editing, setEditing] = useState(false);
  const [purpose, setPurpose] = useState('');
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

  async function mutate(request: KnowledgeRequest, after?: () => void) {
    setPending(true);
    setError('');
    try {
      await services.knowledgeRequest(request);
      after?.();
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
  return (
    <section className="settings-page knowledge-settings-page">
      <div className="settings-page-content">
        <header className="settings-page-header">
          <h1>{t('settings.knowledgeBase')}</h1>
          <p>{t('knowledge.description')}</p>
        </header>
        <div className="knowledge-actions">
          <Select
            aria-label={t('knowledge.selectBase')}
            value={baseId}
            options={bases.map((item) => ({
              value: item.baseId,
              label: `${item.name}${item.status !== 'active' ? ` · ${t('knowledge.disabled')}` : ''}`,
            }))}
            onValueChange={changeBase}
            placeholder={t('knowledge.selectBase')}
          />
          <Button
            variant="outline"
            onClick={() => {
              setName('');
              setCreating(true);
            }}
          >
            <Plus className="size-icon-sm" />
            {t('knowledge.create')}
          </Button>
          <Button
            variant="ghost"
            aria-label={t('knowledge.refresh')}
            onClick={() => setRevision((value) => value + 1)}
          >
            <RefreshCw className="size-icon-sm" />
          </Button>
          {baseCursor && (
            <Button variant="ghost" disabled={pending} onClick={() => void loadMoreBases()}>
              {t('knowledge.moreBases')}
            </Button>
          )}
        </div>
        {error && (
          <p role="alert" className="knowledge-error">
            {error}
          </p>
        )}
        {bases.length === 0 && !error && (
          <p className="knowledge-empty">{t('knowledge.emptyBases')}</p>
        )}
        {base && (
          <>
            <div className="knowledge-base-summary">
              <p>{base.purpose || t('knowledge.noPurpose')}</p>
              <div className="knowledge-actions">
                <Button
                  variant="outline"
                  onClick={() => onChat(t('knowledge.askPrompt', { name: base.name, baseId }))}
                >
                  {t('knowledge.ask')}
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setName(base.name);
                    setPurpose(base.purpose);
                    setEditing(true);
                  }}
                >
                  {t('knowledge.editBase')}
                </Button>
                <Button
                  variant="ghost"
                  disabled={pending}
                  onClick={() =>
                    void mutate({ action: 'updateBase', baseId, enabled: base.status !== 'active' })
                  }
                >
                  {t(base.status === 'active' ? 'knowledge.disable' : 'knowledge.enable')}
                </Button>
                <Button
                  variant="ghost"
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
              className="knowledge-actions knowledge-import"
              onSubmit={(event) => {
                event.preventDefault();
                importInChat();
              }}
            >
              <Input
                aria-label={t('knowledge.path')}
                placeholder={t('knowledge.pathPlaceholder')}
                value={path}
                onChange={(event) => setPath(event.target.value)}
              />
              <Button
                type="submit"
                variant="outline"
                disabled={!path.trim() || base.status !== 'active'}
              >
                {t('knowledge.import')}
              </Button>
              <p>{t('knowledge.importHint')}</p>
            </form>
            <div className="knowledge-tabs" role="tablist" aria-label={t('settings.knowledgeBase')}>
              {(['sources', 'pages', 'tasks'] as const).map((value) => (
                <Button
                  key={value}
                  role="tab"
                  aria-selected={tab === value}
                  variant={tab === value ? 'secondary' : 'ghost'}
                  onClick={() => changeTab(value)}
                >
                  {t(`knowledge.${value}`)}
                </Button>
              ))}
            </div>
            <form
              className="knowledge-actions"
              onSubmit={(event) => {
                event.preventDefault();
                if (query.trim())
                  setSearchRequest({ action: 'search', baseId, query: query.trim(), limit: 8 });
              }}
            >
              <Input
                aria-label={t('knowledge.search')}
                placeholder={t('knowledge.search')}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              <Button type="submit" variant="outline" disabled={!query.trim()}>
                <Search className="size-icon-sm" />
                {t('knowledge.search')}
              </Button>
              {searchRequest && (
                <Button variant="ghost" onClick={() => setSearchRequest(null)}>
                  {t('knowledge.clearSearch')}
                </Button>
              )}
            </form>
            <div className="knowledge-list" role="tabpanel" aria-busy={loading}>
              {loading ? (
                <p role="status">{t('knowledge.loading')}</p>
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
                  {!snapshot?.search?.items.length && (
                    <p className="knowledge-empty">
                      {t(
                        snapshot?.search?.complete
                          ? 'knowledge.noResults'
                          : 'knowledge.searchIncomplete',
                      )}
                    </p>
                  )}
                  {snapshot?.search?.nextCursor && (
                    <Button
                      variant="outline"
                      onClick={() =>
                        setSearchRequest({ ...searchRequest, cursor: snapshot.search!.nextCursor! })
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
                    <p className="knowledge-empty">{t(`knowledge.empty.${tab}`)}</p>
                  )}
                  <div className="knowledge-actions">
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
            </div>
            <p className="knowledge-notice">{t('knowledge.pauseHint')}</p>
          </>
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
        <Dialog open={creating} onOpenChange={setCreating}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('knowledge.create')}</DialogTitle>
              <DialogDescription>{t('knowledge.createHint')}</DialogDescription>
            </DialogHeader>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void mutate({ action: 'createBase', name: name.trim() }, () => setCreating(false));
              }}
            >
              <Input
                aria-label={t('knowledge.name')}
                value={name}
                maxLength={120}
                onChange={(event) => setName(event.target.value)}
              />
              <DialogFooter>
                <Button disabled={pending || !name.trim()} type="submit">
                  {t('knowledge.create')}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
        <Dialog open={editing} onOpenChange={setEditing}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('knowledge.editBase')}</DialogTitle>
              <DialogDescription>{t('knowledge.editBaseHint')}</DialogDescription>
            </DialogHeader>
            <form
              className="knowledge-base-form"
              onSubmit={(event) => {
                event.preventDefault();
                void mutate({ action: 'updateBase', baseId, name: name.trim(), purpose }, () =>
                  setEditing(false),
                );
              }}
            >
              <label>
                {t('knowledge.name')}
                <Input
                  value={name}
                  maxLength={120}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <label>
                {t('knowledge.purpose')}
                <textarea
                  value={purpose}
                  maxLength={2000}
                  rows={4}
                  onChange={(event) => setPurpose(event.target.value)}
                />
              </label>
              <DialogFooter>
                <Button type="submit" disabled={pending || !name.trim()}>
                  {t('knowledge.save')}
                </Button>
              </DialogFooter>
            </form>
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
