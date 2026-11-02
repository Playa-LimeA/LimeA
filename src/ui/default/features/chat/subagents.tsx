import { Suspense, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type {
  AgentSnapshot,
  AgentDetail,
  AgentUsage,
} from '../../../../shared/contracts/subagents';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '../../components/ui/dialog';
import { AssistantMarkdown } from './assistant-markdown';
import { ToolApprovalPrompt } from './tool-approval';
import { resolveToolRenderer } from './tools/registry';
import { mergeAgentMessages, refreshAgentDetail } from './subagent-history';
import './subagents.css';

const empty: AgentSnapshot = { tasks: [], waiting: false, cursor: 0 };
export function useSubagents(services: DesktopApi, sessionId: string | null, enabled: boolean) {
  const [entry, setEntry] = useState<{ sessionId: string; snapshot: AgentSnapshot } | null>(null);
  useEffect(() => {
    if (!sessionId || !enabled) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const snapshot = (await services.subagentRequest({
          action: 'list',
          sessionId,
        })) as AgentSnapshot;
        if (!disposed) setEntry({ sessionId, snapshot });
      } catch {
        /* Keep the last durable projection during a transient bridge failure. */
      }
      if (!disposed) timer = setTimeout(() => void refresh(), 1500);
    };
    void refresh();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [services, sessionId, enabled]);
  return enabled && entry?.sessionId === sessionId ? entry.snapshot : empty;
}

export function SubagentDetails({
  services,
  sessionId,
  taskId,
  onClose,
}: {
  services: DesktopApi;
  sessionId: string;
  taskId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation('shell');
  const [detail, setDetail] = useState<AgentDetail | null>(null);
  const latestDetail = useRef<AgentDetail | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const preferences = useRef(new Map<string, boolean>());
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const value = await refreshAgentDetail(
          async (before) =>
            (await services.subagentRequest({
              action: 'detail',
              sessionId,
              taskId,
              ...(before ? { before } : {}),
            })) as AgentDetail,
          latestDetail.current,
        );
        if (!disposed) {
          const previous = latestDetail.current;
          const next = previous
            ? {
                ...value,
                messages: mergeAgentMessages(previous.messages, value.messages),
                nextCursor: previous.nextCursor,
              }
            : value;
          latestDetail.current = next;
          setDetail(next);
        }
      } catch {
        if (!disposed) setError(true);
      }
      if (!disposed) timer = setTimeout(() => void refresh(), 1000);
    };
    void refresh();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [services, sessionId, taskId]);
  async function loadOlder() {
    const before = latestDetail.current?.nextCursor;
    if (!before || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const page = (await services.subagentRequest({
        action: 'detail',
        sessionId,
        taskId,
        before,
      })) as AgentDetail;
      const previous = latestDetail.current;
      if (previous) {
        const next = {
          ...previous,
          messages: mergeAgentMessages(page.messages, previous.messages),
          nextCursor: page.nextCursor,
        };
        latestDetail.current = next;
        setDetail(next);
      }
    } catch {
      setError(true);
    } finally {
      setLoadingOlder(false);
    }
  }
  const messages = detail?.messages ?? [];
  const active = detail && ['queued', 'running'].includes(detail.task.status);
  async function act(stop: boolean) {
    if (!detail || busy) return;
    setBusy(true);
    setError(false);
    try {
      await services.subagentRequest(
        stop
          ? { action: 'stop', sessionId, taskId }
          : {
              action: 'send',
              sessionId,
              agentId: detail.task.agentId,
              message: text,
              requestKey: crypto.randomUUID(),
            },
      );
      if (!stop) setText('');
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="subagent-dialog">
        <DialogTitle>{detail?.task.title ?? t('subagents.title')}</DialogTitle>
        <DialogDescription>
          {detail
            ? t(`subagents.${detail.task.phase ?? detail.task.status}`)
            : t('subagents.loading')}
        </DialogDescription>
        <div className="subagent-history">
          {detail && (
            <p className="text-muted-foreground">
              {detail.task.preset.name} · {detail.task.modelId ?? '—'} ·{' '}
              {detail.task.preset.reasoningLevel ?? t('subagents.modelDefault')}
            </p>
          )}
          {detail && (
            <p>
              {t('subagents.usage', {
                requests: detail.usage.requests,
                tokens: detail.usage.tokens.totalTokens ?? '—',
              })}
            </p>
          )}
          {detail && (
            <>
              <p>
                {t('subagents.elapsed', {
                  seconds: Math.floor(
                    ((detail.task.finishedAt ?? Date.now()) - detail.task.createdAt) / 1000,
                  ),
                })}
              </p>
              <details>
                <summary>{t('subagents.usageDetails')}</summary>
                <UsageBreakdown usage={detail.usage} />
              </details>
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
            </>
          )}
          {detail?.nextCursor && (
            <Button variant="outline" disabled={loadingOlder} onClick={() => void loadOlder()}>
              {t('subagents.loadOlder')}
            </Button>
          )}
          {detail?.task.errorCode && <p role="alert">{detail.task.errorCode}</p>}
          <Suspense fallback={<p>{t('subagents.loading')}</p>}>
            {messages.map((message) => (
              <section key={message.messageId} className="subagent-message">
                <strong>
                  {t(message.role === 'user' ? 'subagents.assignment' : 'subagents.report')}
                </strong>
                {message.parts.map((part) => {
                  if (part.kind === 'text')
                    return (
                      <AssistantMarkdown
                        key={part.partId}
                        content={part.text}
                        streaming={part.state === 'streaming'}
                      />
                    );
                  if (part.kind === 'reasoning')
                    return (
                      <details key={part.partId}>
                        <summary>{t('subagents.reasoning')}</summary>
                        <p className="whitespace-pre-wrap">{part.text}</p>
                      </details>
                    );
                  if (part.kind === 'tool' && part.tool) {
                    const Renderer = resolveToolRenderer(part.tool.name);
                    return (
                      <Renderer
                        key={part.partId}
                        partId={part.partId}
                        view={part.tool}
                        sessionId={message.sessionId}
                        getToolResult={services.getToolResult}
                        preferences={preferences.current}
                      />
                    );
                  }
                  return null;
                })}
              </section>
            ))}
          </Suspense>
          {detail && (
            <ToolApprovalPrompt
              services={services}
              sessionId={detail.task.childSessionId}
              running={Boolean(active)}
            />
          )}
        </div>
        <div className="subagent-actions">
          <Input
            disabled={!detail?.parentActive}
            aria-label={t('subagents.followup')}
            placeholder={t('subagents.followup')}
            value={text}
            maxLength={16000}
            onChange={(e) => setText(e.target.value)}
          />
          <Button
            disabled={busy || !text.trim() || !detail?.parentActive}
            onClick={() => void act(false)}
          >
            {t('subagents.send')}
          </Button>
          {active && (
            <Button variant="outline" disabled={busy} onClick={() => void act(true)}>
              {t('subagents.stop')}
            </Button>
          )}
        </div>
        {detail && !detail.parentActive && (
          <p className="text-muted-foreground">{t('subagents.mainStopped')}</p>
        )}
        {error && <p role="alert">{t('subagents.failedAction')}</p>}
      </DialogContent>
    </Dialog>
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
