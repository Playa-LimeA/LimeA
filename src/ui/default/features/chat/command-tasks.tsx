import { useTranslation } from 'react-i18next';
import { useState } from 'react';
import { Terminal } from 'lucide-react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { CommandRecord } from '../../../../shared/contracts/commands';
import type { CommandRuntimeSnapshot } from '../../../../shared/contracts/command-runtime';
import { Button } from '../../components/ui/button';

export function CommandTasks({
  services,
  sessionId,
  snapshot,
  onReleaseEnd,
  onSendQueued,
}: {
  services: DesktopApi;
  sessionId: string | null;
  snapshot: CommandRuntimeSnapshot;
  onReleaseEnd: () => Promise<void>;
  onSendQueued: (content: string, requestId: string) => Promise<boolean>;
}) {
  const { t } = useTranslation('shell');
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [output, setOutput] = useState('');
  const items = snapshot.records;
  const failure = (r: CommandRecord) =>
    snapshot.failedRunExecutionIds.includes(r.executionId) ||
    r.status === 'unknown' ||
    r.status === 'failed' ||
    r.status === 'timed_out' ||
    (r.status === 'exited' && r.exitCode !== 0);
  const unread = items.filter((r) => failure(r) && !r.noticeReadAt);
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
        <p role="status">{t('command.lifecycle.failures', { count: unread.length })}</p>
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
            <div className="command-task-row" key={record.executionId}>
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
                    snapshot.deliveredExecutionIds.includes(record.executionId)
                      ? 'command.lifecycle.delivered'
                      : 'command.lifecycle.undelivered',
                  )}
                </span>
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
              {failure(record) && !record.noticeReadAt && (
                <Button
                  disabled={pending}
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    void perform(() =>
                      services.commandRuntime({
                        action: 'read',
                        sessionId: record.sessionId,
                        executionId: record.executionId,
                      }),
                    )
                  }
                >
                  {t('command.lifecycle.read')}
                </Button>
              )}
            </div>
          ),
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
