import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Building2, Plus, Search, Star, UserRoundPlus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Group, Panel, Separator, usePanelRef } from 'react-resizable-panels';
import type { DesktopApi } from '../../../../shared/contracts/app';
import { BLANK_CHARACTER_ID } from '../../../../shared/contracts/character-library';
import type { ConversationMode } from '../../../../shared/conversation-modes';
import { characterAvatarUrl } from '../../components/character-avatar';
import { Button } from '../../components/ui/button';
import { SidebarActionToast, SidebarUserFooter } from '../chat/sidebar-user-footer';
import { UserProfileDialog } from '../chat/user-profile-dialog';
import { WorkspaceTitlebar } from '../chat/workspace-titlebar';
import { TeamBadgePanel, teamBadgePanelId, type TeamPreviewPlanId } from './team-badge-panel';
import { TeamCompanyForm } from './team-company-form';
import {
  inviteToCompany,
  readCompany,
  saveCompanyProfile,
  type CompanyProfile,
  type TeamCompany,
} from './team-company-store';
import {
  assistantId,
  privateId,
  TeamAvatar,
  TeamChat,
  TeamPicker,
  type TeamMessage,
  type TeamPerson,
  type TeamRoom,
} from './team-conversations';
import './team-workspace.css';

const avatarRailWidth = 72;

interface TeamWorkspaceProps {
  active: boolean;
  services: DesktopApi;
  nickname: string;
  avatarUrl: string | null;
  onNicknameChange: (nickname: string) => void;
  onAvatarChange: (avatarUrl: string | null) => void;
  onOpenSettings: () => void;
  onModeChange: (mode: ConversationMode) => void;
}

export function TeamWorkspace({
  active,
  services,
  nickname,
  avatarUrl,
  onNicknameChange,
  onAvatarChange,
  onOpenSettings,
  onModeChange,
}: TeamWorkspaceProps) {
  const { t, i18n } = useTranslation('shell');
  const [installed, setInstalled] = useState<TeamPerson[]>([]);
  const [company, setCompany] = useState<TeamCompany | null>();
  const [companyLoadError, setCompanyLoadError] = useState(false);
  const [companyRetry, setCompanyRetry] = useState(0);
  const [editingCompany, setEditingCompany] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [profileContainer, setProfileContainer] = useState<HTMLDivElement | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [retry, setRetry] = useState(0);
  const [rooms, setRooms] = useState<TeamRoom[]>([]);
  const [selected, setSelected] = useState(assistantId);
  const [badgeConversation, setBadgeConversation] = useState<string | null>(null);
  const [badgeOverlay, setBadgeOverlay] = useState(false);
  const [previewPlansByChat, setPreviewPlansByChat] = useState<
    Record<string, Partial<Record<TeamPreviewPlanId, boolean>>>
  >({});
  const sidebarRef = usePanelRef();
  const [initialSidebarWidth] = useState(() =>
    window.innerWidth <= 850 ? 190 : Math.min(300, Math.max(220, window.innerWidth * 0.18)),
  );
  const [collapsed, setCollapsed] = useState(false);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [picking, setPicking] = useState<'chat' | 'invite' | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [history, setHistory] = useState<Record<string, TeamMessage[]>>({});
  const search = useRef<HTMLInputElement>(null);
  const badgeTrigger = useRef<HTMLButtonElement>(null);
  const joined = new Set(company?.memberIds);
  const people = installed.filter((person) => joined.has(person.id));

  useEffect(() => {
    let current = true;
    setCompanyLoadError(false);
    void readCompany()
      .then((value) => {
        if (current) setCompany(value);
      })
      .catch(() => {
        if (current) setCompanyLoadError(true);
      });
    return () => {
      current = false;
    };
  }, [companyRetry]);

  async function saveProfile(profile: CompanyProfile) {
    const creating = !company;
    const saved = await saveCompanyProfile(profile, creating);
    setCompany(saved);
    setEditingCompany(false);
    if (creating) setPicking('invite');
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
    if (company)
      greetNewMembers(installed.filter((person) => company.memberIds.includes(person.id)));
  }, [company, installed]);

  useEffect(() => {
    if (!active) return;
    let current = true;
    setLoadState('loading');
    void services
      .characterLibrary({ type: 'list' })
      .then((cards) => {
        if (!current) return;
        const members = cards
          .filter((card) => card.characterId !== BLANK_CHARACTER_ID)
          .map((card) => ({
            id: card.characterId,
            name: card.name,
            avatar: characterAvatarUrl({ mode: 'custom', avatar: card.avatar }),
            cover: card.cover,
          }));
        setInstalled(members);
        setLoadState('ready');
      })
      .catch(() => {
        if (current) setLoadState('failed');
      });
    return () => {
      current = false;
    };
  }, [active, services, retry]);

  useEffect(() => {
    if (searching && active && !collapsed) search.current?.focus();
  }, [active, searching, collapsed]);

  const assistantName = t('chat.assistantPage.title');
  const groupNames = new Intl.ListFormat(i18n.language, { style: 'short', type: 'conjunction' });
  const conversations = [
    ...rooms.map((room) => ({
      ...room,
      group: true,
      name: groupNames.format(room.people.map((person) => person.name)),
      preview: history[room.id]?.at(-1)?.text ?? t('chat.team.group'),
      lastActivity: history[room.id]?.at(-1)?.at ?? room.createdAt,
    })),
    ...people.map((person) => {
      const id = privateId(person.id);
      const messages = history[id];
      return {
        id,
        name: person.name,
        people: [person],
        group: false,
        preview: messages?.findLast((message) => message.role === 'member')?.text ?? '',
        lastActivity: messages?.at(-1)?.at ?? 0,
      };
    }),
  ];
  const current = conversations.find((item) => item.id === selected);
  const id = current?.id ?? assistantId;
  const name = current?.name ?? assistantName;
  const group = current?.group ?? false;
  const showBadge = active && !group && badgeConversation === id;
  const title = (
    <>
      <TeamAvatar assistant={!current} people={current?.people ?? []} />
      <span className="team-title-text">{name}</span>
    </>
  );
  const normalized = query.trim().toLocaleLowerCase();
  const rows = conversations
    .filter(
      (item) =>
        item.name.toLocaleLowerCase().includes(normalized) ||
        item.preview.toLocaleLowerCase().includes(normalized),
    )
    .sort((a, b) => b.lastActivity - a.lastActivity);
  const draft = drafts[id] ?? '';
  const messages = history[id] ?? [];
  function selectConversation(next: string, isGroup = false) {
    setSelected(next);
    setBadgeConversation((open) => (open && !isGroup ? next : null));
  }
  function send() {
    const text = draft.trim();
    if (!text) return;
    const message: TeamMessage = { id: crypto.randomUUID(), role: 'user', text, at: Date.now() };
    setHistory((previous) => ({ ...previous, [id]: [...(previous[id] ?? []), message] }));
    setDrafts((previous) => ({ ...previous, [id]: '' }));
  }
  function start(selection: TeamPerson[]) {
    if (!selection.length) return;
    if (selection.length === 1) selectConversation(privateId(selection[0]!.id));
    else {
      const room = { id: 'room:' + crypto.randomUUID(), people: selection, createdAt: Date.now() };
      setRooms((previous) => [room, ...previous]);
      selectConversation(room.id, true);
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
        showSidebarToggle={!!company && !editingCompany}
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
          <div className="team-company-status" role="status">
            {companyLoadError ? (
              <>
                <p>{t('chat.team.companyLoadError')}</p>
                <Button variant="outline" onClick={() => setCompanyRetry((value) => value + 1)}>
                  {t('chat.team.retryCompany')}
                </Button>
              </>
            ) : (
              t('chat.team.loadingCompany')
            )}
          </div>
        </section>
      ) : !company || editingCompany ? (
        <TeamCompanyForm
          profile={company}
          onSave={saveProfile}
          onCancel={() => setEditingCompany(false)}
        />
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
                title={t('chat.team.editCompany')}
                aria-label={t('chat.team.editCompany')}
                onClick={() => setEditingCompany(true)}
              >
                <span className="team-company-mark">
                  {company.icon ? <img src={company.icon} alt="" /> : <Building2 />}
                </span>
                <span className="team-label">{company.name}</span>
              </button>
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
                  <Search />
                </button>
                <button
                  type="button"
                  aria-label={t('chat.team.newChat')}
                  title={t('chat.team.newChat')}
                  onClick={() => setPicking('chat')}
                >
                  <Plus />
                </button>
              </div>
            </div>
            {searching && !collapsed && (
              <div className="team-search">
                <Search aria-hidden="true" />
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
            <button
              type="button"
              className="team-pinned"
              title={assistantName}
              aria-label={assistantName}
              aria-pressed={id === assistantId}
              onClick={() => selectConversation(assistantId)}
            >
              <span className="team-pin-picture">
                <TeamAvatar people={[]} assistant />
                <Star className="team-star" aria-hidden="true" />
              </span>
              <span className="team-label">{assistantName}</span>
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
                  <TeamAvatar people={item.people} />
                  <span className="team-label team-row-text">
                    <strong>{item.name}</strong>
                    <small>{item.preview}</small>
                  </span>
                </button>
              ))}
              {loadState === 'failed' && (
                <button
                  className="team-note-button"
                  type="button"
                  title={t('chat.team.retry')}
                  onClick={() => setRetry((value) => value + 1)}
                >
                  {t('chat.team.retry')}
                </button>
              )}
              {loadState === 'ready' && !rows.length && !collapsed && (
                <p className="team-list-note">
                  {t(normalized ? 'chat.team.noMatches' : 'chat.team.noMembers')}
                </p>
              )}
            </nav>
            <button
              className="team-company-invite"
              type="button"
              title={t('chat.team.inviteEmployees')}
              aria-label={t('chat.team.inviteEmployees')}
              onClick={() => setPicking('invite')}
            >
              <UserRoundPlus aria-hidden="true" />
              <span className="team-label">{t('chat.team.inviteEmployees')}</span>
            </button>
            <SidebarUserFooter
              nickname={nickname}
              avatarUrl={avatarUrl}
              onOpenProfile={() => setProfileOpen(true)}
              onOpenSettings={onOpenSettings}
              onQuit={() => void services.quitApp().catch(() => undefined)}
            />
          </Panel>
          <Separator className="workspace-separator" aria-label={t('chat.team.resizeSidebar')} />
          <Panel
            className="team-content"
            minSize="55%"
            onResize={({ inPixels }) => {
              if (inPixels > 0) setBadgeOverlay(inPixels <= 660);
            }}
          >
            <Group orientation="horizontal" className="team-chat-split" data-overlay={badgeOverlay}>
              <Panel
                id="team-chat-slot"
                minSize={badgeOverlay ? '8%' : 300}
                style={{ overflow: 'visible' }}
              >
                <div className="team-conversation-layout">
                  <header className="team-header">
                    <h1 className="team-title">
                      {group ? (
                        <span className="team-title-pill">{title}</span>
                      ) : (
                        <button
                          type="button"
                          ref={badgeTrigger}
                          className="team-title-pill"
                          title={t('chat.team.badgePanelLabel')}
                          aria-expanded={showBadge}
                          aria-controls={showBadge ? teamBadgePanelId : undefined}
                          onClick={() => setBadgeConversation(showBadge ? null : id)}
                        >
                          {title}
                        </button>
                      )}
                    </h1>
                  </header>
                  <section className="team-main" aria-label={name}>
                    <TeamChat
                      key={id}
                      name={name}
                      assistant={!current}
                      group={group}
                      messages={messages}
                      draft={draft}
                      onDraft={(text) => setDrafts((previous) => ({ ...previous, [id]: text }))}
                      onSend={send}
                      hasMembers={people.length > 0}
                      onPick={() => setPicking(people.length ? 'chat' : 'invite')}
                    />
                  </section>
                </div>
              </Panel>
              {showBadge && (
                <>
                  <Separator
                    className="workspace-separator team-badge-separator"
                    aria-label={t('chat.team.resizeBadgePanel')}
                  />
                  <Panel
                    id="team-badge-slot"
                    minSize={240}
                    maxSize={680}
                    defaultSize={badgeOverlay ? 380 : 420}
                    groupResizeBehavior="preserve-pixel-size"
                    style={{ overflow: 'visible' }}
                  >
                    <TeamBadgePanel
                      company={company}
                      name={name}
                      person={current?.people[0]}
                      planSettings={previewPlansByChat[id] ?? {}}
                      onPlanChange={(plan, checked) =>
                        setPreviewPlansByChat((previous) => ({
                          ...previous,
                          [id]: { ...previous[id], [plan]: checked },
                        }))
                      }
                      onClose={() => {
                        setBadgeConversation(null);
                        badgeTrigger.current?.focus();
                      }}
                    />
                  </Panel>
                </>
              )}
            </Group>
          </Panel>
        </Group>
      )}
      {active && company && !editingCompany && <SidebarActionToast />}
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
          people={
            picking === 'invite' ? installed.filter((person) => !joined.has(person.id)) : people
          }
          emptyLibrary={!installed.length}
          loadState={loadState}
          onRetry={() => setRetry((value) => value + 1)}
          onClose={() => setPicking(null)}
          onInvite={() => setPicking('invite')}
          onStart={
            picking === 'chat'
              ? start
              : async (selection) => {
                  setCompany(await inviteToCompany(selection.map((person) => person.id)));
                  setPicking(null);
                }
          }
        />
      )}
    </main>
  );
}
