import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CalendarClock, ClockPlus, Pause, Pencil, Play, RotateCcw, Trash2 } from 'lucide-react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { Automation } from '../../../../shared/contracts/automations.ts';
import { AUTOMATION_CREATE_LIMIT } from '../../../../shared/contracts/automations.ts';
import { Button } from '../../components/ui/button';
import {
  describeAutomationCardSchedule,
  formatAutomationCardNextRun,
  hasAutomationFailureState,
  hasAutomationRetryQueueState,
  formatRelativeToNow,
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
  services,
  items,
  error,
  now,
  active,
  onRefresh,
  onEdit,
  onCreate,
}: {
  services: DesktopApi;
  items: Automation[] | null;
  error: string | null;
  now: number;
  active: boolean;
  onRefresh(): void;
  onEdit(automationId: string): void;
  onCreate(draft?: AutomationDraft): void;
}) {
  const { t } = useTranslation('shell');
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const templates = useTemplates();

  const visible = (items ?? []).filter((item) => filter === 'all' || statusKind(item) === filter);
  const reachedLimit = (items?.length ?? 0) >= AUTOMATION_CREATE_LIMIT;

  const runAction = async (automationId: string, action: () => Promise<unknown>) => {
    setBusyId(automationId);
    setActionError(null);
    try {
      await action();
      onRefresh();
    } catch {
      setActionError(t('chat.automations.actionFailed'));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="automations-page" aria-busy={items == null}>
      <header className="automations-header">
        <div className="automations-header-title">
          <ClockPlus aria-hidden="true" />
          <h1>{t('chat.automations.title')}</h1>
        </div>
        <div className="automations-header-actions">
          {items != null && (
            <span className="automations-count">
              {t('chat.automations.count', { count: items.length })}
            </span>
          )}
          <Button
            disabled={reachedLimit}
            onClick={() => onCreate()}
            title={reachedLimit ? t('chat.automations.limitReached') : undefined}
            size="sm"
          >
            {t('chat.automations.create')}
          </Button>
        </div>
      </header>

      {error != null && items == null ? (
        <p className="automations-empty">
          {t('chat.automations.loadFailed')}
          <Button onClick={() => onRefresh()} size="sm" variant="ghost">
            {t('chat.automations.retry')}
          </Button>
        </p>
      ) : items == null ? (
        <p className="automations-empty">{t('chat.automations.loading')}</p>
      ) : items.length === 0 ? (
        <section className="automations-templates" aria-label={t('chat.automations.templates')}>
          <p className="automations-templates-hint">{t('chat.automations.emptyHint')}</p>
          <div className="automations-template-grid">
            {templates.map((template) => (
              <button
                className="automations-template-card"
                key={template.key}
                onClick={() => onCreate(template.draft)}
                type="button"
              >
                <span className="automations-template-title">{template.draft.title}</span>
                <span className="automations-template-schedule">
                  <CalendarClock aria-hidden="true" />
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
                <span className="automations-template-prompt">{template.draft.prompt}</span>
              </button>
            ))}
            <button
              className="automations-template-card automations-template-blank"
              onClick={() => onCreate()}
              type="button"
            >
              <span className="automations-template-title">
                {t('chat.automations.blankCreate')}
              </span>
              <span className="automations-template-prompt">
                {t('chat.automations.blankCreateHint')}
              </span>
            </button>
          </div>
        </section>
      ) : (
        <>
          <div
            aria-label={t('chat.automations.filterLabel')}
            className="automations-filter"
            role="group"
          >
            {FILTERS.map((value) => (
              <button
                aria-pressed={filter === value}
                className={`automations-filter-item${filter === value ? ' is-active' : ''}`}
                key={value}
                onClick={() => setFilter(value)}
                type="button"
              >
                {t(`chat.automations.status.${value}`)}
              </button>
            ))}
          </div>
          {actionError != null && <p className="automations-action-error">{actionError}</p>}
          {visible.length === 0 ? (
            <p className="automations-empty">{t('chat.automations.filterEmpty')}</p>
          ) : (
            <div className="automations-grid">
              {visible.map((automation) => {
                const failed = hasAutomationFailureState(automation);
                const kind = statusKind(automation);
                const scheduleText = describeAutomationCardSchedule(automation, t);
                const nextRun =
                  kind === 'active' && !failed
                    ? formatAutomationCardNextRun(automation.nextRunAt, now, t)
                    : null;
                const busy = busyId === automation.automationId;
                const canToggle =
                  automation.lifecycleStatus === 'active' ||
                  automation.lifecycleStatus === 'paused';
                return (
                  <article
                    className={`automations-card${kind === 'completed' ? ' is-completed' : ''}${failed ? ' is-failed' : ''}`}
                    data-status={kind}
                    key={automation.automationId}
                    onClick={() => onEdit(automation.automationId)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        onEdit(automation.automationId);
                      }
                    }}
                    tabIndex={0}
                  >
                    <div className="automations-card-body">
                      <h2 className="automations-card-title">{automation.title}</h2>
                      <p className="automations-card-prompt">{automation.prompt}</p>
                      <div className="automations-card-meta">
                        <span
                          className={`automations-status automations-status-${kind}`}
                          data-failed={failed || undefined}
                        >
                          {t(`chat.automations.lifecycle.${kind}`)}
                        </span>
                        <span
                          className="automations-schedule"
                          data-dimmed={kind !== 'active' || undefined}
                        >
                          <CalendarClock aria-hidden="true" />
                          {nextRun
                            ? `${scheduleText} · ${t('chat.automations.nextRun', { when: nextRun })}`
                            : scheduleText}
                        </span>
                        {hasAutomationRetryQueueState(automation) && automation.retryAt != null && (
                          <span className="automations-retry">
                            {t('chat.automations.retryAt', {
                              when: formatRelativeToNow(automation.retryAt, now, t),
                            })}
                          </span>
                        )}
                        <span className="automations-runcount">
                          {t('chat.automations.runCount', { count: automation.runCount })}
                        </span>
                      </div>
                    </div>
                    <div
                      className="automations-card-actions"
                      onClick={(event) => event.stopPropagation()}
                      onKeyDown={(event) => event.stopPropagation()}
                    >
                      <Button
                        aria-label={t('chat.automations.runNow')}
                        disabled={busy || automation.dispatchStatus !== 'idle'}
                        onClick={() =>
                          void runAction(automation.automationId, () =>
                            services.runAutomationNow(automation.automationId),
                          )
                        }
                        size="icon-sm"
                        title={t('chat.automations.runNow')}
                        variant="ghost"
                      >
                        <Play />
                      </Button>
                      {automation.lifecycleStatus === 'failed' ? (
                        <Button
                          aria-label={t('chat.automations.restart')}
                          disabled={busy}
                          onClick={() =>
                            void runAction(automation.automationId, () =>
                              services.restartAutomation(automation.automationId),
                            )
                          }
                          size="icon-sm"
                          title={t('chat.automations.restart')}
                          variant="ghost"
                        >
                          <RotateCcw />
                        </Button>
                      ) : canToggle ? (
                        <Button
                          aria-label={t(
                            automation.lifecycleStatus === 'paused'
                              ? 'chat.automations.resume'
                              : 'chat.automations.pause',
                          )}
                          disabled={busy}
                          onClick={() =>
                            void runAction(automation.automationId, () =>
                              services.updateAutomation(automation.automationId, {
                                [automation.lifecycleStatus === 'paused' ? 'resume' : 'pause']:
                                  true,
                              }),
                            )
                          }
                          size="icon-sm"
                          title={t(
                            automation.lifecycleStatus === 'paused'
                              ? 'chat.automations.resume'
                              : 'chat.automations.pause',
                          )}
                          variant="ghost"
                        >
                          {automation.lifecycleStatus === 'paused' ? <Play /> : <Pause />}
                        </Button>
                      ) : null}
                      <Button
                        aria-label={t('chat.automations.edit')}
                        onClick={() => onEdit(automation.automationId)}
                        size="icon-sm"
                        title={t('chat.automations.edit')}
                        variant="ghost"
                      >
                        <Pencil />
                      </Button>
                      <Button
                        aria-label={t(
                          confirmDeleteId === automation.automationId
                            ? 'chat.automations.deleteConfirm'
                            : 'chat.automations.delete',
                        )}
                        className={
                          confirmDeleteId === automation.automationId
                            ? 'text-destructive'
                            : undefined
                        }
                        disabled={busy}
                        onClick={() => {
                          // 删除是级联不可逆操作：第一次点击只进入确认态，再点一次才执行。
                          if (confirmDeleteId !== automation.automationId) {
                            setConfirmDeleteId(automation.automationId);
                            return;
                          }
                          setConfirmDeleteId(null);
                          void runAction(automation.automationId, () =>
                            services.deleteAutomation(automation.automationId),
                          );
                        }}
                        size="icon-sm"
                        title={t(
                          confirmDeleteId === automation.automationId
                            ? 'chat.automations.deleteConfirm'
                            : 'chat.automations.delete',
                        )}
                        variant="ghost"
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}
      {active ? null : null}
    </div>
  );
}
