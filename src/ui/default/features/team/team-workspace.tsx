import { useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  Building2,
  ContactRound,
  Plus,
  Search,
  Star,
  UserRoundPlus,
  UsersRound,
  X,
} from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { Group, Panel, Separator, usePanelRef } from 'react-resizable-panels';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { ConversationMode } from '../../../../shared/conversation-modes';
import { useTeamOfficePanels } from '../../../../plugins/renderer/use-team-office-panels';
import { SidebarActionToast, SidebarUserFooter } from '../chat/sidebar-user-footer';
import { UserProfileDialog } from '../chat/user-profile-dialog';
import { useComposerAttachments } from '../chat/use-composer-attachments';
import { WorkspaceTitlebar } from '../chat/workspace-titlebar';
import { TeamBadgePanel } from './team-badge-panel';
import { TeamDetailsPanel, teamDetailsPanelId } from './team-details-panel';
import { TeamOfficeSurface } from './team-office-surface';
import { TeamDepartmentPanel } from './team-department-panel';
import { TeamGroupChat } from './team-group-chat';
import { TeamCompanyForm, TeamCompanyLoading } from './team-company-form';
import { useTeamMembers } from './use-team-members';
import { BLANK_CHARACTER_ID } from '../../../../shared/contracts/character-library';
import { useTeamModelPicker } from './use-team-model-picker';
import { TeamDirectChat, TeamModelLoading } from './team-direct-chat';
import { useTeamDirectChats } from './use-team-direct-chats';
import { useTeamGroupChat } from './use-team-group-chat';
import {
  createCompanyDepartment,
  inviteToCompany,
  loadCompany,
  useTeamCompany,
  saveCompanyProfile,
  type CompanyProfile,
} from './team-company-store';
import {
  assistantId,
  privateId,
  TeamAvatar,
  TeamPicker,
  type TeamMessage,
  type TeamPerson,
} from './team-conversations';
import './team-workspace.css';

const avatarRailWidth = 72;
const defaultAssistantConversationId = privateId(BLANK_CHARACTER_ID);

interface TeamWorkspaceProps {
  onOpenAutomation: (id: string) => void;
  onOpenWork: (id: string) => void;
  active: boolean;
  selected: string;
  groupNavigation: { roomId: string; messageId: string } | null;
  onSelectConversation: (id: string) => void;
  services: DesktopApi;
  nickname: string;
  avatarUrl: string | null;
  onNicknameChange: (nickname: string) => void;
  onAvatarChange: (avatarUrl: string | null) => void;
  onOpenSettings: (page?: 'company' | 'models' | 'general') => void;
  onModeChange: (mode: ConversationMode) => void;
}

export function TeamWorkspace({
  onOpenAutomation,
  onOpenWork,
  active,
  selected,
  groupNavigation,
  onSelectConversation,
  services,
  nickname,
  avatarUrl,
  onNicknameChange,
  onAvatarChange,
  onOpenSettings,
  onModeChange,
}: TeamWorkspaceProps) {
  const { t } = useTranslation('shell');
  const { company, failed, departmentsFailed } = useTeamCompany();
  const showConversations =
    !!company || (company === null && selected === defaultAssistantConversationId);
  const direct = useTeamDirectChats(services, active && showConversations);
  const {
    members: people,
    candidates,
    emptyLibrary,
    loadState,
    reload,
    refreshMembers,
  } = useTeamMembers(services, active, company?.memberIds);
  const [profileOpen, setProfileOpen] = useState(false);
  const [profileContainer, setProfileContainer] = useState<HTMLDivElement | null>(null);
  const [detailsConversation, setDetailsConversation] = useState<string | null>(null);
  const [detailsOverlay, setDetailsOverlay] = useState(false);
  const officePanels = useTeamOfficePanels(services, active && !!company);
  const [office, setOffice] = useState<{ id: string; open: boolean } | null>(null);
  const officePanel = officePanels.find((panel) => panel.id === office?.id);
  const [officeSlot, setOfficeSlot] = useState<HTMLDivElement | null>(null);
  const officeTrigger = useRef<HTMLButtonElement>(null);
  const refreshOffice = useRef<(() => void) | null>(null);
  const sidebarRef = usePanelRef();
  const [initialSidebarWidth] = useState(() =>
    window.innerWidth <= 850 ? 190 : Math.min(300, Math.max(220, window.innerWidth * 0.18)),
  );
  const [collapsed, setCollapsed] = useState(false);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [picking, setPicking] = useState<'chat' | 'group' | 'invite' | null>(null);
  const addTrigger = useRef<HTMLButtonElement>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [history, setHistory] = useState<Record<string, TeamMessage[]>>({});
  const search = useRef<HTMLInputElement>(null);
  const detailsTrigger = useRef<HTMLButtonElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);

  async function createCompany(profile: CompanyProfile) {
    await saveCompanyProfile(profile, true);
    setPicking('invite');
  }

  const greetNewMembers = useEffectEvent((members: TeamPerson[]) => {
    const at = Date.now();
    const person = nickname.trim();
    setHistory((previous) => {
      const missing = members.filter((member) => !previous[privateId(member.id)]);
      if (!missing.length) return previous;
      const next = { ...previous };
      for (const member of missing) {
        const id = privateId(member.id);
        const text = t(person ? 'chat.team.welcomeNamed' : 'chat.team.welcome', {
          name: member.name,
          nickname: person,
        });
        next[id] = [{ id: `${id}:welcome`, role: 'member', text, at }];
      }
      return next;
    });
  });

  useEffect(() => {
    if (people.length) greetNewMembers(people);
  }, [people]);

  useEffect(() => {
    if (searching && active && !collapsed) search.current?.focus();
  }, [active, searching, collapsed]);

  const assistantName = t('chat.assistantPage.title');
  const assistant = people.find((person) => person.id === company?.assistantMemberId);
  const pinnedId = assistant ? privateId(assistant.id) : defaultAssistantConversationId;
  const pinnedLabel = assistant
    ? t('chat.team.namedAssistant', { name: assistant.name })
    : assistantName;
  const conversations = [
    ...(company?.departments ?? []).map((room) => ({
      id: room.id,
      department: room,
      group: true,
      name: room.name,
      people: people.filter((person) => room.memberIds.includes(person.id)),
      preview: room.lastMessage?.text ?? t('chat.team.group'),
      lastActivity: room.lastMessage?.createdAt ?? room.createdAt,
    })),
    ...people.map((person) => {
      const id = privateId(person.id);
      const messages = history[id];
      return {
        id,
        department: null,
        name: person.name,
        people: [person],
        group: false,
        preview: direct.summaries[person.id]?.lastReply || messages?.at(-1)?.text || '',
        lastActivity: direct.summaries[person.id]?.updatedAt ?? 0,
      };
    }),
  ];
  const selectedId = selected === assistantId ? pinnedId : selected;
  const current = conversations.find((item) => item.id === selectedId);
  const groupChat = useTeamGroupChat(services, active ? (current?.department?.id ?? null) : null);
  const groupPositions =
    current?.department && company
      ? Object.fromEntries(
          Object.entries(company.memberPositions).map(([memberId, position]) => [
            memberId,
            position.title,
          ]),
        )
      : {};
  const awaitingAssistant =
    !assistant &&
    !!company?.assistantMemberId &&
    loadState !== 'ready' &&
    (selected === assistantId || selected === privateId(company.assistantMemberId));
  const id = current?.id ?? defaultAssistantConversationId;
  const name = current?.name ?? assistantName;
  const group = current?.group ?? false;
  const characterId = current?.people[0]?.id ?? BLANK_CHARACTER_ID;
  const attachments = useComposerAttachments(services, null, characterId);
  const models = useTeamModelPicker(
    services,
    active && showConversations && !group && !awaitingAssistant,
    characterId,
    () => onOpenSettings('models'),
  );
  const [settingsTarget, setSettingsTarget] = useState<HTMLDivElement | null>(null);
  const [badgeTab, setBadgeTab] = useState('activity');
  const showOffice = !!(active && officePanel && office?.open);
  const showDetails = active && !showOffice && !awaitingAssistant && detailsConversation === id;
  const detailsLabel = t(group ? 'chat.team.departmentDetails' : 'chat.team.badgePanelLabel');
  useEffect(() => {
    if (!office || (active && officePanel)) return;
    if (active && office.open) setDetailsConversation(id);
    setOffice(null);
  }, [active, id, office, officePanel]);
  function openOffice(panelId: string) {
    setOffice({ id: panelId, open: true });
    setDetailsConversation(null);
  }
  function openDetails() {
    if (office) setOffice({ ...office, open: false });
    setDetailsConversation(id);
  }
  function closeRightPanel() {
    setOffice(null);
    setDetailsConversation(null);
    (showOffice ? officeTrigger : detailsTrigger).current?.focus();
  }
  async function openOfficeMember(memberId: string, isCurrent: () => boolean) {
    // Another window may have invited this member since the chat directory was loaded.
    if (!people.some((person) => person.id === memberId)) {
      const [latestCompany, cards] = await Promise.all([
        loadCompany({ preserveOnFailure: true }),
        refreshMembers(),
      ]);
      if (
        !latestCompany?.memberIds.includes(memberId) ||
        !cards?.some((card) => card.id === memberId)
      )
        return false;
    }
    if (!isCurrent()) return false;
    selectConversation(privateId(memberId));
    if (detailsOverlay && office) {
      setOffice({ ...office, open: false });
      requestAnimationFrame(() => (composerRef.current ?? detailsTrigger.current)?.focus());
    }
    return true;
  }
  const title = (
    <>
      <TeamAvatar assistant={!current} group={group} people={current?.people ?? []} />
      <span className="team-title-text">{name}</span>
    </>
  );
  const multipleOffices = officePanels.length > 1;
  const officeButton = (
    <button
      ref={officeTrigger}
      type="button"
      className="team-office-trigger"
      data-testid="team-office-trigger"
      data-office-open={showOffice}
      title={t('chat.team.office')}
      aria-label={t('chat.team.office')}
      aria-expanded={multipleOffices ? undefined : showOffice}
      aria-controls={!multipleOffices && showOffice ? teamDetailsPanelId : undefined}
      onClick={
        multipleOffices
          ? undefined
          : () =>
              showOffice ? closeRightPanel() : openOffice(officePanel?.id ?? officePanels[0]!.id)
      }
    >
      <Building2 aria-hidden="true" />
    </button>
  );
  const normalized = query.trim().toLocaleLowerCase();
  const rows = conversations
    .filter(
      (item) =>
        item.id !== pinnedId &&
        (item.name.toLocaleLowerCase().includes(normalized) ||
          item.preview.toLocaleLowerCase().includes(normalized)),
    )
    .sort((a, b) => b.lastActivity - a.lastActivity);
  const draft = drafts[id] ?? '';
  const messages = history[id] ?? [];
  const companyAction = t(company ? 'chat.team.editCompany' : 'chat.team.createCompany');
  function suggestReminder() {
    const prompt = t('chat.team.reminderDraft');
    setDrafts((previous) => {
      const text = previous[id] ?? '';
      if (text === prompt || text.endsWith('\n' + prompt)) return previous;
      const separator = text && !text.endsWith('\n') ? '\n' : '';
      return { ...previous, [id]: text + separator + prompt };
    });
    if (detailsOverlay) setDetailsConversation(null);
    const input = composerRef.current;
    if (input) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }
  function selectConversation(next: string, isGroup = false) {
    onSelectConversation(next);
    const nextId = next === assistantId ? pinnedId : next;
    setDetailsConversation(showDetails && group === isGroup ? nextId : null);
  }
  async function start(selection: TeamPerson[], departmentName: string) {
    if (!selection.length) return;
    if (selection.length === 1) selectConversation(privateId(selection[0]!.id));
    else {
      const id = await createCompanyDepartment(
        departmentName,
        selection.map((person) => person.id),
      );
      selectConversation(id, true);
    }
    setQuery('');
    setSearching(false);
    setPicking(null);
  }
  return (
    <main
      className="workspace-root team-root"
      data-conversation-mode="team"
      hidden={!active}
      inert={!active}
      style={active ? undefined : { display: 'none' }}
    >
      <WorkspaceTitlebar
        services={services}
        mode="group"
        showModes
        onModeChange={onModeChange}
        sidebarId="team-sidebar"
        showSidebarToggle={showConversations}
        sidebarCollapsed={collapsed}
        onToggleSidebar={() => {
          if (collapsed) sidebarRef.current?.expand();
          else sidebarRef.current?.collapse();
          setSearching(false);
          setQuery('');
        }}
      />
      {company === undefined ? (
        <section className="team-company-page">
          <TeamCompanyLoading failed={failed} />
        </section>
      ) : !showConversations ? (
        <TeamCompanyForm profile={null} onSave={createCompany} />
      ) : (
        <Group
          className="team-layout"
          elementRef={setProfileContainer}
          data-collapsed={collapsed}
          orientation="horizontal"
          style={{ width: 'auto', height: 'auto' }}
        >
          <Panel
            id="team-sidebar"
            className="team-sidebar"
            role="complementary"
            aria-label={t('chat.team.chats')}
            panelRef={sidebarRef}
            defaultSize={initialSidebarWidth}
            minSize={180}
            maxSize={440}
            groupResizeBehavior="preserve-pixel-size"
            collapsible
            collapsedSize={avatarRailWidth}
            onResize={({ inPixels }) => {
              if (!inPixels) return;
              const nextCollapsed = Math.round(inPixels) === avatarRailWidth;
              if (nextCollapsed === collapsed) return;
              setCollapsed(nextCollapsed);
              if (nextCollapsed) {
                setSearching(false);
                setQuery('');
              }
            }}
          >
            <div className="team-sidebar-heading">
              <button
                className="team-company-brand"
                type="button"
                title={companyAction}
                aria-label={companyAction}
                onClick={() => onOpenSettings('company')}
              >
                <span className="team-company-mark">
                  {company?.icon ? (
                    <img src={company.icon} alt="" />
                  ) : (
                    <ScrapbookIcon name="company" fallback={Building2} />
                  )}
                </span>
                <span className="team-label">{company?.name ?? companyAction}</span>
              </button>
              {company && (
                <div className="team-tools">
                  <button
                    type="button"
                    aria-label={t('chat.team.search')}
                    title={t('chat.team.search')}
                    aria-expanded={searching && !collapsed}
                    onClick={() => {
                      if (collapsed) sidebarRef.current?.expand();
                      setSearching(collapsed || !searching);
                      setQuery('');
                    }}
                  >
                    <ScrapbookIcon name="search-chat" fallback={Search} />
                  </button>
                  <DropdownMenu.Root modal={false}>
                    <DropdownMenu.Trigger asChild>
                      <button
                        ref={addTrigger}
                        type="button"
                        aria-label={t('chat.team.addMenu')}
                        title={t('chat.team.addMenu')}
                      >
                        <Plus aria-hidden="true" />
                      </button>
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal container={profileContainer}>
                      <DropdownMenu.Content
                        className="sidebar-menu-content"
                        align="end"
                        sideOffset={5}
                        collisionPadding={8}
                        onCloseAutoFocus={(event) => {
                          if (picking) event.preventDefault();
                        }}
                      >
                        <DropdownMenu.Item
                          className="sidebar-menu-item"
                          onSelect={() => setPicking('invite')}
                        >
                          <ScrapbookIcon
                            name="add-user"
                            fallback={UserRoundPlus}
                            aria-hidden="true"
                          />
                          {t('chat.team.inviteEmployees')}
                        </DropdownMenu.Item>
                        <DropdownMenu.Item className="sidebar-menu-item" disabled>
                          <ContactRound aria-hidden="true" />
                          {t('chat.team.createEmployee')}
                        </DropdownMenu.Item>
                        <DropdownMenu.Item
                          className="sidebar-menu-item"
                          disabled={departmentsFailed}
                          onSelect={() => setPicking('group')}
                        >
                          <ScrapbookIcon
                            name="characters"
                            fallback={UsersRound}
                            aria-hidden="true"
                          />
                          {t('chat.team.startGroup')}
                        </DropdownMenu.Item>
                      </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Root>
                </div>
              )}
            </div>
            {searching && !collapsed && (
              <div className="team-search">
                <ScrapbookIcon name="search-chat" fallback={Search} aria-hidden="true" />
                <input
                  ref={search}
                  value={query}
                  aria-label={t('chat.team.search')}
                  placeholder={t('chat.team.search')}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                      setSearching(false);
                      setQuery('');
                    }
                  }}
                />
                <button
                  type="button"
                  aria-label={t('chat.team.clear')}
                  onClick={() => {
                    setQuery('');
                    setSearching(false);
                  }}
                >
                  <X />
                </button>
              </div>
            )}
            {company && departmentsFailed && (
              <button
                type="button"
                className="team-note-button team-group-directory-error"
                onClick={() => void loadCompany({ preserveOnFailure: true })}
              >
                {t('chat.team.groupChat.retryDepartments')}
              </button>
            )}
            <button
              type="button"
              className="team-pinned"
              title={pinnedLabel}
              aria-label={pinnedLabel}
              aria-pressed={id === pinnedId}
              onClick={() => selectConversation(company && !assistant ? assistantId : pinnedId)}
            >
              <span className="team-pin-picture">
                <TeamAvatar people={assistant ? [assistant] : []} assistant={!assistant} />
                <Star className="team-star" aria-hidden="true" />
              </span>
              <span className="team-label">{assistant?.name ?? assistantName}</span>
            </button>
            <nav className="team-list" aria-label={t('chat.team.chats')}>
              {rows.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="team-row"
                  aria-label={item.name}
                  aria-pressed={id === item.id}
                  title={item.name}
                  onClick={() => selectConversation(item.id, item.group)}
                >
                  <TeamAvatar people={item.people} group={item.group} />
                  <span className="team-label team-row-text">
                    <strong>{item.name}</strong>
                    <small>{item.preview}</small>
                  </span>
                </button>
              ))}
              {company && loadState === 'failed' && (
                <button
                  className="team-note-button"
                  type="button"
                  title={t('chat.team.retry')}
                  onClick={reload}
                >
                  {t('chat.team.retry')}
                </button>
              )}
              {company && loadState === 'ready' && !rows.length && !collapsed && (
                <p className="team-list-note">
                  {t(
                    normalized
                      ? 'chat.team.noMatches'
                      : assistant
                        ? 'chat.team.noOtherMembers'
                        : 'chat.team.noMembers',
                  )}
                </p>
              )}
            </nav>
            <SidebarUserFooter
              services={services}
              nickname={nickname}
              avatarUrl={avatarUrl}
              onOpenProfile={() => setProfileOpen(true)}
              onOpenSettings={() => onOpenSettings()}
              onOpenGeneralSettings={() => onOpenSettings('general')}
              onQuit={() => void services.quitApp().catch(() => undefined)}
            />
          </Panel>
          <Separator className="workspace-separator" aria-label={t('chat.team.resizeSidebar')} />
          <Panel
            className="team-content"
            minSize="55%"
            onResize={({ inPixels }) => {
              if (inPixels > 0) setDetailsOverlay(inPixels <= 660);
            }}
          >
            <Group
              orientation="horizontal"
              className="team-chat-split"
              data-overlay={detailsOverlay}
            >
              <Panel
                id="team-chat-slot"
                minSize={detailsOverlay ? '8%' : 300}
                style={{ overflow: 'visible' }}
              >
                <div className="team-conversation-layout">
                  <header className="team-header">
                    <h1 className="team-title">
                      <button
                        type="button"
                        ref={detailsTrigger}
                        className="team-title-pill"
                        disabled={awaitingAssistant}
                        title={detailsLabel}
                        aria-expanded={showDetails}
                        aria-controls={showDetails ? teamDetailsPanelId : undefined}
                        onClick={showDetails ? closeRightPanel : openDetails}
                      >
                        {title}
                      </button>
                    </h1>
                    {multipleOffices ? (
                      <DropdownMenu.Root modal={false}>
                        <DropdownMenu.Trigger asChild>{officeButton}</DropdownMenu.Trigger>
                        <DropdownMenu.Portal>
                          <DropdownMenu.Content
                            className="sidebar-menu-content"
                            align="end"
                            sideOffset={5}
                            collisionPadding={8}
                          >
                            <DropdownMenu.RadioGroup
                              value={showOffice ? office?.id : ''}
                              onValueChange={openOffice}
                            >
                              {officePanels.map((panel) => (
                                <DropdownMenu.RadioItem
                                  key={panel.id}
                                  className="sidebar-menu-item"
                                  value={panel.id}
                                >
                                  {panel.name}
                                </DropdownMenu.RadioItem>
                              ))}
                            </DropdownMenu.RadioGroup>
                          </DropdownMenu.Content>
                        </DropdownMenu.Portal>
                      </DropdownMenu.Root>
                    ) : officePanels.length === 1 ? (
                      officeButton
                    ) : null}
                  </header>
                  <section className="team-main" aria-label={name}>
                    {awaitingAssistant ? (
                      <div className="team-company-status" role="status">
                        {loadState === 'failed' ? (
                          <button type="button" className="team-note-button" onClick={reload}>
                            {t('chat.team.retry')}
                          </button>
                        ) : (
                          t('chat.team.loading')
                        )}
                      </div>
                    ) : current?.department ? (
                      <TeamGroupChat
                        key={id}
                        services={services}
                        active={active}
                        department={current.department}
                        chat={groupChat}
                        people={people}
                        positions={groupPositions}
                        navigation={groupNavigation}
                        onOpenAutomation={onOpenAutomation}
                        onOpenModels={() => onOpenSettings('models')}
                      />
                    ) : models.failed || !models.picker ? (
                      <TeamModelLoading failed={models.failed} retry={models.retry} />
                    ) : (
                      <TeamDirectChat
                        attachments={attachments}
                        installGithubSkills={!!company}
                        composerRef={composerRef}
                        onOpenAutomation={onOpenAutomation}
                        onOpenWork={onOpenWork}
                        picker={models.picker}
                        settingsTarget={showDetails ? settingsTarget : null}
                        summary={direct.summaries[characterId]}
                        members={
                          assistant
                            ? people
                            : [
                                ...people,
                                {
                                  id: BLANK_CHARACTER_ID,
                                  name: assistantName,
                                  avatar: null,
                                  cover: null,
                                },
                              ]
                        }
                        onOpenMember={(memberId) => selectConversation(privateId(memberId))}
                        key={characterId}
                        characterId={characterId}
                        services={services}
                        active={active}
                        name={name}
                        assistant={!current}
                        welcome={messages}
                        draft={draft}
                        onDraft={(text) => setDrafts((previous) => ({ ...previous, [id]: text }))}
                        onAccepted={(text) => {
                          refreshOffice.current?.();
                          setDrafts((previous) =>
                            previous[id] === text ? { ...previous, [id]: '' } : previous,
                          );
                        }}
                        directoryLoading={direct.loading}
                        directoryFailed={direct.loadError}
                        refresh={direct.refresh}
                        hasMembers={people.length > 0}
                        {...(company && {
                          onPick: () => setPicking(people.length ? 'chat' : 'invite'),
                        })}
                      />
                    )}
                  </section>
                </div>
              </Panel>
              {(showDetails || showOffice) && (
                <>
                  <Separator
                    className="workspace-separator team-badge-separator"
                    aria-label={t(
                      showOffice
                        ? 'chat.team.resizeOffice'
                        : group
                          ? 'chat.team.resizeDepartmentPanel'
                          : 'chat.team.resizeBadgePanel',
                    )}
                  />
                  <Panel
                    id="team-badge-slot"
                    minSize={240}
                    maxSize={showOffice && !detailsOverlay ? 960 : 680}
                    defaultSize={detailsOverlay ? 380 : 420}
                    groupResizeBehavior="preserve-pixel-size"
                    style={{ overflow: 'visible' }}
                  >
                    <TeamDetailsPanel
                      label={showOffice ? t('chat.team.office') : detailsLabel}
                      closeLabel={t(
                        showOffice
                          ? 'chat.team.closeOffice'
                          : group
                            ? 'chat.team.closeDepartment'
                            : 'chat.team.closeBadge',
                      )}
                      onClose={closeRightPanel}
                    >
                      {showOffice ? (
                        <div
                          ref={setOfficeSlot}
                          data-testid="team-office-view"
                          data-office-scene={officePanel?.id === 'team.office.floor' || undefined}
                          data-office-inline-toolbar={officePanel?.inlineToolbar || undefined}
                          className="team-office-slot"
                        />
                      ) : current?.department ? (
                        <TeamDepartmentPanel
                          key={id}
                          department={current.department}
                          companyMembers={people}
                          loadState={loadState}
                          onRetry={reload}
                          positions={groupPositions}
                          replyMode={groupChat.room?.replyMode ?? current.department.replyMode}
                          replyModeDisabled={
                            !groupChat.room ||
                            groupChat.pending ||
                            groupChat.failed ||
                            groupChat.unconfirmed
                          }
                          replyModeError={groupChat.replyModeError}
                          onReplyMode={groupChat.setReplyMode}
                          services={services}
                          onOpenAutomation={onOpenAutomation}
                        />
                      ) : (
                        <TeamBadgePanel
                          onSuggestReminder={suggestReminder}
                          company={company}
                          name={name}
                          person={current?.people[0]}
                          key={characterId}
                          characterId={characterId}
                          sessionId={direct.summaries[characterId]?.sessionId}
                          services={services}
                          onOpenAutomation={onOpenAutomation}
                          settingsRef={setSettingsTarget}
                          tab={badgeTab}
                          onTabChange={setBadgeTab}
                        />
                      )}
                    </TeamDetailsPanel>
                  </Panel>
                </>
              )}
            </Group>
          </Panel>
        </Group>
      )}
      {active && company && officePanel && (
        <TeamOfficeSurface
          key={officePanel.resourceBase + officePanel.id}
          panel={officePanel}
          company={company}
          services={services}
          avatarUrl={avatarUrl}
          slot={showOffice ? officeSlot : null}
          refreshRef={refreshOffice}
          onNavigate={openOfficeMember}
        />
      )}
      {active && company && <SidebarActionToast />}
      <UserProfileDialog
        container={profileContainer}
        open={active && profileOpen}
        services={services}
        avatarUrl={avatarUrl}
        onAvatarChange={onAvatarChange}
        onOpenChange={setProfileOpen}
        onSaved={(profile) => onNicknameChange(profile.nickname)}
      />
      {active && company && picking && (
        <TeamPicker
          key={picking}
          purpose={picking}
          people={picking === 'invite' ? candidates : people}
          emptyLibrary={emptyLibrary}
          loadState={loadState}
          onRetry={reload}
          onClose={() => setPicking(null)}
          {...(picking !== 'chat' && { onRestoreFocus: () => addTrigger.current?.focus() })}
          onInvite={() => setPicking('invite')}
          onStart={
            picking !== 'invite'
              ? start
              : async (selection) => {
                  await inviteToCompany(selection.map((person) => person.id));
                  setPicking(null);
                }
          }
        />
      )}
    </main>
  );
}
