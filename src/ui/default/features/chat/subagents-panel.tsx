import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUp,
  Bot,
  ChevronRight,
  CircleAlert,
  RefreshCw,
  Square,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type {
  AgentSnapshot,
  AgentDetail,
  AgentTask,
  AgentUsage,
} from '../../../../shared/contracts/subagents';
import type { OpenFileReference } from '../../components/ai-elements/file-reference-context';
import { Button } from '../../components/ui/button';
import { Textarea } from '../../components/ui/textarea';
import { MessageList } from './message-list';
import { ToolApprovalPrompt } from './tool-approval';
import {
  ModelRequestDetails,
  ModelRequestNotice,
  type RequestDetailsIdentity,
} from './model-request-feedback';
import type { FileChangeDetailsIdentity } from './file-change-details';
import { useSubagentConversation } from './use-subagent-conversation';
import './subagents.css';

const isActiveTask = (task: AgentTask) => task.status === 'queued' || task.status === 'running';

interface SubagentsPanelProps {
  services: DesktopApi;
  sessionId: string | null;
  snapshot: AgentSnapshot;
  active: boolean;
  taskId: string | null;
  onSelect: (taskId: string | null) => void;
  onOpenChanges: (identity: FileChangeDetailsIdentity) => void;
  onOpenFileReference?: OpenFileReference | undefined;
}

export function SubagentsPanel(props: SubagentsPanelProps) {
  const { t } = useTranslation('shell');
  // 草稿属于当前主会话的具体任务；返回列表或切换任务不丢失未发送要求。
  const drafts = useRef(new Map<string, string>());
  const selected = props.snapshot.tasks.find((task) => task.taskId === props.taskId);
  const groups = [
    { label: 'activeTasks', tasks: props.snapshot.tasks.filter(isActiveTask) },
    { label: 'pastTasks', tasks: props.snapshot.tasks.filter((task) => !isActiveTask(task)) },
  ] as const;
  return (
    <section className="subagent-panel" aria-label={t('subagents.title')}>
      {props.taskId && props.sessionId ? (
        <SubagentDetails
          {...props}
          key={props.taskId}
          sessionId={props.sessionId}
          taskId={props.taskId}
          initialTask={selected}
          draft={drafts.current.get(props.taskId) ?? ''}
          onDraft={(text) => drafts.current.set(props.taskId!, text)}
        />
      ) : (
        <>
          <header className="subagent-panel-heading">
            <h2>{t('subagents.title')}</h2>
            <p>{t('subagents.panelDescription')}</p>
          </header>
          {props.snapshot.tasks.length ? (
            <div className="subagent-task-list">
              {groups
                .filter((group) => group.tasks.length)
                .map((group) => (
                  <section key={group.label} aria-label={t(`subagents.${group.label}`)}>
                    <h3>
                      {t(`subagents.${group.label}`)} <span>{group.tasks.length}</span>
                    </h3>
                    {group.tasks.map((task) => (
                      <button
                        className="subagent-task-row"
                        type="button"
                        key={task.taskId}
                        onClick={() => props.onSelect(task.taskId)}
                      >
                        <ScrapbookIcon
                          name="subagent"
                          fallback={Bot}
                          aria-hidden="true"
                          className="subagent-task-icon"
                        />
                        <span className="subagent-task-copy">
                          <strong>{task.title}</strong>
                          <span className="subagent-task-summary">{task.result ?? task.task}</span>
                          <span className="subagent-task-meta">
                            <AgentStatus task={task} />
                            <span>{task.preset.name}</span>
                          </span>
                        </span>
                        <ChevronRight aria-hidden="true" className="size-icon-sm" />
                      </button>
                    ))}
                  </section>
                ))}
            </div>
          ) : (
            <div className="subagent-empty">
              <ScrapbookIcon name="subagent" fallback={Bot} aria-hidden="true" />
              <h3>{t('subagents.emptyTitle')}</h3>
              <p>{t('subagents.emptyDescription')}</p>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function AgentStatus({ task }: { task: AgentTask }) {
  const { t } = useTranslation('shell');
  const phase = task.phase ?? task.status;
  return (
    <span className="subagent-status" data-phase={phase}>
      <i aria-hidden="true" />
      {t(`subagents.${phase}`)}
    </span>
  );
}

function SubagentDetails({
  services,
  sessionId,
  taskId,
  initialTask,
  active,
  onSelect,
  onOpenChanges,
  onOpenFileReference,
  draft,
  onDraft,
}: Omit<SubagentsPanelProps, 'sessionId' | 'taskId'> & {
  sessionId: string;
  taskId: string;
  initialTask: AgentTask | undefined;
  draft: string;
  onDraft: (text: string) => void;
}) {
  const { t } = useTranslation('shell');
  const [detail, setDetail] = useState<AgentDetail | null>(null);
  const [text, setText] = useState(draft);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [requestDetails, setRequestDetails] = useState<RequestDetailsIdentity | null>(null);
  const requestTrigger = useRef<HTMLElement | null>(null);
  const reasoningPreferences = useRef(new Map<string, boolean>());
  const pendingSend = useRef<{ text: string; key: string } | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!active) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        const value = (await services.subagentRequest({
          action: 'detail',
          sessionId,
          taskId,
        })) as AgentDetail;
        if (!disposed) {
          setDetail(value);
          setLoadError(false);
        }
      } catch {
        if (!disposed) setLoadError(true);
      }
      if (!disposed) timer = setTimeout(() => void read(), 1500);
    };
    void read();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [services, sessionId, taskId, active, refresh]);
  // 先由主会话归属校验过的详情取得内部会话，再建立正文订阅。
  const conversation = useSubagentConversation(
    services,
    detail?.task.childSessionId ?? null,
    active,
    detail?.task.childRunId ?? null,
  );
  const task = detail?.task ?? initialTask;
  const taskRunning = Boolean(task && isActiveTask(task));
  const latestRequest =
    conversation.messages.findLast((message) => message.role === 'assistant')?.modelRequest ?? null;
  const openRequest = (identity: RequestDetailsIdentity) => {
    requestTrigger.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setRequestDetails(identity);
  };
  async function act(stop: boolean) {
    if (!detail || busy || (!stop && !text.trim())) return;
    setBusy(true);
    setActionError(false);
    if (!stop && pendingSend.current?.text !== text)
      pendingSend.current = { text, key: crypto.randomUUID() };
    try {
      const result = await services.subagentRequest(
        stop
          ? { action: 'stop', sessionId, taskId }
          : {
              action: 'send',
              sessionId,
              agentId: detail.task.agentId,
              message: text,
              requestKey: pendingSend.current!.key,
            },
      );
      if (!mounted.current) return;
      if (!stop) {
        setText('');
        onDraft('');
        pendingSend.current = null;
        if ('taskId' in result && result.taskId !== taskId) onSelect(result.taskId);
      }
      setRefresh((value) => value + 1);
    } catch {
      if (mounted.current) setActionError(true);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <div className="subagent-detail" ref={setContainer}>
      <header className="subagent-detail-header">
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => onSelect(null)}
          aria-label={t('subagents.backToTasks')}
          title={t('subagents.backToTasks')}
        >
          <ArrowLeft />
        </Button>
        <div className="subagent-detail-title">
          <h2 title={task?.title}>{task?.title ?? t('subagents.loading')}</h2>
          {task && (
            <div className="subagent-task-meta">
              <AgentStatus task={task} />
              <span>{task.preset.name}</span>
            </div>
          )}
        </div>
        {taskRunning && (
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={busy || task?.stopRequested}
            onClick={() => void act(true)}
            aria-label={t('subagents.stop')}
            title={t('subagents.stop')}
          >
            <ScrapbookIcon name="stop-reply" fallback={Square} />
          </Button>
        )}
      </header>
      {detail && (
        <details className="subagent-inspector">
          <summary>
            <ChevronRight aria-hidden="true" className="size-icon-sm" />
            {t('subagents.taskInfo')}
            <span>
              {t('subagents.elapsed', {
                seconds: Math.max(
                  0,
                  Math.floor(
                    ((detail.task.finishedAt ?? Date.now()) - detail.task.createdAt) / 1000,
                  ),
                ),
              })}
            </span>
          </summary>
          <div className="subagent-inspector-body">
            <p className="subagent-task-instructions">{detail.task.task}</p>
            <p>
              {detail.task.modelId ?? t('subagents.inherit')} ·{' '}
              {detail.task.preset.reasoningLevel ?? t('subagents.modelDefault')}
            </p>
            <p>
              {t('subagents.usage', {
                requests: detail.usage.requests,
                tokens: detail.usage.tokens.totalTokens ?? '—',
              })}
            </p>
            <UsageBreakdown usage={detail.usage} />
            <details>
              <summary>{t('subagents.treeUsage')}</summary>
              {detail.treeUsage.entries.map((entry) => (
                <section key={entry.runId}>
                  <strong>{entry.title || t('subagents.parent')}</strong>
                  <UsageBreakdown usage={entry} />
                </section>
              ))}
              <strong>{t('subagents.total')}</strong>
              <UsageBreakdown usage={detail.treeUsage.total} />
            </details>
          </div>
        </details>
      )}
      {loadError && (
        <div className="subagent-feedback" role="alert">
          <CircleAlert />
          <span>{t('subagents.loadFailed')}</span>
          <Button size="sm" variant="ghost" onClick={() => setRefresh((v) => v + 1)}>
            <ScrapbookIcon name="retry-reply" fallback={RefreshCw} />
            {t('files.retry')}
          </Button>
        </div>
      )}
      {task?.errorCode && (
        <p className="subagent-feedback" role="alert">
          {task.errorCode}
        </p>
      )}
      {conversation.loading && !conversation.messages.length && !loadError && (
        <p className="subagent-loading" role="status">
          {t('subagents.loading')}
        </p>
      )}
      <MessageList
        variant="subagent"
        messages={conversation.messages}
        fileChangeServices={services}
        onOpenChanges={onOpenChanges}
        onOpenFileReference={onOpenFileReference}
        onOpenRequestDetails={openRequest}
        getToolResult={services.getToolResult}
        reasoningPreferences={reasoningPreferences.current}
        userAvatarUrl={null}
        assistantAvatarUrl={null}
        isLoading={conversation.loading}
        isLoadingOlder={conversation.loadingOlder}
        hasOlder={conversation.hasOlder}
        isRunning={active && conversation.running}
        error={conversation.error}
        onLoadOlder={() => void conversation.loadOlder()}
        onClearError={conversation.clearError}
      />
      {conversation.error && (
        <Button className="subagent-retry" variant="ghost" size="sm" onClick={conversation.retry}>
          <ScrapbookIcon name="retry-reply" fallback={RefreshCw} />
          {t('subagents.reconnect')}
        </Button>
      )}
      <div className="subagent-controls">
        <ModelRequestNotice
          services={services}
          state={latestRequest}
          sessionId={detail?.task.childSessionId ?? null}
          onOpen={openRequest}
        />
        <ToolApprovalPrompt
          services={services}
          sessionId={detail?.task.childSessionId ?? null}
          running={active && (taskRunning || conversation.running)}
        />
        {detail?.parentActive ? (
          <form
            className="subagent-composer"
            onSubmit={(event) => {
              event.preventDefault();
              void act(false);
            }}
          >
            <Textarea
              aria-label={t('subagents.followup')}
              placeholder={t('subagents.followupPlaceholder')}
              value={text}
              maxLength={16000}
              disabled={busy}
              onChange={(event) => {
                setText(event.target.value);
                onDraft(event.target.value);
              }}
              onKeyDown={(event) => {
                if (
                  event.key === 'Enter' &&
                  (event.ctrlKey || event.metaKey) &&
                  !event.nativeEvent.isComposing &&
                  event.nativeEvent.keyCode !== 229
                ) {
                  event.preventDefault();
                  void act(false);
                }
              }}
            />
            <Button
              type="submit"
              size="icon-sm"
              disabled={busy || !text.trim()}
              aria-label={t('subagents.send')}
              title={t('subagents.send')}
            >
              <ArrowUp />
            </Button>
          </form>
        ) : (
          detail && <p className="subagent-readonly-note">{t('subagents.mainStopped')}</p>
        )}
        {actionError && (
          <p className="subagent-feedback" role="alert">
            {t('subagents.failedAction')}
          </p>
        )}
      </div>
      {active && requestDetails && container && (
        <ModelRequestDetails
          services={services}
          identity={requestDetails}
          container={container}
          revision={latestRequest?.runId === requestDetails.runId ? latestRequest.revision : 0}
          trigger={requestTrigger.current}
          onClose={() => setRequestDetails(null)}
        />
      )}
    </div>
  );
}

function UsageBreakdown({ usage }: { usage: AgentUsage }) {
  const { t } = useTranslation('shell');
  return (
    <dl className="subagent-usage">
      {(
        [
          'inputTokens',
          'outputTokens',
          'reasoningTokens',
          'cacheReadTokens',
          'cacheWriteTokens',
          'totalTokens',
        ] as const
      ).map((key) => (
        <div key={key}>
          <dt>{t(`subagents.${key}`)}</dt>
          <dd>{usage.tokens[key] ?? '—'}</dd>
        </div>
      ))}
      <div>
        <dt>{t('subagents.summaryRequests')}</dt>
        <dd>{usage.summaryRequests}</dd>
      </div>
    </dl>
  );
}
