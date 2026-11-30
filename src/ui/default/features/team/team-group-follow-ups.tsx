import { useEffect, useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { Automation } from '../../../../shared/contracts/automations';
import type { TeamGroupDepartment } from '../../../../shared/contracts/team-group';
import { useAutomations } from '../automations/use-automations';
import { TeamAvatar, type TeamPerson } from './team-conversations';
import { TeamFollowUpList } from './team-follow-up-list';

export function TeamGroupFollowUps({
  department,
  companyMembers,
  services,
  onOpenAutomation,
}: {
  department: TeamGroupDepartment;
  companyMembers: TeamPerson[];
  services: DesktopApi;
  onOpenAutomation: (id: string) => void;
}) {
  const { t, i18n } = useTranslation('shell');
  const heading = useId();
  const { items, error, refresh } = useAutomations(services, true);
  const roomId = department.id;
  useEffect(
    () =>
      services.onTeamGroupChanged((change) => {
        if (change.roomId === roomId && (change.plans || change.departments)) void refresh();
      }),
    [services, roomId, refresh],
  );
  const plans = items?.filter(
    (item) =>
      item.groupRoomId === roomId &&
      (item.lifecycleStatus === 'active' || item.lifecycleStatus === 'paused'),
  );
  const people = new Map(companyMembers.map((member) => [member.id, member]));
  const names = new Intl.ListFormat(i18n.language);
  const audiencePeople = (plan: Automation) =>
    (plan.groupAudience?.kind === 'everyone'
      ? department.memberIds
      : (plan.groupAudience?.memberIds ?? [])
    ).flatMap((id) => {
      const person = people.get(id);
      return person ? [person] : [];
    });
  function describeAudience(plan: Automation) {
    const owner =
      (plan.ownerCharacterId ? people.get(plan.ownerCharacterId)?.name : undefined) ??
      plan.ownerName ??
      t('chat.team.badgeMember');
    const audience = plan.groupAudience;
    if (
      audience?.kind === 'members' &&
      audience.memberIds.length === 1 &&
      audience.memberIds[0] === plan.ownerCharacterId
    )
      return owner;
    const participants =
      audience?.kind === 'everyone'
        ? t('chat.team.groupChat.everyone')
        : names.format(audiencePeople(plan).map(({ name }) => name));
    return [
      t('chat.team.groupChat.scheduleStartedBy', { name: owner }),
      participants && t('chat.team.groupChat.scheduleParticipate', { names: participants }),
    ]
      .filter(Boolean)
      .join(' · ');
  }

  return (
    <section className="team-follow-ups" aria-labelledby={heading}>
      <div className="team-follow-ups-heading">
        <h2 id={heading}>{t('chat.team.followUps')}</h2>
      </div>
      {error && (
        <button type="button" onClick={() => void refresh()}>
          {t('chat.automations.loadFailed')} · {t('chat.team.retry')}
        </button>
      )}
      {!error && !plans && <small role="status">{t('chat.automations.loading')}</small>}
      {!error && plans?.length === 0 && <small>{t('chat.team.groupChat.noFollowUps')}</small>}
      {!!plans?.length && (
        <TeamFollowUpList
          plans={plans}
          services={services}
          refresh={refresh}
          onOpenAutomation={onOpenAutomation}
          renderAvatar={(plan) => {
            const members = audiencePeople(plan);
            return (
              <TeamAvatar
                people={members}
                group={plan.groupAudience?.kind === 'everyone' || members.length !== 1}
              />
            );
          }}
          describeAudience={describeAudience}
        />
      )}
    </section>
  );
}
