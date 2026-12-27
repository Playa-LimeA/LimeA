import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { BLANK_CHARACTER_ID } from '../../../../shared/contracts/character-library';
import { useTeamCompany } from '../team/team-company-store';
import { useTeamMembers } from '../team/use-team-members';
import { canOpenReminderOwner } from '../team/team-desktop-reminder-state';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, CalendarClock, Pause, Pencil, Play, RotateCcw, Trash2 } from 'lucide-react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { Automation, AutomationRun } from '../../../../shared/contracts/automations.ts';
import { Button } from '../../components/ui/button';
import { AutomationRuns } from './automation-runs';
import {
  describeAutomationCardSchedule,
  formatDateTime,
  hasAutomationRetryQueueState,
} from './automation-format';

export function AutomationDetail({
  automation,
  services,
  active,
  error,
  onRefresh,
  onChanged,
  onBack,
  onEdit,
  onDeleted,
  onOpenOwner,
  onOpenGroupMessage,
  onOpenSession,
}: {
  automation: Automation;
  services: DesktopApi;
  active: boolean;
  error: string | null;
  onRefresh(): void;
  onChanged(automation: Automation): void;
  onBack(): void;
  onEdit(): void;
  onDeleted(): void;
  onOpenOwner: (id: string) => void;
  onOpenGroupMessage: (roomId: string, messageId: string) => void;
  onOpenSession(sessionId: string): void;
}) {
  const { t, i18n } = useTranslation('shell');
  const [busy, setBusy] = useState(false);
  const acting = useRef(false);
  const [feedback, setFeedback] = useState<{ text: string; failed: boolean } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0);
  const { company } = useTeamCompany();
  const groupRoomId = automation.groupRoomId;
  const group = company?.departments.find((department) => department.id === groupRoomId);
  const { members } = useTeamMembers(services, active && !!groupRoomId, company?.memberIds);
  const [workspace, setWorkspace] = useState<string | null>(null);
  const executionRoot = automation.projectBinding?.root;
  useEffect(() => {
    if (!active || !automation.workspaceId || executionRoot) return;
    let current = true;
    void services
      .getWorkspaces('work')
      .then((selection) => {
        const match = [selection.defaultWorkspace, ...selection.recent].find(
          (item) => item.workspaceId === automation.workspaceId,
        );
        if (current) setWorkspace(match?.root ?? null);
      })
      .catch(() => {
        if (current) setWorkspace(null);
      });
    return () => {
      current = false;
    };
  }, [services, active, automation.workspaceId, executionRoot]);
  async function openRun(run: AutomationRun) {
    if (groupRoomId) {
      if (group && run.groupMessageId) onOpenGroupMessage(groupRoomId, run.groupMessageId);
      else setFeedback({ failed: true, text: t('chat.team.groupChat.scheduleGroupUnavailable') });
      return;
    }
    const { sessionId } = run;
    if (!sessionId) return;
    const owner = automation.ownerCharacterId;
    if (!owner) return onOpenSession(sessionId);
    try {
      const [chats, cards] = await Promise.all([
        services.listTeamDirectChats(),
        services.characterLibrary({ type: 'list' }),
      ]);
      if (company === undefined || !canOpenReminderOwner(owner, sessionId, company, chats, cards))
        throw new Error('owner unavailable');
      onOpenOwner(owner);
    } catch {
      setFeedback({ failed: true, text: t('chat.team.ownerUnavailable') });
    }
  }
  const act = async (action: () => Promise<void>) => {
    if (acting.current) return;
    acting.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      await action();
    } catch (cause) {
      setFeedback({
        text: cause instanceof Error ? cause.message : t('chat.automations.actionFailed'),
        failed: true,
      });
    } finally {
      acting.current = false;
      setBusy(false);
      setHistoryVersion((value) => value + 1);
    }
  };
  const lifecycle = automation.lifecycleStatus;
  const audience = automation.groupAudience;
  const audienceLabel =
    audience?.kind === 'everyone'
      ? t('chat.team.groupChat.everyone')
      : new Intl.ListFormat(i18n.language).format(
          (audience?.memberIds ?? []).flatMap((id) => {
            const member = members.find((person) => person.id === id);
            return member ? [member.name] : [];
          }),
        );
  const canToggle = lifecycle === 'active' || lifecycle === 'paused';
  const nextRun =
    lifecycle === 'active' && automation.nextRunAt != null
      ? formatDateTime(automation.nextRunAt)
      : lifecycle === 'active'
        ? t('chat.automations.noNextRun')
        : t(`chat.automations.lifecycle.${lifecycle}`);
  return (
    <div className="automations-page">
      <div className="automations-content automations-detail">
        <Button
          className="automations-back"
          disabled={busy}
          onClick={onBack}
          variant="ghost"
          size="sm"
        >
          <ArrowLeft />
          {t('chat.automations.back')}
        </Button>
        <header className="automations-header">
          <div>
            <div className="automations-detail-title">
              <h1>{automation.title}</h1>
              <span className={`automations-status automations-status-${lifecycle}`}>
                {t(`chat.automations.lifecycle.${lifecycle}`)}
              </span>
            </div>
            <p className="automations-subtitle">
              <CalendarClock />
              {describeAutomationCardSchedule(automation, t)}
            </p>
          </div>
        </header>
        <div className="automations-detail-actions">
          <Button disabled={busy} onClick={onEdit}>
            <Pencil />
            {t('chat.automations.editTask')}
          </Button>
          <Button
            disabled={busy || automation.dispatchStatus !== 'idle'}
            variant="outline"
            onClick={() =>
              void act(async () => {
                const result = await services.runAutomationNow(automation.automationId);
                setFeedback({
                  text: t(`chat.automations.runFeedback.${result}`),
                  failed: result === 'failed',
                });
                onRefresh();
              })
            }
          >
            <ScrapbookIcon name="play" fallback={Play} />
            {t('chat.automations.runNow')}
          </Button>
          {canToggle && (
            <Button
              disabled={busy}
              variant="ghost"
              onClick={() =>
                void act(async () => {
                  onChanged(
                    await services.updateAutomation(
                      automation.automationId,
                      lifecycle === 'paused' ? { resume: true } : { pause: true },
                    ),
                  );
                })
              }
            >
              {lifecycle === 'paused' ? (
                <ScrapbookIcon name="play" fallback={Play} />
              ) : (
                <ScrapbookIcon name="pause" fallback={Pause} />
              )}
              {t(
                lifecycle === 'paused'
                  ? 'chat.automations.resumePlan'
                  : 'chat.automations.pausePlan',
              )}
            </Button>
          )}
          {lifecycle === 'failed' && (
            <Button
              disabled={busy}
              variant="ghost"
              onClick={() =>
                void act(async () => {
                  onChanged(await services.restartAutomation(automation.automationId));
                })
              }
            >
              <RotateCcw />
              {t('chat.automations.restart')}
            </Button>
          )}
        </div>
        {feedback && (
          <p
            className={feedback.failed ? 'automations-action-error' : 'automations-feedback'}
            role={feedback.failed ? 'alert' : 'status'}
          >
            {feedback.text}
          </p>
        )}
        {error && (
          <div className="automations-action-error" role="alert">
            {t('chat.automations.refreshFailed')}
            <Button size="sm" variant="ghost" onClick={onRefresh}>
              {t('chat.automations.retry')}
            </Button>
          </div>
        )}
        {automation.lastError && (
          <div className="automations-failure" role="status">
            <h2>{t('chat.automations.lastError')}</h2>
            <p>{automation.lastError}</p>
            {lifecycle === 'active' && hasAutomationRetryQueueState(automation) && (
              <p>
                {t('chat.automations.retryScheduled', {
                  when: formatDateTime(automation.retryAt!),
                })}
              </p>
            )}
          </div>
        )}
        <dl className="automations-facts">
          <div>
            <dt>{t('chat.automations.nextExecution')}</dt>
            <dd>{nextRun}</dd>
          </div>
          {automation.ownerCharacterId ? (
            <div>
              <dt>
                {t(
                  groupRoomId ? 'chat.team.groupChat.scheduleInitiator' : 'chat.team.reminderOwner',
                )}
              </dt>
              <dd>
                {automation.ownerCharacterId === BLANK_CHARACTER_ID
                  ? t('chat.assistantPage.title')
                  : (automation.ownerName ?? automation.ownerCharacterId)}
              </dd>
            </div>
          ) : (
            <>
              <div>
                <dt>{t('chat.automations.form.workspace')}</dt>
                <dd>
                  {automation.workspaceId
                    ? (executionRoot ?? workspace ?? t('chat.automations.workspaceUnavailable'))
                    : t('chat.automations.workspace.default')}
                </dd>
              </div>
              <div>
                <dt>{t('chat.automations.form.permission')}</dt>
                <dd>{t(`chat.permission_${automation.permissionMode}`)}</dd>
              </div>
            </>
          )}
          {groupRoomId && (
            <>
              <div>
                <dt>{t('chat.team.groupChat.scheduleGroup')}</dt>
                <dd>{group?.name ?? t('chat.team.groupChat.scheduleGroupUnavailable')}</dd>
              </div>
              {audienceLabel && (
                <div>
                  <dt>{t('chat.team.groupChat.scheduleAudience')}</dt>
                  <dd>{audienceLabel}</dd>
                </div>
              )}
            </>
          )}
          <div>
            <dt>{t('chat.automations.executions')}</dt>
            <dd>{t('chat.automations.runCount', { count: automation.runCount })}</dd>
          </div>
        </dl>
        <section className="automations-section">
          <h2>{t('chat.automations.historyTitle')}</h2>
          <AutomationRuns
            services={services}
            scope={groupRoomId ? 'group' : automation.ownerCharacterId ? 'private' : 'work'}
            groupRoomId={groupRoomId}
            automationId={automation.automationId}
            active={active}
            refreshVersion={historyVersion}
            onOpenRun={(run) => void openRun(run)}
          />
        </section>
        <section className="automations-section">
          <h2>{t('chat.automations.instructions')}</h2>
          <p className="automations-instructions">{automation.prompt}</p>
        </section>
        <footer className="automations-detail-footer">
          <p>{t('chat.automations.pauseHint')}</p>
          {confirmDelete ? (
            <div className="automations-leave-banner" role="alert">
              <span>{t('chat.automations.deleteHint')}</span>
              <Button
                disabled={busy}
                variant="destructive"
                size="sm"
                onClick={() =>
                  void act(async () => {
                    await services.deleteAutomation(automation.automationId);
                    onDeleted();
                  })
                }
              >
                {t('chat.automations.deleteConfirm')}
              </Button>
              <Button
                disabled={busy}
                size="sm"
                variant="ghost"
                onClick={() => setConfirmDelete(false)}
              >
                {t('chat.automations.cancel')}
              </Button>
            </div>
          ) : (
            <Button
              disabled={busy}
              size="sm"
              variant="ghost"
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2 />
              {t('chat.automations.delete')}
            </Button>
          )}
        </footer>
      </div>
    </div>
  );
}
