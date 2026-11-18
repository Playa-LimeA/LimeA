import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CommandRuntimeSnapshot } from '../../../../shared/contracts/command-runtime';
import { Button } from '../../components/ui/button';

/** Only pending user decisions belong beside the composer; command records stay in messages. */
export function CommandRunActions({
  snapshot,
  onReleaseEnd,
  onSendQueued,
}: {
  snapshot: CommandRuntimeSnapshot;
  onReleaseEnd(): Promise<void>;
  onSendQueued(content: string, requestId: string): Promise<boolean>;
}) {
  const { t } = useTranslation('shell');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  async function perform(action: () => Promise<unknown>) {
    setPending(true);
    setError('');
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('command.stopFailed'));
    } finally {
      setPending(false);
    }
  }
  const canRelease =
    snapshot.waiting &&
    snapshot.records.some(
      (record) =>
        record.originRunId === snapshot.runId &&
        record.completionPolicy === 'required' &&
        ['prepared', 'running', 'stopping'].includes(record.status),
    );
  if (!canRelease && !snapshot.queued.length && !error) return null;
  return (
    <div className="command-run-actions">
      {canRelease && (
        <Button
          size="sm"
          variant="ghost"
          disabled={pending}
          onClick={() => void perform(onReleaseEnd)}
        >
          {t('command.lifecycle.releaseEnd')}
        </Button>
      )}
      {snapshot.queued.map((queued) => (
        <div key={queued.requestId}>
          <p>{queued.content}</p>
          <Button
            size="sm"
            variant="ghost"
            disabled={pending || snapshot.runId !== null}
            onClick={() => void perform(() => onSendQueued(queued.content, queued.requestId))}
          >
            {t('command.lifecycle.sendQueued')}
          </Button>
        </div>
      ))}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
