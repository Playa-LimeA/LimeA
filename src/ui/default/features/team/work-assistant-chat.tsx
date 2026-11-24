import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import { BLANK_CHARACTER_ID } from '../../../../shared/contracts/character-library';
import { TeamCompanyLoading } from './team-company-form';
import { useTeamCompany } from './team-company-store';
import { TeamAvatar } from './team-conversations';
import { useTeamModelPicker } from './use-team-model-picker';
import type { ModelSettingsView } from '../../../../shared/contracts/chat';
import { TeamDirectChat, TeamModelLoading } from './team-direct-chat';
import type { TeamWorkDraft } from './team-work-dispatch';
import { useTeamDirectChats } from './use-team-direct-chats';
import { useTeamMembers } from './use-team-members';

export function WorkAssistantChat({
  services,
  active,
  nickname,
  onModelSettings,
  onModelSelected,
  onOpenAutomation,
  onOpenMember,
  onOpenWork,
}: {
  onOpenAutomation: (id: string) => void;
  onOpenWork: (id: string) => void;
  services: DesktopApi;
  active: boolean;
  nickname: string;
  onModelSettings: () => void;
  onModelSelected: (settings: ModelSettingsView) => void;
  onOpenMember: (id: string) => void;
}) {
  const { t } = useTranslation('shell');
  const { company, failed } = useTeamCompany();
  const models = useTeamModelPicker(services, active, onModelSettings, onModelSelected);
  const direct = useTeamDirectChats(services, active);
  const { members, loadState, reload } = useTeamMembers(
    services,
    active && !!company,
    company?.memberIds,
  );
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [workDrafts, setWorkDrafts] = useState<Record<string, TeamWorkDraft | undefined>>({});
  const [openedAt] = useState(Date.now);
  if (company === undefined) return <TeamCompanyLoading failed={failed} />;
  if (company?.assistantMemberId && loadState !== 'ready') {
    return (
      <div className="team-company-status" role="status">
        {loadState === 'failed' ? (
          <button type="button" onClick={reload}>
            {t('chat.team.retry')}
          </button>
        ) : (
          t('chat.team.loading')
        )}
      </div>
    );
  }
  if (models.failed || !models.picker)
    return <TeamModelLoading failed={models.failed} retry={models.retry} />;
  const member = members.find((person) => person.id === company?.assistantMemberId);
  const id = member?.id ?? BLANK_CHARACTER_ID;
  const name = member?.name ?? t('chat.assistantPage.title');
  const welcome = member
    ? [
        {
          id: 'welcome',
          role: 'member' as const,
          at: openedAt,
          text: t(nickname.trim() ? 'chat.team.welcomeNamed' : 'chat.team.welcome', {
            name,
            nickname: nickname.trim(),
          }),
        },
      ]
    : [];
  return (
    <section className="team-main h-full" aria-label={t('chat.assistantPage.title')}>
      <header className="team-header">
        <h1 className="team-title team-title-pill">
          <TeamAvatar assistant={!member} people={member ? [member] : []} />
          {name}
        </h1>
      </header>
      <TeamDirectChat
        onOpenAutomation={onOpenAutomation}
        onOpenWork={onOpenWork}
        picker={models.picker}
        summary={direct.summaries[id]}
        members={
          member || !company
            ? members
            : [...members, { id: BLANK_CHARACTER_ID, name, avatar: null, cover: null }]
        }
        onOpenMember={onOpenMember}
        key={id}
        services={services}
        active={active}
        characterId={id}
        name={name}
        assistant={!member}
        welcome={welcome}
        draft={drafts[id] ?? ''}
        workDraft={workDrafts[id]}
        onWorkDraft={(work) => setWorkDrafts((old) => ({ ...old, [id]: work }))}
        onDraft={(text) => setDrafts((old) => ({ ...old, [id]: text }))}
        onAccepted={(text) => {
          setDrafts((old) => (old[id] === text ? { ...old, [id]: '' } : old));
          setWorkDrafts((old) => (old[id] === workDrafts[id] ? { ...old, [id]: undefined } : old));
        }}
        directoryLoading={direct.loading}
        directoryFailed={direct.loadError}
        refresh={direct.refresh}
        hasMembers={members.length > 0}
      />
    </section>
  );
}
