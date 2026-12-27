import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { ArrowRight, CalendarClock, ClockPlus, Plus, RefreshCw } from 'lucide-react';
import type { Automation } from '../../../../shared/contracts/automations.ts';
import { BLANK_CHARACTER_ID } from '../../../../shared/contracts/character-library';
import { AUTOMATION_CREATE_LIMIT } from '../../../../shared/contracts/automations.ts';
import { Button } from '../../components/ui/button';
import {
  describeAutomationCardSchedule,
  formatAutomationCardNextRun,
  hasAutomationFailureState,
  hasAutomationRetryQueueState,
  formatDateTime,
} from './automation-format';
import type { AutomationDraft } from './automation-edit';

type StatusFilter = 'all' | 'active' | 'paused' | 'failed' | 'completed';

const FILTERS: StatusFilter[] = ['all', 'active', 'paused', 'failed', 'completed'];

/** 预设模板：空列表时的创建导向；点模板直接进入预填的编辑表单。 */
function useTemplates(): { key: string; draft: AutomationDraft }[] {
  const { t } = useTranslation('shell');
  return useMemo<{ key: string; draft: AutomationDraft }[]>(
    () => [
      {
        key: 'standup',
        draft: {
          title: t('chat.automations.template.standup.title'),
          prompt: t('chat.automations.template.standup.prompt'),
          frequency: 'weekdays',
          hour: 9,
          minute: 0,
        },
      },
      {
        key: 'weekly',
        draft: {
          title: t('chat.automations.template.weekly.title'),
          prompt: t('chat.automations.template.weekly.prompt'),
          frequency: 'weekly',
          hour: 18,
          minute: 0,
          weekdays: [5],
        },
      },
      {
        key: 'water',
        draft: {
          title: t('chat.automations.template.water.title'),
          prompt: t('chat.automations.template.water.prompt'),
          frequency: 'custom',
          customUnit: 'minute',
          customInterval: 20,
        },
      },
    ],
    [t],
  );
}

function statusKind(automation: Automation): Exclude<StatusFilter, 'all'> {
  // 退避中的任务（active + failed_to_dispatch）与终态失败同桶：失败过滤器里
  // 也能看到正在重试的任务，状态图标与桶一致。
  if (
    automation.lifecycleStatus === 'failed' ||
    (automation.lifecycleStatus === 'active' && automation.dispatchStatus === 'failed_to_dispatch')
  )
    return 'failed';
  return automation.lifecycleStatus;
}

export function AutomationList({
  items,
  error,
  now,
  groupNames,
  onRefresh,
  onOpen,
  onCreate,
}: {
  items: Automation[] | null;
  error: string | null;
  now: number;
  groupNames: ReadonlyMap<string, string>;
  onRefresh(): void;
  onOpen(automationId: string): void;
  onCreate(draft?: AutomationDraft): void;
}) {
  const { t } = useTranslation('shell');
  const [filter, setFilter] = useState<StatusFilter>('all');
  const templates = useTemplates();
  const visible = (items ?? []).filter((item) => filter === 'all' || statusKind(item) === filter);
  const reachedLimit = (items?.length ?? 0) >= AUTOMATION_CREATE_LIMIT;
  return (
    <div className="automations-page" aria-busy={items == null && !error}>
      <div className="automations-content">
        <header className="automations-header">
          <div>
            <h1>{t('chat.automations.title')}</h1>
            <p className="automations-subtitle">{t('chat.automations.subtitle')}</p>
          </div>
          <div className="automations-header-actions">
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={onRefresh}
              aria-label={t('chat.automations.refresh')}
              title={t('chat.automations.refresh')}
            >
              <RefreshCw />
            </Button>
            <Button
              disabled={reachedLimit}
              onClick={() => onCreate()}
              title={reachedLimit ? t('chat.automations.limitReached') : undefined}
            >
              <Plus />
              {t('chat.automations.create')}
            </Button>
          </div>
        </header>
        {items && (
          <div className="automations-summary">
            <span>
              {t('chat.automations.count', { count: items.length })}
              <span className="automations-summary-active">
                {t('chat.automations.enabledCount', {
                  count: items.filter((item) => item.lifecycleStatus === 'active').length,
                })}
              </span>
            </span>
            <span>{t('chat.automations.independentSession')}</span>
          </div>
        )}
        {error && (
          <div className="automations-action-error" role="alert">
            {t(items ? 'chat.automations.refreshFailed' : 'chat.automations.loadFailed')}
            <Button variant="ghost" size="sm" onClick={onRefresh}>
              {t('chat.automations.retry')}
            </Button>
          </div>
        )}
        {items == null && !error && (
          <p className="automations-empty" role="status">
            {t('chat.automations.loading')}
          </p>
        )}
        {items?.length === 0 && (
          <section className="automations-empty-state">
            <ScrapbookIcon name="schedule" fallback={ClockPlus} aria-hidden="true" />
            <h2>{t('chat.automations.emptyTitle')}</h2>
            <p>{t('chat.automations.emptyDescription')}</p>
            <Button onClick={() => onCreate()}>
              <Plus />
              {t('chat.automations.createFirst')}
            </Button>
          </section>
        )}
        {items != null && items.length > 0 && (
          <>
            <div
              className="automations-filter"
              role="group"
              aria-label={t('chat.automations.filterLabel')}
            >
              {FILTERS.map((value) => (
                <button
                  className="automations-filter-item"
                  type="button"
                  key={value}
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                >
                  {t(`chat.automations.status.${value}`)}
                </button>
              ))}
            </div>
            {visible.length === 0 && (
              <p className="automations-empty">{t('chat.automations.filterEmpty')}</p>
            )}
            <div className="automations-list">
              {visible.map((automation) => {
                const kind = statusKind(automation);
                const failed = hasAutomationFailureState(automation);
                const nextRun =
                  kind === 'active' && !failed
                    ? formatAutomationCardNextRun(automation.nextRunAt, now, t)
                    : null;
                return (
                  <button
                    className="automations-task"
                    type="button"
                    key={automation.automationId}
                    data-status={kind}
                    onClick={() => onOpen(automation.automationId)}
                  >
                    <span className="automations-task-body">
                      <span className="automations-task-heading">
                        <span className="automations-task-title">{automation.title}</span>
                        <span className={`automations-status automations-status-${kind}`}>
                          {t(`chat.automations.lifecycle.${kind}`)}
                        </span>
                      </span>
                      <span className="automations-task-prompt">{automation.prompt}</span>
                      <span className="automations-task-meta">
                        <CalendarClock aria-hidden="true" />
                        {automation.groupRoomId && (
                          <span>
                            {groupNames.get(automation.groupRoomId) ??
                              t('chat.team.groupChat.scheduleGroupUnavailable')}{' '}
                            ·{' '}
                          </span>
                        )}
                        {automation.ownerCharacterId && (
                          <span>
                            {automation.ownerCharacterId === BLANK_CHARACTER_ID
                              ? t('chat.assistantPage.title')
                              : (automation.ownerName ?? automation.ownerCharacterId)}{' '}
                            ·{' '}
                          </span>
                        )}
                        {describeAutomationCardSchedule(automation, t)}
                      </span>
                    </span>
                    <span className="automations-task-next">
                      {nextRun && (
                        <>
                          <span>{t('chat.automations.nextExecution')}</span>
                          <strong
                            title={
                              automation.nextRunAt == null
                                ? undefined
                                : formatDateTime(automation.nextRunAt)
                            }
                          >
                            {nextRun}
                          </strong>
                        </>
                      )}
                      {kind === 'paused' && <span>{t('chat.automations.pausedHint')}</span>}
                      {automation.lifecycleStatus === 'active' &&
                        hasAutomationRetryQueueState(automation) && (
                          <span className="automations-action-error">
                            {t('chat.automations.retryScheduled', {
                              when: formatDateTime(automation.retryAt!),
                            })}
                          </span>
                        )}
                      <span className="automations-manage">
                        {t('chat.automations.manage')}
                        <ArrowRight aria-hidden="true" />
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </>
        )}
        {items != null && (
          <section className="automations-templates" aria-label={t('chat.automations.templates')}>
            <div className="automations-section-heading">
              <h2>{t('chat.automations.fromTemplate')}</h2>
              <p>{t('chat.automations.templateHint')}</p>
            </div>
            <div className="automations-template-grid">
              {templates.map((template) => (
                <button
                  className="automations-template-card"
                  type="button"
                  key={template.key}
                  disabled={reachedLimit}
                  title={reachedLimit ? t('chat.automations.limitReached') : undefined}
                  onClick={() => onCreate(template.draft)}
                >
                  <ScrapbookIcon name="schedule" fallback={CalendarClock} aria-hidden="true" />
                  <span className="automations-template-title">{template.draft.title}</span>
                  <span className="automations-template-prompt">{template.draft.prompt}</span>
                  <span className="automations-template-schedule">
                    {template.draft.frequency === 'custom'
                      ? t('chat.automations.schedule.customMinutes', {
                          interval: String(template.draft.customInterval ?? 20),
                        })
                      : template.draft.frequency === 'weekdays'
                        ? t('chat.automations.schedule.weekdays', { time: '09:00' })
                        : t('chat.automations.schedule.weekly', {
                            days: t('chat.automations.weekday.5' as never),
                            time: '18:00',
                          })}
                  </span>
                </button>
              ))}
            </div>
            <p className="automations-template-footer">
              {t(reachedLimit ? 'chat.automations.limitReached' : 'chat.automations.chatHint')}
            </p>
          </section>
        )}
      </div>
    </div>
  );
}
