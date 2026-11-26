import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import { BLANK_CHARACTER_ID } from '../../../../shared/contracts/character-library';
import { TeamCompanyLoading } from './team-company-form';
import { useTeamCompany } from './team-company-store';
import { TeamAvatar } from './team-conversations';
import { useTeamModelPicker } from './use-team-model-picker';
import { TeamDirectChat, TeamModelLoading } from './team-direct-chat';
import { useComposerAttachments } from '../chat/use-composer-attachments';
import { TeamDetailsPanel } from './team-details-panel';
import { useTeamDirectChats } from './use-team-direct-chats';
import { useTeamMembers } from './use-team-members';

export function WorkAssistantChat({
  services,
  active,
  nickname,
  onModelSettings,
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
  onOpenMember: (id: string) => void;
}) {
  const { t } = useTranslation('shell');
  const { company, failed } = useTeamCompany();
  const direct = useTeamDirectChats(services, active);
  const { members, loadState, reload } = useTeamMembers(
    services,
    active && !!company,
    company?.memberIds,
  );
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [openedAt] = useState(Date.now);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTarget, setSettingsTarget] = useState<HTMLDivElement | null>(null);
  const settingsId = useId();
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const member = members.find((person) => person.id === company?.assistantMemberId);
  const id = member?.id ?? BLANK_CHARACTER_ID;
  const attachments = useComposerAttachments(services, null, id);
  const models = useTeamModelPicker(
    services,
    active && company !== undefined && (!company?.assistantMemberId || loadState === 'ready'),
    id,
    onModelSettings,
  );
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
    <div className="team-assistant-settings-shell">
      <div className="team-assistant-settings-layout" data-settings-open={active && settingsOpen}>
        <div className="team-conversation-layout">
          <header className="team-header">
            <h1 className="team-title">
              <button
                type="button"
                className="team-title-pill"
                ref={settingsTrigger}
                aria-label={t('chat.team.chatSettings')}
                aria-expanded={settingsOpen}
                aria-controls={active && settingsOpen ? settingsId : undefined}
                onClick={() => setSettingsOpen(!settingsOpen)}
              >
                <TeamAvatar assistant={!member} people={member ? [member] : []} />
                {name}
              </button>
            </h1>
          </header>
          <section className="team-main" aria-label={t('chat.assistantPage.title')}>
            <TeamDirectChat
              attachments={attachments}
              onOpenAutomation={onOpenAutomation}
              onOpenWork={onOpenWork}
              picker={models.picker}
              settingsTarget={settingsOpen ? settingsTarget : null}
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
              onDraft={(text) => setDrafts((old) => ({ ...old, [id]: text }))}
              onAccepted={(text) => {
                setDrafts((old) => (old[id] === text ? { ...old, [id]: '' } : old));
              }}
              directoryLoading={direct.loading}
              directoryFailed={direct.loadError}
              refresh={direct.refresh}
              hasMembers={members.length > 0}
            />
          </section>
        </div>
        {active && settingsOpen && (
          <div className="team-assistant-settings-panel">
            <TeamDetailsPanel
              id={settingsId}
              label={t('chat.team.chatSettings')}
              closeLabel={t('chat.team.closeChatSettings')}
              onClose={() => {
                setSettingsOpen(false);
                settingsTrigger.current?.focus();
              }}
            >
              <h2>{t('chat.team.chatSettings')}</h2>
              <div ref={setSettingsTarget} />
            </TeamDetailsPanel>
          </div>
        )}
      </div>
    </div>
  );
}
