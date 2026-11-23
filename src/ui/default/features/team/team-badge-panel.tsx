import { SquareUserRound, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { EmployeeBadge } from './employee-badge/EmployeeBadge';
import type { TeamPerson } from './team-conversations';

export const teamBadgePanelId = 'team-employee-details';

export function TeamBadgePanel({
  name,
  person,
  onClose,
}: {
  name: string;
  person: TeamPerson | undefined;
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
        jobTitle={person ? t('chat.team.badgeMember') : undefined}
        team={t('chat.modeGroup')}
        companyName="LimeA"
        portraitSrc={person?.cover ?? undefined}
        avatarSrc={person?.avatar ?? undefined}
        portraitFallback={person ? undefined : <SquareUserRound />}
      />
    </aside>
  );
}
