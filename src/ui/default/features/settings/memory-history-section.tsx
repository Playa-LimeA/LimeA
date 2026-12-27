import { History } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  MEMORY_LIMITS,
  type MemoryJob,
  type MemoryOverview,
} from '../../../../shared/contracts/memory';
import { Button } from '../../components/ui/button';
import { MemorySettingsSection } from './memory-settings-section';

export function MemoryHistorySection({
  overview,
  pending,
  scopeLabels,
  onRetry,
  onDismiss,
  onMore,
}: {
  overview: MemoryOverview | undefined;
  pending: boolean;
  scopeLabels: Map<string, string>;
  onRetry: (job: MemoryJob) => void;
  onDismiss: (job: MemoryJob) => void;
  onMore: () => void;
}) {
  const { t } = useTranslation('shell');
  const attentionCount =
    overview?.jobs.filter((j) => ['failed', 'unknown', 'blocked_connection'].includes(j.state))
      .length ?? 0;
  return (
    <MemorySettingsSection
      id="memory-history-heading"
      title={t('memory.tasks')}
      icon={{ name: 'schedule', fallback: History }}
    >
      <div className="settings-preference-group">
        <div className="command-setting-row memory-settings-row">
          <div>
            <h3>{t('memory.historySummary')}</h3>
            <p>
              {!overview
                ? t('memory.loading')
                : attentionCount
                  ? t('memory.needsAttention', { count: attentionCount })
                  : !overview?.settings.enabled
                    ? t('memory.disabledStatus')
                    : t('memory.historyHealthy')}
            </p>
          </div>
        </div>
        <details className="memory-settings-details">
          <summary>{t('memory.historyDetails')}</summary>
          <div className="memory-history-content">
            <p className="memory-settings-note">
              {t('memory.batchRule', { turns: MEMORY_LIMITS.batchSources })}
            </p>
            {overview?.usage.slice(0, 7).map((day) => (
              <p key={day.day} className="memory-settings-note">
                {t('memory.usage', {
                  count: day.reservedCalls,
                  day: day.day,
                  calls: day.reservedCalls,
                  known: day.knownTokens,
                  unknown: day.unknownAttempts,
                })}
              </p>
            ))}
            {!!overview?.skipped.length && (
              <p className="memory-settings-note">
                {t('memory.skipped', { count: overview.skipped.reduce((n, s) => n + s.count, 0) })}
              </p>
            )}
            {!overview?.jobs.length && (
              <p className="memory-settings-note">{t('memory.noHistory')}</p>
            )}
            {overview?.jobs.map((job) => (
              <div className="command-setting-row memory-settings-row" key={job.jobId}>
                <div>
                  <h3>{scopeLabels.get(job.bucketId) ?? t(`memory.${job.kind}`)}</h3>
                  <p>
                    {t(`memory.status.${job.state}`)} · {new Date(job.updatedAt).toLocaleString()}
                  </p>
                  {job.errorCode === 'memory-window-unknown' && <p>{t('memory.windowUnknown')}</p>}
                </div>
                <div className="memory-settings-actions">
                  {['failed', 'unknown'].includes(job.state) && (
                    <Button variant="outline" disabled={pending} onClick={() => onRetry(job)}>
                      {t('memory.retry')}
                    </Button>
                  )}
                  {['queued', 'blocked_connection', 'failed', 'unknown'].includes(job.state) && (
                    <Button variant="outline" disabled={pending} onClick={() => onDismiss(job)}>
                      {t('memory.dismiss')}
                    </Button>
                  )}
                </div>
              </div>
            ))}
            {overview?.nextCursor != null && (
              <Button variant="outline" disabled={pending} onClick={onMore}>
                {t('memory.more')}
              </Button>
            )}
          </div>
        </details>
      </div>
    </MemorySettingsSection>
  );
}
