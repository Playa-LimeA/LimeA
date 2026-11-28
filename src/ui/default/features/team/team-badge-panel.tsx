import { useEffect, useState } from 'react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import { useAutomations } from '../automations/use-automations';
import { describeAutomationCardSchedule, formatDateTime } from '../automations/automation-format';
import { ChevronRight, Clock3, SquareUserRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/button';
import { Switch } from '../../components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import { EmployeeBadge } from './employee-badge/EmployeeBadge';
import type { TeamPerson } from './team-conversations';
import type { TeamCompany } from './team-company-store';
import { TeamSkillLibrary } from './team-skill-library';

export function TeamBadgePanel({
  name,
  person,
  company,
  services,
  characterId,
  sessionId,
  onOpenAutomation,
  onSuggestReminder,
  settingsRef,
  tab,
  onTabChange,
}: {
  name: string;
  person: TeamPerson | undefined;
  company: TeamCompany | null;
  characterId: string;
  sessionId: string | undefined;
  services: DesktopApi;
  onOpenAutomation: (id: string) => void;
  onSuggestReminder: () => void;
  settingsRef: (element: HTMLDivElement | null) => void;
  tab: string;
  onTabChange: (tab: string) => void;
}) {
  const { t } = useTranslation('shell');
  const jobTitle =
    person && company
      ? person.id === company.assistantMemberId
        ? t('chat.assistantPage.title')
        : company.memberPositions[person.id]?.title || t('chat.team.badgeMember')
      : undefined;
  const { items, error, refresh } = useAutomations(services, true);
  const [saving, setSaving] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [showSuggestion, setShowSuggestion] = useState(true);
  useEffect(
    () =>
      services.onChatEvent((event) => {
        if (event.type === 'run-finished' || event.type === 'team-notice-started') void refresh();
      }),
    [services, refresh],
  );
  const plans = items?.filter(
    (item) =>
      item.ownerCharacterId === characterId &&
      (item.lifecycleStatus === 'active' || item.lifecycleStatus === 'paused'),
  );
  const suggest = !error && plans?.length === 0;
  async function toggle(id: string, enabled: boolean) {
    setSaving(id);
    setFailed(null);
    try {
      await services.updateAutomation(id, enabled ? { resume: true } : { pause: true });
    } catch {
      setFailed(id);
    } finally {
      await refresh();
      setSaving(null);
    }
  }

  return (
    <>
      <EmployeeBadge
        name={name}
        jobTitle={jobTitle}
        team={t('chat.modeGroup')}
        companyName={company?.name ?? 'LimeA'}
        companyImageSrc={company?.cover ?? undefined}
        portraitSrc={person?.cover ?? undefined}
        avatarSrc={person?.avatar ?? undefined}
        portraitFallback={person ? undefined : <SquareUserRound />}
      />
      <Tabs value={tab} onValueChange={onTabChange} className="team-badge-tabs">
        <TabsList aria-label={t('chat.team.badgePanelLabel')}>
          <TabsTrigger value="activity">{t('chat.team.activityTab')}</TabsTrigger>
          <TabsTrigger value="library">{t('chat.team.libraryTab')}</TabsTrigger>
          <TabsTrigger value="settings">{t('chat.team.chatSettings')}</TabsTrigger>
        </TabsList>
        <TabsContent value="activity">
          <section className="team-follow-ups" aria-labelledby="team-follow-ups-heading">
            <div className="team-follow-ups-heading">
              <h2 id="team-follow-ups-heading">
                {t(suggest ? 'chat.team.suggestions' : 'chat.team.followUps')}
              </h2>
              {suggest && (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="text-muted-foreground"
                  aria-expanded={showSuggestion}
                  aria-controls="team-suggest-reminder"
                  onClick={() => setShowSuggestion(!showSuggestion)}
                >
                  {t(showSuggestion ? 'chat.team.hideSuggestions' : 'chat.team.showSuggestions')}
                </Button>
              )}
            </div>
            {error && (
              <button type="button" onClick={() => void refresh()}>
                {t('chat.automations.loadFailed')} · {t('chat.team.retry')}
              </button>
            )}
            {!error && !plans && <small role="status">{t('chat.automations.loading')}</small>}
            {suggest && (
              <div id="team-suggest-reminder" hidden={!showSuggestion}>
                <Button
                  type="button"
                  variant="ghost"
                  className="team-suggest-reminder"
                  onClick={onSuggestReminder}
                >
                  <Clock3 aria-hidden="true" />
                  {t('chat.team.createReminder')}
                  <ChevronRight className="ms-auto" aria-hidden="true" />
                </Button>
              </div>
            )}
            {!!plans?.length && (
              <ul className="team-follow-up-list">
                {plans.map((plan) => (
                  <li key={plan.automationId}>
                    <Clock3 aria-hidden="true" />
                    <div>
                      <button type="button" onClick={() => onOpenAutomation(plan.automationId)}>
                        {plan.title}
                      </button>
                      <small>
                        {describeAutomationCardSchedule(plan, t)}
                        {plan.nextRunAt && plan.lifecycleStatus === 'active'
                          ? ' · ' + formatDateTime(plan.nextRunAt)
                          : ''}
                      </small>
                      {failed === plan.automationId && (
                        <small role="alert">{t('chat.automations.actionFailed')}</small>
                      )}
                    </div>
                    <Switch
                      aria-label={plan.title}
                      checked={plan.lifecycleStatus === 'active'}
                      disabled={saving !== null}
                      onCheckedChange={(enabled) => void toggle(plan.automationId, enabled)}
                    />
                  </li>
                ))}
              </ul>
            )}
          </section>
        </TabsContent>
        <TabsContent value="library">
          <TeamSkillLibrary services={services} characterId={characterId} sessionId={sessionId} />
        </TabsContent>
        <TabsContent value="settings">
          <div ref={settingsRef} />
        </TabsContent>
      </Tabs>
    </>
  );
}
