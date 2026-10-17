import { useTranslation } from 'react-i18next';
import { useEffect, useState } from 'react';
import { LoaderCircle, Terminal } from 'lucide-react';
import type { ChatApi } from '../../../../shared/contracts/chat';
import type { CommandRecord } from '../../../../shared/contracts/commands';
import { Button } from '../../components/ui/button';

export function CommandTasks({
  services,
  sessionId,
  active,
}: {
  services: Pick<ChatApi, 'listCommands' | 'controlCommand'>;
  sessionId: string | null;
  active: boolean;
}) {
  const { t } = useTranslation('shell');
  const [items, setItems] = useState<CommandRecord[]>([]);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!sessionId || !active) {
      setItems([]);
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = await services.listCommands(sessionId);
        if (live)
          setItems(
            result.filter((record) => record.jobId || record.status === 'unknown').slice(0, 8),
          );
      } catch {
        /* 下次核对事实，不重放命令。 */
      }
      if (live) timer = setTimeout(() => void poll(), 1000);
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [services, sessionId, active]);
  if (!items.length || !sessionId) return null;
  const running = items.filter((item) =>
    ['prepared', 'running', 'stopping'].includes(item.status),
  ).length;
  async function stop(record: CommandRecord) {
    if (!record.jobId) return;
    setPending(record.executionId);
    setError('');
    try {
      await services.controlCommand({
        sessionId: record.sessionId,
        input: { action: 'stop', job_id: record.jobId },
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('command.stopFailed'));
    } finally {
      setPending(null);
    }
  }
  return (
    <section className="command-tasks" aria-label={t('command.tasks')}>
      <button
        type="button"
        className="chat-tool-trigger"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Terminal className="size-icon-sm" aria-hidden="true" />
        {t('command.tasks')}
        {running > 0 ? ` · ${t('command.runningCount', { count: running })}` : ''}
      </button>
      {open &&
        items.map((record) => (
          <div className="command-task-row" key={record.executionId}>
            {['running', 'stopping'].includes(record.status) && (
              <LoaderCircle
                className="size-icon-sm animate-spin"
                aria-label={t('command.status.running')}
              />
            )}
            <span title={record.command}>{record.command}</span>
            <span>
              {t(`command.status.${record.status}`)}
              {record.exitCode !== null ? ` (${record.exitCode})` : ''}
            </span>
            {record.jobId && ['running', 'stopping'].includes(record.status) && (
              <Button
                size="sm"
                variant="ghost"
                disabled={pending !== null}
                onClick={() => void stop(record)}
              >
                {t('command.stop')}
              </Button>
            )}
            {record.status === 'unknown' && (
              <span title={t('command.unknownHelp')}>{t('command.unknown')}</span>
            )}
          </div>
        ))}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
