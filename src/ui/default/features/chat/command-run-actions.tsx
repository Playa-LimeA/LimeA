import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CommandRuntimeSnapshot } from '../../../../shared/contracts/command-runtime';
import { Button } from '../../components/ui/button';

/** Only pending user decisions belong beside the composer; command records stay in messages. */
export function CommandRunActions({
  snapshot,
  preserveDraftOnRelease,
  modelSelectionPending,
  isQueuedSkillBlocked,
  onReleaseEnd,
  onSendQueued,
}: {
  snapshot: CommandRuntimeSnapshot;
  preserveDraftOnRelease: boolean;
  modelSelectionPending: boolean;
  isQueuedSkillBlocked(content: string): boolean;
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
          {t(
            preserveDraftOnRelease
              ? 'command.lifecycle.releaseEndKeepDraft'
              : 'command.lifecycle.releaseEnd',
          )}
        </Button>
      )}
      {snapshot.queued.map((queued) => {
        const skillBlocked = isQueuedSkillBlocked(queued.content);
        return (
          <div key={queued.requestId}>
            <p>{queued.content}</p>
            <Button
              size="sm"
              variant="ghost"
              disabled={pending || modelSelectionPending || skillBlocked || snapshot.runId !== null}
              onClick={() => void perform(() => onSendQueued(queued.content, queued.requestId))}
            >
              {t('command.lifecycle.sendQueued')}
            </Button>
            {skillBlocked && (
              <p className="conversation-command-feedback" role="status">
                {t('command.lifecycle.queuedSkillUnavailable')}
              </p>
            )}
          </div>
        );
      })}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
