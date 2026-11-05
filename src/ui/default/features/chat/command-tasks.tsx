import { mergeCommandTaskPages, type CommandTaskPage } from './command-task-pages';
import { useTranslation } from 'react-i18next';
import { useEffect, useRef, useState } from 'react';
import { Terminal } from 'lucide-react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { CommandRecord } from '../../../../shared/contracts/commands';
import type { CommandRuntimeSnapshot } from '../../../../shared/contracts/command-runtime';
import { Button } from '../../components/ui/button';

export function CommandTasks({
  services,
  sessionId,
  snapshot,
  navigation,
  onReleaseEnd,
  onSendQueued,
}: {
  services: DesktopApi;
  sessionId: string | null;
  snapshot: CommandRuntimeSnapshot;
  navigation?: { executionId: string; requestId: string } | null;
  onReleaseEnd: () => Promise<void>;
  onSendQueued: (content: string, requestId: string) => Promise<boolean>;
}) {
  const { t } = useTranslation('shell');
  const [open, setOpen] = useState(false);
  const rows = useRef(new Map<string, HTMLDivElement>());
  useEffect(() => {
    if (navigation) setOpen(true);
  }, [navigation]);
  useEffect(() => {
    if (!open || !navigation) return;
    const row = rows.current.get(navigation.executionId);
    row?.scrollIntoView({ block: 'nearest' });
    row?.focus({ preventScroll: true });
  }, [open, navigation]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [output, setOutput] = useState('');
  const [history, setHistory] = useState<CommandTaskPage | null>(null);
  useEffect(() => {
    setHistory((current) => (current ? mergeCommandTaskPages(current, snapshot) : null));
  }, [snapshot]);
  const [historyPage, setHistoryPage] = useState<{ cursor: number | null } | null>(null);
  const cursor = historyPage ? historyPage.cursor : snapshot.historyCursor;
  const view = mergeCommandTaskPages(history, snapshot);
  const items = view.records;
  const failure = (r: CommandRecord) =>
    view.failedRunExecutionIds.includes(r.executionId) ||
    r.status === 'unknown' ||
    r.status === 'failed' ||
    r.status === 'timed_out' ||
    (r.status === 'exited' && r.exitCode !== 0);
  const unread = items.filter((r) => (failure(r) || r.legacyNotice) && !r.noticeReadAt);
  const required = items.filter(
    (r) =>
      r.originRunId === snapshot.runId &&
      r.completionPolicy === 'required' &&
      ['running', 'prepared', 'stopping'].includes(r.status),
  );
  async function perform(fn: () => Promise<unknown>) {
    setPending(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('command.stopFailed'));
    } finally {
      setPending(false);
    }
  }
  if (!sessionId || (!items.length && !snapshot.queued.length)) return null;
  return (
    <section className="command-tasks max-h-[40vh] overflow-y-auto" aria-label={t('command.tasks')}>
      <button
        type="button"
        className="chat-tool-trigger"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Terminal className="size-icon-sm" aria-hidden="true" />
        {t('command.tasks')} · {items.length}
      </button>
      {unread.length > 0 && (
        <p role="status">{t('command.lifecycle.notices', { count: unread.length })}</p>
      )}
      {snapshot.waiting && (
        <div role="status">
          <p>{t('command.lifecycle.waiting')}</p>
          {required.map((r) => (
            <p key={r.executionId}>{r.command}</p>
          ))}
          {required.length > 0 && (
            <Button
              disabled={pending}
              variant="ghost"
              size="sm"
              onClick={() => void perform(onReleaseEnd)}
            >
              {t('command.lifecycle.releaseEnd')}
            </Button>
          )}
        </div>
      )}
      {snapshot.instructions.map((text, index) => (
        <p key={index}>
          {t('command.lifecycle.instruction')}: {text}
        </p>
      ))}
      {(open || unread.length > 0 || snapshot.waiting) &&
        (open ? items : items.filter((r) => unread.includes(r) || required.includes(r))).map(
          (record) => (
            <div
              className="command-task-row focus-visible:outline focus-visible:outline-1 focus-visible:outline-primary"
              key={record.executionId}
              tabIndex={-1}
              data-execution-id={record.executionId}
              ref={(node) => {
                if (node) rows.current.set(record.executionId, node);
                else rows.current.delete(record.executionId);
              }}
            >
              <span title={record.command}>{record.command}</span>
              <span>
                {t(`command.status.${record.status}`)}
                {record.exitCode !== null ? ` (${record.exitCode})` : ''} ·{' '}
                {t(
                  record.completionPolicy === 'required'
                    ? 'command.lifecycle.required'
                    : record.completionPolicy === 'detached'
                      ? 'command.lifecycle.detached'
                      : 'command.lifecycle.legacy',
                )}
              </span>
              {record.completionPolicy === 'required' && (
                <span>
                  {t(
                    view.deliveredExecutionIds.includes(record.executionId)
                      ? 'command.lifecycle.delivered'
                      : 'command.lifecycle.undelivered',
                  )}
                </span>
              )}
              {record.legacyNotice && !record.noticeReadAt && (
                <span>{t('command.lifecycle.legacyNotice')}</span>
              )}
              {record.terminationReason && <span>{record.terminationReason}</span>}
              {record.jobId && ['running', 'stopping'].includes(record.status) && (
                <Button
                  disabled={pending}
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    void perform(() =>
                      services.controlCommand({
                        sessionId: record.sessionId,
                        input: { action: 'stop', job_id: record.jobId! },
                      }),
                    )
                  }
                >
                  {t('command.stop')}
                </Button>
              )}
              {record.jobId &&
                record.completionPolicy === 'required' &&
                record.originRunId === snapshot.runId &&
                ['running', 'prepared'].includes(record.status) &&
                !record.terminationReason && (
                  <Button
                    disabled={pending}
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      void perform(() =>
                        services.controlCommand({
                          sessionId: record.sessionId,
                          input: {
                            action: 'detach',
                            job_id: record.jobId!,
                            reason: 'User explicitly released the completion dependency',
                          },
                        }),
                      )
                    }
                  >
                    {t('command.lifecycle.detach')}
                  </Button>
                )}
              <Button
                disabled={pending}
                size="sm"
                variant="ghost"
                onClick={() =>
                  void perform(async () => {
                    const results = await Promise.all(
                      ['stdout', 'stderr'].map((stream) =>
                        services.controlCommand({
                          sessionId: record.sessionId,
                          input: {
                            action: 'output',
                            execution_id: record.executionId,
                            stream: stream as 'stdout' | 'stderr',
                          },
                        }),
                      ),
                    );
                    setOutput(
                      results
                        .map((r) => r.stdout || r.stderr)
                        .filter(Boolean)
                        .join('\n') || t('command.lifecycle.noOutput'),
                    );
                  })
                }
              >
                {t('command.lifecycle.output')}
              </Button>
              {(failure(record) || record.legacyNotice) && !record.noticeReadAt && (
                <Button
                  disabled={pending}
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    void perform(async () => {
                      await services.commandRuntime({
                        action: 'read',
                        sessionId: record.sessionId,
                        executionId: record.executionId,
                      });
                      setHistory((current) =>
                        current
                          ? {
                              ...current,
                              records: current.records.map((r) =>
                                r.executionId === record.executionId
                                  ? { ...r, noticeReadAt: Date.now() }
                                  : r,
                              ),
                            }
                          : null,
                      );
                    })
                  }
                >
                  {t('command.lifecycle.read')}
                </Button>
              )}
            </div>
          ),
        )}
      {open && cursor && (
        <Button
          disabled={pending}
          size="sm"
          variant="ghost"
          onClick={() =>
            void perform(async () => {
              // Capture the current first page before it can be displaced by new results.
              setHistory((current) => mergeCommandTaskPages(current, snapshot));
              const page = await services.commandRuntime({
                action: 'snapshot',
                sessionId,
                before: cursor,
              });
              setHistory((current) => mergeCommandTaskPages(current, page));
              setHistoryPage({ cursor: page.historyCursor ?? null });
            })
          }
        >
          {t('command.lifecycle.moreHistory')}
        </Button>
      )}
      {output && <pre className="max-h-64 overflow-auto whitespace-pre-wrap">{output}</pre>}
      {snapshot.queued.map((q) => (
        <div key={q.requestId}>
          <p>{q.content}</p>
          <Button
            disabled={pending || snapshot.runId !== null}
            onClick={() => void perform(() => onSendQueued(q.content, q.requestId))}
          >
            {t('command.lifecycle.sendQueued')}
          </Button>
        </div>
      ))}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
