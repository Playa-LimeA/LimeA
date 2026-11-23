import { Clock3, FolderOpen, SquareUserRound, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Switch } from '../../components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import { EmployeeBadge } from './employee-badge/EmployeeBadge';
import type { TeamPerson } from './team-conversations';
import type { CompanyProfile } from './team-company-store';

export const teamBadgePanelId = 'team-employee-details';
const previewPlans = [
  { id: 'bilibiliMorningReport', time: '8:00' },
  { id: 'bilibiliAfternoonCheck', time: '13:00' },
] as const;
export type TeamPreviewPlanId = (typeof previewPlans)[number]['id'];

export function TeamBadgePanel({
  name,
  person,
  company,
  planSettings,
  onPlanChange,
  onClose,
}: {
  name: string;
  person: TeamPerson | undefined;
  company: CompanyProfile;
  planSettings: Partial<Record<TeamPreviewPlanId, boolean>>;
  onPlanChange: (plan: TeamPreviewPlanId, checked: boolean) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('shell');
  const closeLabel = t('chat.team.closeBadge');

  return (
    <aside
      id={teamBadgePanelId}
      aria-label={t('chat.team.badgePanelLabel')}
      className="team-badge-panel"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        onClose();
      }}
    >
      <button
        className="team-badge-close"
        type="button"
        aria-label={closeLabel}
        title={closeLabel}
        onClick={onClose}
      >
        <X aria-hidden="true" />
      </button>
      <EmployeeBadge
        name={name}
        jobTitle={
          person
            ? t(
                person.id === company.assistantMemberId
                  ? 'chat.assistantPage.title'
                  : 'chat.team.badgeMember',
              )
            : undefined
        }
        team={t('chat.modeGroup')}
        companyName={company.name}
        companyImageSrc={company.cover ?? undefined}
        portraitSrc={person?.cover ?? undefined}
        avatarSrc={person?.avatar ?? undefined}
        portraitFallback={person ? undefined : <SquareUserRound />}
      />
      <Tabs defaultValue="activity" className="team-badge-tabs">
        <TabsList aria-label={t('chat.team.badgePanelLabel')}>
          <TabsTrigger value="activity">{t('chat.team.activityTab')}</TabsTrigger>
          <TabsTrigger value="library">{t('chat.team.libraryTab')}</TabsTrigger>
        </TabsList>
        <TabsContent value="activity">
          <section className="team-follow-ups" aria-labelledby="team-follow-ups-heading">
            <div className="team-follow-ups-heading">
              <h2 id="team-follow-ups-heading">{t('chat.team.followUps')}</h2>
              <small>{t('chat.team.samplePlans')}</small>
            </div>
            <ul className="team-follow-up-list">
              {previewPlans.map(({ id, time }) => (
                <li key={id}>
                  <Clock3 aria-hidden="true" />
                  <div>
                    <label htmlFor={`team-plan-${id}`}>{t(`chat.team.${id}`)}</label>
                    <small id={`team-time-${id}`}>{t('chat.team.dailyAround', { time })}</small>
                  </div>
                  <Switch
                    id={`team-plan-${id}`}
                    aria-describedby={`team-time-${id}`}
                    checked={planSettings[id] ?? true}
                    onCheckedChange={(checked) => onPlanChange(id, checked)}
                  />
                </li>
              ))}
            </ul>
          </section>
        </TabsContent>
        <TabsContent value="library">
          <p className="team-library-empty">
            <FolderOpen aria-hidden="true" />
            {t('chat.team.emptyLibrary')}
          </p>
        </TabsContent>
      </Tabs>
    </aside>
  );
}
