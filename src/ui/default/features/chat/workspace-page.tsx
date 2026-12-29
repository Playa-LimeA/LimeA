import {
  ComputerBar,
  ComputerChip,
  ComputerPicker,
  ComputerSettings,
  PickComputer,
  useComputer,
} from './computer/computer-ui';
import { useComposerAttachments } from './use-composer-attachments';
import { AttachmentServicesContext } from './composer-attachments';
import type { ConversationCommandReceipt } from '../../../../shared/contracts/conversation-commands';
import { useConversationCommands } from './use-conversation-commands';
import { ConversationCommandFeedback } from './conversation-command-feedback';
import { appendPluginPrompt, type PluginPromptDraft } from '../../../../shared/plugin-prompt';
import { composerMentions } from '../../../../shared/composer-mention';
import type { KnowledgeChatRequest } from '../knowledge/knowledge-chat';
import { McpSettingsPage } from '../settings/mcp-settings-page';
import { useCommandRuntime } from './use-command-runtime';
import { useTerminalStatus } from './status-panel/use-terminal-status';
import { useBrowserStatus } from './browser/use-browser-status';
import type { BrowserNavigation } from './browser/browser-status';
import { BrowserSettingsPage } from '../settings/browser-settings-page';
import { SubagentUiContext, type SubagentNavigation } from './subagent-context';
import { SubagentSettingsPage } from '../settings/subagent-settings-page';
import { useSubagents } from './subagents';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Group, Panel, Separator, useDefaultLayout, usePanelRef } from 'react-resizable-panels';
import { Citrus } from 'lucide-react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { MessageImageNavigation } from '../../../../shared/contracts/local-images';
import { LocalImageHostContext } from '../../components/ai-elements/local-image';
import type { ChatMessage, ModelSettingsView } from '../../../../shared/contracts/chat';
import type { FileNavigationRequest } from '../../../../shared/file-reference';
import type { OpenFileReference } from '../../components/ai-elements/file-reference-context';
import { useExternalFileReference } from './files/use-external-file-reference';
import { CharacterAvatar, characterAvatarUrl } from '../../components/character-avatar';
import { ConversationCharacterPicker } from './conversation-character-picker';
import { TooltipProvider } from '../../components/ui/tooltip';
import { useChatWorkspace } from './use-chat-workspace';
import { useWorkSessionAttention } from './use-work-session-attention';
import { useFileChangeCard } from './use-file-change-card';
import type { FileChangeDetailsIdentity } from './file-change-details';
import { WorkspaceSidebar } from './workspace-sidebar';
import { ProjectEditorDialog } from './project-editor-dialog';
import type { Workspace } from '../../../../shared/contracts/workspaces';
import { useWorkspaceSidebarLayout } from './use-workspace-sidebar-layout';
import { WorkspaceTitlebar } from './workspace-titlebar';
import { TeamReasoningProvider } from '../team/team-reasoning';
import { TeamWorkProjectProvider, useTeamWorkProject } from '../team/team-work-project';
import { TeamDesktopReminders } from '../team/team-desktop-reminders';
import { TeamWorkspace } from '../team/team-workspace';
import { assistantId, privateId } from '../team/team-conversations';
import { SidebarToggle } from './sidebar-toggle';
import {
  ACTIVE_CONVERSATION_MODES,
  MODE_CONFIG,
  isActiveConversationMode,
  type ActiveConversationMode,
  type ConversationMode,
} from '../../../../shared/conversation-modes';
import { MessageList } from './message-list';
import { ChatComposer } from './chat-composer';
import {
  ExternalWorkActivity,
  ExternalWorkApprovals,
  useExternalWork,
} from './external-work-controls';
import { EXTERNAL_AGENTS } from '../../../../shared/contracts/external-agents';
import { useNextMessageSuggestion } from './use-next-message-suggestion';
import type { ComposerReasoningSelection } from './use-composer-reasoning';
import { ContextUsage } from './context-usage';
import { RightWorkspacePanel } from './right-workspace-panel';
import { ConversationBranchNotice } from './conversation-branch-notice';
import { sideChatExcerpt, type SideChatFocus } from './side-chat-panel';
import { SessionStatusPanel, SessionStatusToggle } from './status-panel/session-status-panel';
import { buildSessionStatus, useGitStatus } from './status-panel/use-git-status';
import { useSessionTodos } from './status-panel/use-session-todos';
import type {
  GitBranchActions,
  GitCommitActions,
  GitGraphActions,
} from './status-panel/git-actions-types';
import { ServiceSettingsPage } from '../settings/service-settings-page';
import { GeneralSettingsPage } from '../settings/general-settings-page';
import { PreferencesSettingsPage } from '../settings/preferences-settings-page';
import { MemorySettingsPage } from '../settings/memory-settings-page';
import { AppearanceSettingsPage } from '../settings/appearance-settings-page';
import { CharacterLibraryPage } from '../settings/character-library-page';
import { PluginMarketPage } from '../settings/plugin-market-page';
import { CharacterMarketPage } from '../settings/character-market-page';
import { CommandUiContext } from './tools/command-context';
import { CommandRunActions } from './command-run-actions';
import { CommandMessageProvider } from './tools/command-message-provider';
import { ModelSettingsPage } from '../settings/model-settings-page';
import { SettingsSidebar, type SettingsPageId } from '../settings/settings-sidebar';
import { CompanySettingsPage } from '../settings/company-settings-page';
import { DisclaimerSettingsPage } from '../settings/disclaimer-settings-page';
import { SpeechSettingsPage } from '../settings/speech-settings-page';
import { SkillsSettingsPage } from '../settings/skills-settings-page';
import { KnowledgeSettingsPage } from '../settings/knowledge-settings-page';
import { KnowledgeReferenceProvider } from '../knowledge/knowledge-preview';
import { UsageSettingsPage } from '../settings/usage-settings-page';
import { ProfileSettingsPage } from '../settings/profile-settings-page';
import { AutomationsPage } from '../automations/automations-page';
import { MomentsSettings } from '../moments/moments-settings';
import '../automations/automations.css';
import { SpeechProvider } from '../speech/speech-context';
import { SpeechAutoReader } from '../speech/speech-auto-reader';
import { SandboxStatus } from './sandbox-status';
import { InputQueue } from './input-queue';
import { useSessionInputs, withSteers } from './use-session-inputs';
import { trimInputContext } from '../../../../shared/contracts/message-input-context';
import { ToolQuestionPrompt } from './tool-question';
import { ToolApprovalPrompt } from './tool-approval';
import { ChatErrorNotice, ChatNotice } from './chat-notice';
import { useProcessDensity } from '../../theme/appearance-settings-context';
import { ownsCompactInterruption } from './process-summary';
import { UserProfileDialog } from './user-profile-dialog';
import {
  isActiveModelRetry,
  ModelRequestNotice,
  ModelRequestDetails,
  type RequestDetailsIdentity,
} from './model-request-feedback';

const MomentsFeed = lazy(() =>
  import('../moments/moments-feed').then(({ MomentsFeed: component }) => ({ default: component })),
);
type ActiveView = 'workspace' | 'settings' | 'automations' | 'moments';
type KnowledgeChatDraft = KnowledgeChatRequest & {
  id: string;
  mode: ActiveConversationMode;
};

const hasSkillMention = (content: string) =>
  composerMentions(content).some((mention) => mention.kind === 'skill');

export function WorkspacePage({ services }: { services: DesktopApi }) {
  const [nickname, setNickname] = useState('');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    void services
      .getUserProfile()
      .then((profile) => {
        if (current) setNickname(profile.nickname);
      })
      .catch(() => undefined);
    void services
      .getUserAvatar()
      .then((avatar) => {
        if (current) setAvatarUrl(avatar);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [services]);
  const [mode, setMode] = useState<ActiveConversationMode>('work');
  const [teamView, setTeamView] = useState<'unvisited' | 'active' | 'hidden'>('unvisited');
  const [teamConversation, setTeamConversation] = useState(assistantId);
  const [teamGroupNavigation, setTeamGroupNavigation] = useState<{
    roomId: string;
    messageId: string;
  } | null>(null);
  const selectTeamConversation = useCallback((id: string, messageId?: string) => {
    setTeamConversation(id);
    setTeamGroupNavigation(messageId ? { roomId: id, messageId } : null);
  }, []);
  const workAutomationEntry = useRef<((id: string) => void) | null>(null);
  const workSessionEntry = useRef<((id: string) => void) | null>(null);
  const teamSettingsEntry = useRef<((page?: 'company' | 'models' | 'general') => void) | null>(
    null,
  );
  const [visited, setVisited] = useState<readonly ActiveConversationMode[]>(['work']);
  const [knowledgeChat, setKnowledgeChat] = useState<KnowledgeChatDraft | null>(null);
  const changeMode = useCallback((next: ConversationMode) => {
    if (next === 'group') {
      setTeamView('active');
      return;
    }
    if (!isActiveConversationMode(next)) return;
    setTeamView((previous) => (previous === 'unvisited' ? previous : 'hidden'));
    setVisited((previous) => (previous.includes(next) ? previous : [...previous, next]));
    setMode(next);
  }, []);
  const openTeamConversation = useCallback(
    (id: string, messageId?: string) => {
      selectTeamConversation(id, messageId);
      changeMode('group');
    },
    [changeMode, selectTeamConversation],
  );
  const openReminderOwner = useCallback(
    (id: string) => openTeamConversation(privateId(id)),
    [openTeamConversation],
  );
  const openKnowledgeChat = useCallback(
    (request: KnowledgeChatRequest) => {
      const selectedMode = request.mode ?? mode;
      changeMode(selectedMode);
      setKnowledgeChat({
        id: crypto.randomUUID(),
        ...request,
        mode: selectedMode,
      });
    },
    [mode, changeMode],
  );
  const finishKnowledgeChat = useCallback(
    (id: string) => setKnowledgeChat((previous) => (previous?.id === id ? null : previous)),
    [],
  );
  return (
    <SpeechProvider api={services}>
      <TeamWorkProjectProvider services={services}>
        <TeamReasoningProvider services={services}>
          <KnowledgeReferenceProvider api={services}>
            {ACTIVE_CONVERSATION_MODES.filter((item) => visited.includes(item)).map((item) => (
              <WorkspaceContent
                key={item}
                services={services}
                nickname={nickname}
                avatarUrl={avatarUrl}
                onNicknameChange={setNickname}
                onAvatarChange={setAvatarUrl}
                conversationMode={item}
                automationEntryRef={item === 'work' ? workAutomationEntry : null}
                workSessionEntryRef={item === 'work' ? workSessionEntry : null}
                teamSettingsRef={mode === item ? teamSettingsEntry : null}
                active={mode === item && teamView !== 'active'}
                onModeChange={changeMode}
                onOpenTeamConversation={openTeamConversation}
                knowledgeChat={knowledgeChat?.mode === item ? knowledgeChat : null}
                onKnowledgeChat={openKnowledgeChat}
                onKnowledgeChatHandled={finishKnowledgeChat}
              />
            ))}
            {teamView !== 'unvisited' && (
              <TeamWorkspace
                onOpenAutomation={(id) => {
                  workAutomationEntry.current?.(id);
                  changeMode('work');
                }}
                onOpenWork={(id) => {
                  workSessionEntry.current?.(id);
                  changeMode('work');
                }}
                active={teamView === 'active'}
                selected={teamConversation}
                groupNavigation={teamGroupNavigation}
                onSelectConversation={selectTeamConversation}
                services={services}
                nickname={nickname}
                avatarUrl={avatarUrl}
                onNicknameChange={setNickname}
                onAvatarChange={setAvatarUrl}
                onOpenSettings={(page) => {
                  if (!teamSettingsEntry.current) return;
                  teamSettingsEntry.current(page);
                  changeMode(mode);
                }}
                onModeChange={changeMode}
              />
            )}
            <TeamDesktopReminders services={services} onOpenOwner={openReminderOwner} />
          </KnowledgeReferenceProvider>
        </TeamReasoningProvider>
      </TeamWorkProjectProvider>
    </SpeechProvider>
  );
}

function WorkspaceContent({
  services,
  nickname,
  avatarUrl,
  onNicknameChange,
  onAvatarChange,
  conversationMode,
  automationEntryRef,
  workSessionEntryRef,
  teamSettingsRef,
  active,
  onModeChange,
  onOpenTeamConversation,
  knowledgeChat,
  onKnowledgeChat,
  onKnowledgeChatHandled,
}: {
  services: DesktopApi;
  nickname: string;
  avatarUrl: string | null;
  onNicknameChange: (nickname: string) => void;
  onAvatarChange: (avatar: string | null) => void;
  conversationMode: ActiveConversationMode;
  automationEntryRef: Ref<(id: string) => void>;
  workSessionEntryRef: Ref<(id: string) => void>;
  teamSettingsRef: Ref<(page?: 'company' | 'models' | 'general') => void>;
  active: boolean;
  onModeChange: (mode: ConversationMode) => void;
  onOpenTeamConversation: (id: string, messageId?: string) => void;
  knowledgeChat: KnowledgeChatDraft | null;
  onKnowledgeChat(request: KnowledgeChatRequest): void;
  onKnowledgeChatHandled(id: string): void;
}) {
  const modeConfig = MODE_CONFIG[conversationMode];
  const { t } = useTranslation('shell');
  const summarizedMain = useProcessDensity() !== 'detailed';
  const [view, setActiveView] = useState<ActiveView | { teamReturnView: ActiveView }>('workspace');
  const activeView = typeof view === 'string' ? view : 'settings';
  const chat = useChatWorkspace(services, conversationMode, active, activeView === 'workspace');
  const attentionBySession = useWorkSessionAttention(
    services,
    active && conversationMode === 'work',
    {
      sessions: chat.sessions,
      archivedSessions: chat.archivedSessions,
      listReady: !chat.isLoading,
      refreshSessions: chat.invalidateSessions,
    },
  );
  const externalWork = useExternalWork(
    services,
    conversationMode === 'work' ? chat.activeSessionId : null,
    active && activeView === 'workspace',
    chat.isRunning,
  );
  const executionBlocked = externalWork.checking || externalWork.failed;
  const nativeWorkControls = !externalWork.state && !executionBlocked;
  const externalAgent = EXTERNAL_AGENTS.find(({ id }) => id === externalWork.state?.agentId);
  const externalSendRequest = useRef<{ sessionId: string; content: string; key: string } | null>(
    null,
  );
  const [projectEditor, setProjectEditor] = useState<{
    draftId: string;
    project: Workspace | null;
    returnFocus: HTMLElement | null;
    startFresh: boolean;
  } | null>(null);
  const openProjectEditor = (
    project: Workspace | null,
    returnFocus: HTMLElement | null,
    startFresh = false,
  ) => {
    setProjectEditor({
      project,
      returnFocus,
      startFresh,
      draftId: chat.workspaceChoice.current.current.id,
    });
  };
  const { invalidate: invalidateTeamWorkProject } = useTeamWorkProject();
  const commandNavigationEpoch = useRef(0);
  useEffect(() => {
    commandNavigationEpoch.current++;
  }, [active, chat.activeSessionId, chat.workspaceChoice.draft.id]);
  // 插入标注要等保存与核对，期间用户可能继续打字或切会话：一律按“完成时”的状态写。
  const chatRef = useRef(chat);
  chatRef.current = chat;
  const insertDraftText = useCallback((text: string, sessionId: string) => {
    const current = chatRef.current;
    if (current.activeSessionId !== sessionId) return false;
    const existing = current.workspaceChoice.draft.content.trimEnd();
    current.workspaceChoice.setContent(existing ? `${existing}\n\n${text}` : text);
    return true;
  }, []);
  const [promptFocus, setPromptFocus] = useState<{ draftId: string; id: string }>();
  const activeRef = useRef(active);
  activeRef.current = active;
  useEffect(() => {
    setPromptFocus(undefined);
  }, [active, chat.workspaceChoice.draft.id]);
  const insertPrompt = useCallback((prompt: PluginPromptDraft, expectedDraftId: string) => {
    const current = chatRef.current;
    const draft = current.workspaceChoice.current.current;
    if (
      !activeRef.current ||
      draft.id !== expectedDraftId ||
      current.isRunning ||
      current.isSending
    )
      return false;
    const content = appendPluginPrompt(draft.content, prompt);
    if (content === null) return false;
    current.workspaceChoice.update(draft.id, { content });
    setPromptFocus({ draftId: draft.id, id: crypto.randomUUID() });
    return true;
  }, []);
  const knowledgeChatHandling = useRef<string | null>(null);
  useEffect(() => {
    if (!knowledgeChat || knowledgeChatHandling.current === knowledgeChat.id) return;
    knowledgeChatHandling.current = knowledgeChat.id;
    setActiveView('workspace');
    void (async () => {
      if (knowledgeChat.sessionId) await chat.selectSession(knowledgeChat.sessionId);
      const draft = chat.workspaceChoice.current.current;
      if (knowledgeChat.sessionId && draft.id !== `session:${knowledgeChat.sessionId}`) {
        onKnowledgeChatHandled(knowledgeChat.id);
        return;
      }
      chat.workspaceChoice.update(draft.id, {
        content: draft.content.trim() ? draft.content : knowledgeChat.content,
        inputContext: knowledgeChat.context,
      });
      onKnowledgeChatHandled(knowledgeChat.id);
    })();
  }, [knowledgeChat, chat, onKnowledgeChatHandled]);
  const [changesDetails, setChangesDetails] = useState<{
    sessionId: string;
    runId: string;
    path?: string;
  } | null>(null);
  // 详情独立按选中轮次更新，不依赖该轮消息是否仍在虚拟列表视口内。
  const fileChanges = useFileChangeCard(services, changesDetails, chat.messages);
  const [requestDetails, setRequestDetails] = useState<RequestDetailsIdentity | null>(null);
  const [fileNavigation, setFileNavigation] = useState<FileNavigationRequest | null>(null);
  const [requestContainer, setRequestContainer] = useState<HTMLElement | null>(null);
  const [settingsContainer, setSettingsContainer] = useState<HTMLDivElement | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const requestTrigger = useRef<HTMLElement | null>(null);
  const latestAssistant = chat.messages.findLast((message) => message.role === 'assistant');
  const latestRequest = latestAssistant?.modelRequest ?? null;
  const openRequestDetails = useCallback((identity: RequestDetailsIdentity) => {
    requestTrigger.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setRequestDetails(identity);
  }, []);
  const {
    startNewSession: startChatSession,
    selectSession: selectChatSession,
    updateModelSettings,
  } = chat;
  const activeProfile = chat.modelSettings.profiles.find(
    (profile) => profile.profileId === chat.modelSettings.activeProfileId,
  );
  const selectedModel =
    chat.modelServices
      .flatMap((vendor) => vendor.channels)
      .find((channel) => channel.providerId === activeProfile?.providerId)
      ?.models.find((option) => option.offeringId === chat.modelSettings.offeringId) ??
    chat.modelOptions.find((option) => option.offeringId === chat.modelSettings.offeringId);
  const skillWorkspace =
    chat.workspaceChoice.draft.workspace ?? chat.workspaceChoice.selection?.defaultWorkspace;
  const canUseSkillWorkspace =
    chat.activeSession?.workspaceBoundAt != null
      ? Boolean(chat.activeSession.workspaceRoot)
      : Boolean(skillWorkspace && skillWorkspace.available !== false);
  const canSelectSkill =
    nativeWorkControls &&
    modeConfig.tools.includes('Skill') &&
    chat.modelSettings.configured &&
    Boolean(selectedModel?.supportsToolCalling) &&
    canUseSkillWorkspace;
  const isQueuedSkillBlocked = useCallback(
    (content: string) => !canSelectSkill && hasSkillMention(content),
    [canSelectSkill],
  );
  const [settingsPage, setSettingsPage] = useState<SettingsPageId>('models');
  const [hasOpenedSettings, setHasOpenedSettings] = useState(false);
  const [hasOpenedAutomations, setHasOpenedAutomations] = useState(false);
  const [settingsOpenRevision, setSettingsOpenRevision] = useState(0);
  const [characterLibraryRevision, setCharacterLibraryRevision] = useState(0);
  const [isSavingModelSettings, setIsSavingModelSettings] = useState(false);
  const [isSavingCharacterSettings, setIsSavingCharacterSettings] = useState(false);
  const characterSavePending = useRef(false);
  const onCharacterSavingChange = useCallback((pending: boolean) => {
    characterSavePending.current = pending;
    setIsSavingCharacterSettings(pending);
  }, []);
  const modelSavePending = useRef(false);
  // 欢迎页与对话页会重挂输入框，临时思考选择由稳定的工作区持有。
  const [reasoningSelection, setReasoningSelection] = useState<ComposerReasoningSelection>({
    key: '',
    level: '',
  });
  // 会话切换后本地临时选择即失效，滑块回落到会话固化的档位活值。
  useEffect(() => {
    setReasoningSelection({ key: '', level: '' });
  }, [chat.activeSessionId]);
  // 切换模型可能使会话档位失效（如 high 切到只有 low/medium 的模型），
  // 本地选择跟着失效，显示值由 levels 判定回退到新模型默认档位。
  const onReasoningSelectionChange = useCallback(
    (selection: ComposerReasoningSelection) => {
      setReasoningSelection(selection);
      if (selection.level) void chat.setReasoningLevel(selection.level);
    },
    [chat],
  );
  const detailsPanelRef = usePanelRef();
  const sidebarLayout = useWorkspaceSidebarLayout();
  const sidebarCollapsed = sidebarLayout.collapsed;
  const workspaceLayout = useDefaultLayout({
    id: `limea-workspace-v2${conversationMode === 'work' ? '' : `-${conversationMode}`}`,
    panelIds: ['chat', 'details'],
    storage: localStorage,
  });
  const expandedWorkspaceLayout = useDefaultLayout({
    id: `limea-workspace-expanded-v1${conversationMode === 'work' ? '' : `-${conversationMode}`}`,
    panelIds: ['chat', 'details'],
    storage: localStorage,
  });
  const lastDetailsSize = useRef(
    workspaceLayout.defaultLayout?.details || expandedWorkspaceLayout.defaultLayout?.details || 50,
  );
  const [detailsCollapsed, setDetailsCollapsed] = useState(
    (workspaceLayout.defaultLayout?.details ?? (modeConfig.detailsInitiallyOpen ? 50 : 0)) === 0,
  );
  const [statusPanelOpen, setStatusPanelOpen] = useState(false);
  // 询问卡改为底部浮层：出现时收起输入框，卡片覆盖在消息上而不是把正文顶上去。
  const [askActive, setAskActive] = useState(false);
  const [quizContinueRunId, setQuizContinueRunId] = useState<string | null>(null);
  // 老会话可能没有 workspaceRoot，回落到当前选择的工作区，和右侧栏用同一套口径。
  const statusWorkspaceRoot =
    chat.activeSession?.workspaceRoot ??
    chat.workspaceChoice.draft.workspace?.root ??
    chat.workspaceChoice.selection?.defaultWorkspace.root ??
    null;
  const statusWorkspaceSessionId =
    chat.activeSession?.workspaceBoundAt != null ? chat.activeSession.sessionId : undefined;
  const { apply: applyGitStatus, status: gitStatus } = useGitStatus(
    services,
    statusWorkspaceRoot,
    active && statusPanelOpen,
    statusWorkspaceSessionId,
  );
  // 模型每写完一次待办，就把「已结束的 Todo 分片」拼成一个指纹，变了就重查。
  // 只认终态，避免流式过程中每个 delta 都打一次查询。
  const todoRevision = useMemo(
    () =>
      chat.messages
        .flatMap((message) => message.parts)
        .filter(
          (part) =>
            part.tool?.name === 'Todo' &&
            (part.tool.status === 'succeeded' ||
              part.tool.status === 'failed' ||
              part.tool.status === 'cancelled'),
        )
        .map((part) => `${part.partId}:${part.tool?.status}`)
        .join('|'),
    [chat.messages],
  );
  const sessionTodos = useSessionTodos(
    services,
    chat.activeSession?.sessionId,
    active && statusPanelOpen,
    todoRevision,
  );
  const agents = useSubagents(
    services,
    chat.activeSessionId,
    active && conversationMode === 'work',
  );
  const [agentNavigation, setAgentNavigation] = useState<SubagentNavigation | null>(null);
  const openAgent = useCallback(
    (taskId: string | null) => {
      if (!chat.activeSessionId) return;
      setAgentNavigation({
        sessionId: chat.activeSessionId,
        taskId,
        requestId: crypto.randomUUID(),
      });
      setStatusPanelOpen(false);
      setFileNavigation(null);
      if (detailsPanelRef.current?.isCollapsed())
        detailsPanelRef.current.resize(`${lastDetailsSize.current}%`);
    },
    [chat.activeSessionId, detailsPanelRef],
  );
  const finishAgentNavigation = useCallback((requestId: string) => {
    setAgentNavigation((current) => (current?.requestId === requestId ? null : current));
  }, []);
  const [sideChatNavigation, setSideChatNavigation] = useState<{
    sessionId: string;
    focus: SideChatFocus | null;
    requestId: string;
  } | null>(null);
  const askSide = useCallback(
    (message: ChatMessage) => {
      if (!chat.activeSessionId) return;
      commandNavigationEpoch.current++;
      setSideChatNavigation({
        sessionId: chat.activeSessionId,
        focus: { messageId: message.messageId, excerpt: sideChatExcerpt(message.content) },
        requestId: crypto.randomUUID(),
      });
      setStatusPanelOpen(false);
      setFileNavigation(null);
      if (detailsPanelRef.current?.isCollapsed())
        detailsPanelRef.current.resize(`${lastDetailsSize.current}%`);
    },
    [chat.activeSessionId, detailsPanelRef],
  );
  const finishSideChatNavigation = useCallback((requestId: string) => {
    setSideChatNavigation((current) => (current?.requestId === requestId ? null : current));
  }, []);
  const openCommandTarget = useCallback(
    async (receipt: ConversationCommandReceipt) => {
      if (!receipt.targetCreated) return;
      if (!activeRef.current || chatRef.current.activeSessionId !== receipt.sourceSessionId) return;
      const epoch = commandNavigationEpoch.current;
      if (receipt.command === 'side-chat' && receipt.anchorMessageId) {
        const source = chatRef.current.messages.find(
          (message) => message.messageId === receipt.anchorMessageId,
        );
        setSideChatNavigation({
          sessionId: receipt.sourceSessionId,
          requestId: crypto.randomUUID(),
          focus: receipt.bodyDispatched
            ? null
            : {
                messageId: receipt.anchorMessageId,
                excerpt: source
                  ? sideChatExcerpt(source.content)
                  : sideChatExcerpt(receipt.anchorExcerpt ?? ''),
                commandRequestKey: receipt.requestKey,
              },
        });
        setStatusPanelOpen(false);
        setFileNavigation(null);
        if (detailsPanelRef.current?.isCollapsed())
          detailsPanelRef.current.resize(`${lastDetailsSize.current}%`);
      } else if (receipt.command === 'branch') {
        const draft = chatRef.current.workspaceChoice.current.current;
        await chatRef.current.refreshSessions();
        if (
          activeRef.current &&
          chatRef.current.activeSessionId === receipt.sourceSessionId &&
          commandNavigationEpoch.current === epoch &&
          chatRef.current.workspaceChoice.current.current === draft
        )
          await chatRef.current.selectSession(receipt.targetSessionId);
      }
    },
    [detailsPanelRef],
  );
  const conversationCommands = useConversationCommands({
    services,
    sessionId: chat.activeSessionId,
    active,
    currentDraft: chat.workspaceChoice.current,
    clearDraft: chat.workspaceChoice.clearSubmittedDraft,
    navigate: openCommandTarget,
    refresh: chat.refreshConversation,
    navigationEpoch: commandNavigationEpoch,
  });
  const [branchError, setBranchError] = useState(false);
  const { activeSessionId, activeSession, refreshSessions } = chat;
  const branchFrom = useCallback(
    async (messageId: string) => {
      if (!activeSessionId) return;
      setBranchError(false);
      try {
        const title = t('chat.branch.title', { title: activeSession?.title ?? '' }).slice(0, 256);
        const session = await services.branchConversation({
          sessionId: activeSessionId,
          messageId,
          title,
        });
        await refreshSessions();
        await selectChatSession(session.sessionId);
      } catch {
        setBranchError(true);
      }
    },
    [activeSessionId, activeSession?.title, refreshSessions, selectChatSession, services, t],
  );
  useEffect(() => setBranchError(false), [activeSessionId]);
  useEffect(() => {
    setAgentNavigation(null);
    setSideChatNavigation(null);
  }, [chat.activeSessionId]);
  const commandRuntime = useCommandRuntime(services, chat.activeSessionId, active, chat.isRunning);
  // 后台派发开启的新一轮不由本窗口发起；看到新的运行时重开展示订阅取得运行与消息。
  const composerAttachments = useComposerAttachments(
    services,
    chat.activeSessionId,
    undefined,
    chat.markSuggestionActivity,
  );
  const sessionInputs = useSessionInputs(
    services,
    chat.activeSessionId,
    active && nativeWorkControls,
    (queue) => {
      if (queue.activeRunId && queue.activeRunId !== chat.activeRunId)
        void chat.refreshConversation();
    },
  );
  const suggestion = useNextMessageSuggestion({
    services,
    target: chat.suggestionTarget,
    isNativeWindowVisible: chat.isNativeWindowVisible,
    markEditorActivity: chat.markSuggestionActivity,
    blocked:
      !nativeWorkControls ||
      !active ||
      activeView !== 'workspace' ||
      chat.workspaceChoice.draft.content !== '' ||
      Boolean(
        chat.workspaceChoice.draft.command ||
        chat.workspaceChoice.draft.inputContext ||
        composerAttachments.items.length ||
        composerAttachments.uploading ||
        sessionInputs.queue?.items.length ||
        projectEditor,
      ),
    ready:
      !chat.isRunning &&
      !chat.isSending &&
      !chat.isLoadingMessages &&
      sessionInputs.queue?.sessionId === chat.activeSessionId,
  });
  const queueRequest = useRef<{
    draftId: string;
    content: string;
    attachments?: string;
    requestKey: string;
  } | null>(null);
  const displayMessages = useMemo(
    () => withSteers(chat.messages, nativeWorkControls ? sessionInputs.queue?.steers : undefined),
    [chat.messages, nativeWorkControls, sessionInputs.queue?.steers],
  );
  const commandReleaseRequest = useRef<{
    sessionId: string;
    runId: string;
    content: string;
    requestId: string;
    executionIds: string[];
  } | null>(null);
  const queuedCommandSend = useRef<{
    sessionId: string;
    requestId: string;
    content: string;
  } | null>(null);
  useEffect(() => {
    const queued = queuedCommandSend.current;
    if (
      !queued ||
      queued.sessionId !== chat.activeSessionId ||
      chat.isRunning ||
      commandRuntime.runId ||
      isSavingModelSettings ||
      modelSavePending.current
    )
      return;
    queuedCommandSend.current = null;
    // 保留已经落库的待发送内容，切回兼容模型后由用户显式重试。
    if (isQueuedSkillBlocked(queued.content)) return;
    void chat.sendMessage(queued.content, undefined, undefined, queued.requestId, {
      preserveDraft: true,
    });
  }, [chat, commandRuntime.runId, isQueuedSkillBlocked, isSavingModelSettings]);
  const browser = useBrowserStatus(services, chat.activeSessionId, active && statusPanelOpen);
  const [browserNavigation, setBrowserNavigation] = useState<BrowserNavigation | null>(null);
  const openBrowser = useCallback(
    (pageId: string) => {
      if (!chat.activeSessionId) return;
      setBrowserNavigation({
        sessionId: chat.activeSessionId,
        pageId,
        requestId: crypto.randomUUID(),
      });
      setStatusPanelOpen(false);
      setFileNavigation(null);
      setAgentNavigation(null);
      if (detailsPanelRef.current?.isCollapsed())
        detailsPanelRef.current.resize(`${lastDetailsSize.current}%`);
    },
    [chat.activeSessionId, detailsPanelRef],
  );
  const finishBrowserNavigation = useCallback((requestId: string) => {
    setBrowserNavigation((current) => (current?.requestId === requestId ? null : current));
  }, []);
  useEffect(() => {
    setBrowserNavigation(null);
  }, [chat.activeSessionId]);
  const terminals = useTerminalStatus(services, chat.activeSessionId, active && statusPanelOpen);
  const [terminalNavigation, setTerminalNavigation] = useState<{
    sessionId: string;
    terminalId: string;
    requestId: string;
  } | null>(null);
  const openTerminal = useCallback(
    (terminalId: string) => {
      if (!chat.activeSessionId) return;
      setTerminalNavigation({
        sessionId: chat.activeSessionId,
        terminalId,
        requestId: crypto.randomUUID(),
      });
      setStatusPanelOpen(false);
      setFileNavigation(null);
      setAgentNavigation(null);
      setBrowserNavigation(null);
      if (detailsPanelRef.current?.isCollapsed())
        detailsPanelRef.current.resize(`${lastDetailsSize.current}%`);
    },
    [chat.activeSessionId, detailsPanelRef],
  );
  const finishTerminalNavigation = useCallback((requestId: string) => {
    setTerminalNavigation((current) => (current?.requestId === requestId ? null : current));
  }, []);
  useEffect(() => {
    setTerminalNavigation(null);
  }, [chat.activeSessionId]);
  const [commandNavigation, setCommandNavigation] = useState<{
    sessionId: string;
    executionId: string;
    requestId: string;
  } | null>(null);
  const [commandNavigationError, setCommandNavigationError] = useState(false);
  useEffect(() => {
    setCommandNavigation(null);
    setCommandNavigationError(false);
  }, [chat.activeSessionId, active]);
  const sessionStatus = useMemo(
    () => ({
      ...buildSessionStatus(gitStatus, sessionTodos),
      terminals,
      jobs: commandRuntime.records.filter((record) => record.jobId !== null),
      browser,
      subagents: agents.tasks.map((task) => ({
        id: task.taskId,
        name: task.title,
        detail: task.result ?? task.task,
        state: task.phase ?? task.status,
      })),
    }),
    [gitStatus, sessionTodos, agents, browser, terminals, commandRuntime.records],
  );
  const branchActions = useMemo<GitBranchActions | null>(
    () =>
      statusWorkspaceRoot
        ? {
            list: (root) => services.listBranches(root, statusWorkspaceSessionId),
            switch: (input) =>
              services.switchBranch({
                ...input,
                ...(statusWorkspaceSessionId ? { sessionId: statusWorkspaceSessionId } : {}),
              }),
            onStatus: applyGitStatus,
          }
        : null,
    [services, statusWorkspaceRoot, statusWorkspaceSessionId, applyGitStatus],
  );
  const graphActions = useMemo<GitGraphActions | null>(
    () =>
      statusWorkspaceRoot
        ? { graph: (root) => services.getGraph(root, statusWorkspaceSessionId) }
        : null,
    [services, statusWorkspaceRoot, statusWorkspaceSessionId],
  );
  const commitActions = useMemo<GitCommitActions | null>(
    () =>
      statusWorkspaceRoot
        ? {
            commit: (input) =>
              services.commitChanges({
                ...input,
                ...(statusWorkspaceSessionId ? { sessionId: statusWorkspaceSessionId } : {}),
              }),
            push: (input) =>
              services.pushChanges({
                ...input,
                ...(statusWorkspaceSessionId ? { sessionId: statusWorkspaceSessionId } : {}),
              }),
            onStatus: applyGitStatus,
          }
        : null,
    [services, statusWorkspaceRoot, statusWorkspaceSessionId, applyGitStatus],
  );
  // 只表达「现在还有东西在跑」。待办里的 active 是模型自己写的计划状态，
  // 运行被中断时它会一直停在 active，算进来的话灯会永远亮着；而且待办数据只在
  // 面板打开过之后才加载，面板没开过时这里恒为空，语义会随历史操作变化。
  const hasSessionStatusActivity =
    sessionStatus.terminals.length > 0 ||
    sessionStatus.jobs.some((job) => ['prepared', 'running', 'stopping'].includes(job.status)) ||
    sessionStatus.subagents.some((agent) =>
      ['queued', 'running', 'waitingApproval', 'waitingWrite', 'stopping'].includes(agent.state),
    );
  const isWelcome = chat.messages.length === 0 && !chat.isLoadingMessages;
  const headerSession =
    activeSession ??
    (activeSessionId
      ? chat.archivedSessions.find((session) => session.sessionId === activeSessionId)
      : null);

  const showSettings = useCallback((fromTeam: boolean) => {
    setFileNavigation(null);
    setRequestDetails(null);
    setProfileOpen(false);
    setHasOpenedSettings(true);
    setSettingsOpenRevision((revision) => revision + 1);
    setActiveView((previous) =>
      fromTeam && typeof previous === 'string' ? { teamReturnView: previous } : 'settings',
    );
  }, []);
  const openSettings = useCallback(() => showSettings(false), [showSettings]);
  const openGeneralSettings = useCallback(() => {
    setSettingsPage('general');
    openSettings();
  }, [openSettings]);
  const { toggleSidebar } = sidebarLayout;
  useImperativeHandle(
    teamSettingsRef,
    () => (page?: 'company' | 'models' | 'general') => {
      if (sidebarCollapsed) toggleSidebar();
      if (page) setSettingsPage(page);
      showSettings(true);
    },
    [showSettings, sidebarCollapsed, toggleSidebar],
  );

  const openProfile = useCallback(() => {
    setRequestDetails(null);
    setActiveView('workspace');
    setProfileOpen(true);
  }, []);

  function openMomentsSettings(page: 'moments' | 'moments-members') {
    openSettings();
    setSettingsPage(page);
  }
  function openMoments() {
    setRequestDetails(null);
    setFileNavigation(null);
    setActiveView('moments');
  }

  const openAutomations = useCallback(() => {
    setFileNavigation(null);
    setRequestDetails(null);
    setHasOpenedAutomations(true);
    setActiveView('automations');
  }, []);

  const [automationTarget, setAutomationTarget] = useState<{ id: string } | null>(null);
  const openAutomationDetail = useCallback(
    (id: string) => {
      setAutomationTarget({ id });
      openAutomations();
    },
    [openAutomations],
  );
  useImperativeHandle(automationEntryRef, () => openAutomationDetail, [openAutomationDetail]);

  const startNewSession = useCallback(
    (restoreProject = true) => {
      setFileNavigation(null);
      setRequestDetails(null);
      if (modelSavePending.current || characterSavePending.current) return false;
      setActiveView('workspace');
      void startChatSession(restoreProject);
      return true;
    },
    [startChatSession],
  );

  const selectSession = useCallback(
    (sessionId: string) => {
      setFileNavigation(null);
      setRequestDetails(null);
      setActiveView('workspace');
      void selectChatSession(sessionId);
    },
    [selectChatSession],
  );
  useImperativeHandle(workSessionEntryRef, () => selectSession, [selectSession]);

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 'n')
        return;
      event.preventDefault();
      startNewSession();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [startNewSession, active]);

  const toggleDetails = useCallback(() => {
    const panel = detailsPanelRef.current;
    if (panel?.isCollapsed()) {
      panel.resize(`${lastDetailsSize.current}%`);
    } else {
      setFileNavigation(null);
      setChangesDetails(null);
      panel?.collapse();
    }
  }, [detailsPanelRef]);

  const fileOrigin = useRef({
    sessionId: chat.activeSessionId,
    workspaceId: chat.activeSession?.workspaceId,
    activeView,
  });
  fileOrigin.current = {
    sessionId: chat.activeSessionId,
    workspaceId: chat.activeSession?.workspaceId,
    activeView,
  };
  const {
    open: openExternalReference,
    error: externalReferenceError,
    dismiss: dismissExternalError,
  } = useExternalFileReference(
    services.files,
    active && activeView === 'workspace',
    chat.activeSessionId,
    chat.activeSession?.workspaceId,
  );
  const openFileReference = useCallback<OpenFileReference>(
    (reference, sourceSessionId, application) => {
      const sessionId = chat.activeSessionId;
      const workspaceId = chat.activeSession?.workspaceId;
      const latest = fileOrigin.current;
      if (
        !activeRef.current ||
        !sessionId ||
        !workspaceId ||
        sourceSessionId !== sessionId ||
        latest.sessionId !== sessionId ||
        latest.workspaceId !== workspaceId ||
        latest.activeView !== 'workspace'
      )
        return;
      if (application) {
        void openExternalReference(reference.relativePath, application);
        return;
      }
      setFileNavigation({ navigationId: crypto.randomUUID(), sessionId, workspaceId, reference });
      const panel = detailsPanelRef.current;
      if (panel?.isCollapsed()) panel.resize(`${lastDetailsSize.current}%`);
    },
    [chat.activeSessionId, chat.activeSession?.workspaceId, detailsPanelRef, openExternalReference],
  );
  const finishFileNavigation = useCallback((navigationId: string) => {
    setFileNavigation((current) => (current?.navigationId === navigationId ? null : current));
  }, []);
  useEffect(() => {
    setFileNavigation((current) =>
      current &&
      (activeView !== 'workspace' ||
        current.sessionId !== chat.activeSessionId ||
        current.workspaceId !== chat.activeSession?.workspaceId)
        ? null
        : current,
    );
  }, [activeView, chat.activeSessionId, chat.activeSession?.workspaceId]);

  const openChanges = useCallback(
    (identity: FileChangeDetailsIdentity) => {
      if (
        identity.sessionId !== fileOrigin.current.sessionId ||
        fileOrigin.current.activeView !== 'workspace'
      )
        return;
      setFileNavigation(null);
      setChangesDetails(identity);
      const panel = detailsPanelRef.current;
      if (panel?.isCollapsed()) panel.resize(`${lastDetailsSize.current}%`);
    },
    [detailsPanelRef],
  );
  useEffect(() => {
    setChangesDetails((current) =>
      current && current.sessionId !== chat.activeSessionId ? null : current,
    );
  }, [chat.activeSessionId]);

  const mutateModelSettings = useCallback(
    async (action: () => Promise<ModelSettingsView>) => {
      if (modelSavePending.current) throw new Error('model-settings-save-pending');
      modelSavePending.current = true;
      setIsSavingModelSettings(true);
      try {
        const settings = await action();
        updateModelSettings(settings);
      } finally {
        modelSavePending.current = false;
        setIsSavingModelSettings(false);
      }
    },
    [updateModelSettings],
  );

  const [imageNavigation, setImageNavigation] = useState<MessageImageNavigation | null>(null);
  const imageHost = useMemo(
    () => ({
      generated: services.getGeneratedImage,
      retryGeneratedImageOutput: services.retryGeneratedImageOutput,
      ...(conversationMode === 'chat'
        ? { generatedMessageReferences: { active: active && activeView === 'workspace' } }
        : {}),
      get: services.getMessageImage,
      open: (
        input: MessageImageNavigation['input'],
        snapshot: MessageImageNavigation['snapshot'],
      ) => {
        if (
          fileOrigin.current.sessionId !== input.sessionId ||
          fileOrigin.current.activeView !== 'workspace'
        )
          return;
        setImageNavigation({ navigationId: crypto.randomUUID(), input, snapshot });
        if (detailsPanelRef.current?.isCollapsed())
          detailsPanelRef.current.resize(`${lastDetailsSize.current}%`);
      },
    }),
    [services, detailsPanelRef, conversationMode, active, activeView],
  );
  const assistantAvatarUrl = characterAvatarUrl({
    mode: 'custom',
    avatar: chat.activeCharacterAvatar,
  });
  const messageList = (
    <CommandMessageProvider
      sessionId={chat.activeSessionId}
      snapshot={commandRuntime}
      navigation={
        active && commandNavigation?.sessionId === chat.activeSessionId
          ? {
              ...commandNavigation,
              complete: () =>
                setCommandNavigation((current) =>
                  current?.requestId === commandNavigation.requestId ? null : current,
                ),
              fail: () => {
                setCommandNavigation((current) =>
                  current?.requestId === commandNavigation.requestId ? null : current,
                );
                setCommandNavigationError(true);
              },
            }
          : null
      }
    >
      <LocalImageHostContext.Provider value={imageHost}>
        <SubagentUiContext.Provider value={{ snapshot: agents, open: openAgent }}>
          {nativeWorkControls && (
            <ConversationBranchNotice
              services={services}
              sessionId={chat.activeSessionId}
              onOpenSource={(sessionId) => void chat.selectSession(sessionId)}
            />
          )}
          <MessageList
            {...(nativeWorkControls
              ? { onBranch: (messageId: string) => void branchFrom(messageId) }
              : {})}
            {...(nativeWorkControls && modeConfig.sideChat ? { onAskSide: askSide } : {})}
            fileChangeServices={services}
            onOpenChanges={openChanges}
            onOpenFileReference={chat.activeSession?.workspaceId ? openFileReference : undefined}
            onOpenRequestDetails={openRequestDetails}
            hasOlder={Boolean(chat.olderCursor)}
            isLoading={chat.activeSessionId !== null && chat.isLoadingMessages}
            isLoadingOlder={chat.isLoadingOlder}
            isRunning={chat.isRunning}
            activeMainRunId={chat.activeRunId}
            quizContinueRunId={quizContinueRunId}
            commandWaitRunId={commandRuntime.waiting ? commandRuntime.runId : null}
            messages={displayMessages}
            getToolResult={services.getToolResult}
            reasoningPreferences={chat.reasoningPreferences}
            streamingBoundaryStore={chat.streamingBoundaryStore}
            userAvatarUrl={avatarUrl}
            assistantAvatarUrl={assistantAvatarUrl}
            onLoadOlder={() => {
              void chat.loadOlderMessages();
            }}
          />
        </SubagentUiContext.Provider>
      </LocalImageHostContext.Provider>
    </CommandMessageProvider>
  );
  const releaseCommandRun = async () => {
    if (!chat.activeSessionId || !commandRuntime.runId) return;
    const sessionId = chat.activeSessionId;
    const submittedDraft = chat.workspaceChoice.current.current;
    const preserveDraft =
      (!canSelectSkill || isSavingModelSettings || modelSavePending.current) &&
      hasSkillMention(submittedDraft.content);
    const content = preserveDraft ? '' : submittedDraft.content.trim();

    const executionIds = commandRuntime.records
      .filter(
        (r) =>
          r.originRunId === commandRuntime.runId &&
          r.completionPolicy === 'required' &&
          ['running', 'prepared'].includes(r.status) &&
          !r.terminationReason,
      )
      .map((r) => r.executionId);
    if (
      commandReleaseRequest.current?.sessionId !== sessionId ||
      commandReleaseRequest.current.runId !== commandRuntime.runId ||
      commandReleaseRequest.current.content !== content
    )
      commandReleaseRequest.current = {
        sessionId,
        runId: commandRuntime.runId,
        content,
        requestId: crypto.randomUUID(),
        executionIds,
      };
    const request = commandReleaseRequest.current;
    const { requestId, executionIds: selectedIds } = request;
    await services.commandRuntime({
      action: 'release-end',
      runId: request.runId,
      sessionId,
      requestId,
      executionIds: selectedIds,
      content,
    });
    if (commandReleaseRequest.current === request) commandReleaseRequest.current = null;
    if (content && chat.workspaceChoice.current.current.id === submittedDraft.id)
      queuedCommandSend.current = { sessionId, requestId, content };
    if (!preserveDraft) chat.workspaceChoice.clearSubmittedDraft(submittedDraft);
  };
  const stopWorkSession = async () => {
    // 会话级停止：先暂停队列再取消运行，避免下一条刚好开始。
    if (
      !nativeWorkControls ||
      !chat.activeSessionId ||
      !(await sessionInputs.act({ action: 'stop' }))
    )
      await chat.stopRun();
  };
  const interruptionInMessage =
    latestAssistant?.sessionId === chat.activeSessionId &&
    ownsCompactInterruption(latestAssistant, summarizedMain);
  const requestInMessage = interruptionInMessage && latestRequest?.runId === latestAssistant?.runId;
  const activeRetry =
    latestRequest?.runId === chat.activeRunId &&
    latestAssistant?.runId === chat.activeRunId &&
    latestAssistant?.sessionId === chat.activeSessionId &&
    latestAssistant?.status === 'partial';
  const noticeRequest =
    requestInMessage || (summarizedMain && isActiveModelRetry(latestRequest) && !activeRetry)
      ? null
      : latestRequest;
  const requestErrorAlreadyShown =
    latestRequest &&
    (['api-error', 'request-failed', 'invalid-response', 'model-timeout'].includes(
      chat.error ?? '',
    ) ||
      (requestInMessage && chat.error === 'model-request-failed'));
  const toolErrorInMessage =
    interruptionInMessage &&
    chat.error === 'tool-result-unknown' &&
    latestAssistant?.parts.some((part) => part.tool?.status === 'unknown');
  const composerError = requestErrorAlreadyShown || toolErrorInMessage ? null : chat.error;
  const fullComputerAccess =
    (chat.activeSession?.workspaceBoundAt != null
      ? chat.activeSession.permissionMode
      : chat.workspaceChoice.draft.mode) === 'full';
  const computer = useComputer(
    services,
    chat.activeSessionId,
    active && activeView === 'workspace' && conversationMode === 'work',
    fullComputerAccess,
    !!selectedModel?.supportsVision &&
      activeProfile?.models.find((model) => model.offeringId === selectedModel.offeringId)?.metadata
        ?.input?.image !== false,
    active,
  );
  const canPick =
    active &&
    nativeWorkControls &&
    conversationMode === 'work' &&
    !!statusWorkspaceSessionId &&
    !chat.isRunning &&
    !chat.workspaceChoice.draft.command &&
    !sessionInputs.queue?.items.length;
  const composer = (
    <>
      <ModelRequestNotice
        services={services}
        state={noticeRequest}
        sessionId={chat.activeSessionId}
        onOpen={openRequestDetails}
      />
      {nativeWorkControls && (
        <ToolApprovalPrompt
          services={services}
          sessionId={chat.activeSessionId}
          running={chat.isRunning}
        />
      )}
      {externalWork.state && externalAgent && (
        <ExternalWorkActivity
          engineName={externalAgent.name}
          activities={externalWork.state.activities}
        />
      )}
      {externalWork.state && (
        <ExternalWorkApprovals
          key={chat.activeSessionId}
          services={services}
          approvals={externalWork.state.approvals}
          onReviewed={externalWork.refresh}
        />
      )}
      {(executionBlocked ||
        (externalWork.state && !externalWork.state.canResume && !chat.isRunning)) && (
        <p className="conversation-command-feedback" role="status">
          {t(
            externalWork.failed
              ? 'chat.team.externalAgents.workLookupFailed'
              : externalWork.checking
                ? 'chat.team.externalAgents.checkingWork'
                : 'chat.team.externalAgents.resumeUnavailable',
          )}{' '}
          {!externalWork.checking && (
            <button type="button" onClick={externalWork.refresh}>
              {t('chat.team.retry')}
            </button>
          )}
        </p>
      )}
      {branchError && <p role="alert">{t('chat.branch.failed')}</p>}
      <ConversationCommandFeedback
        error={conversationCommands.error}
        unknown={conversationCommands.unknown}
        retryable={conversationCommands.retryable}
        busy={conversationCommands.sending}
        onCheck={() => void conversationCommands.check()}
        onRetry={() => void conversationCommands.retry()}
      />
      {commandNavigationError && <p role="alert">{t('command.navigationFailed')}</p>}
      {externalReferenceError && (
        <ChatNotice
          title={t(`files.errors.${externalReferenceError}`)}
          onDismiss={dismissExternalError}
        />
      )}
      {nativeWorkControls && (
        <CommandRunActions
          key={chat.activeSessionId}
          snapshot={commandRuntime}
          preserveDraftOnRelease={
            (!canSelectSkill || isSavingModelSettings) &&
            hasSkillMention(chat.workspaceChoice.draft.content)
          }
          modelSelectionPending={isSavingModelSettings}
          isQueuedSkillBlocked={isQueuedSkillBlocked}
          onReleaseEnd={releaseCommandRun}
          onSendQueued={(content, requestId) => {
            if (modelSavePending.current || isSavingModelSettings || isQueuedSkillBlocked(content))
              return Promise.resolve(false);
            return chat.sendMessage(content, undefined, undefined, requestId, {
              preserveDraft: true,
            });
          }}
        />
      )}
      <PickComputer.Provider value={canPick ? computer.pick : undefined}>
        <ChatComposer
          suggestion={suggestion}
          notice={
            <>
              <ChatErrorNotice error={composerError} onDismiss={chat.clearError} />
              <ComputerChip state={computer} />
              {computer.selection && computer.error && <p role="alert">{computer.error}</p>}
            </>
          }
          skillsServices={services}
          canSelectSkill={canSelectSkill}
          pluginMode={
            nativeWorkControls && active && activeView === 'workspace' && statusWorkspaceRoot
              ? conversationMode
              : undefined
          }
          command={nativeWorkControls ? chat.workspaceChoice.draft.command : undefined}
          commandSessionId={chat.activeSessionId}
          commandUnconfirmed={nativeWorkControls && Boolean(conversationCommands.unknown)}
          sideChatAllowed={nativeWorkControls && modeConfig.sideChat}
          onSendCommand={nativeWorkControls ? conversationCommands.submit : undefined}
          draftId={chat.workspaceChoice.draft.id}
          focusRequest={
            active && promptFocus?.draftId === chat.workspaceChoice.draft.id
              ? promptFocus.id
              : undefined
          }
          onRestoreDraft={({ value, inputContext, command }) =>
            chat.workspaceChoice.update(chat.workspaceChoice.current.current.id, {
              content: value,
              inputContext: nativeWorkControls ? inputContext : undefined,
              command: nativeWorkControls ? command : undefined,
            })
          }
          showWorkspaceSelector={nativeWorkControls && modeConfig.projects}
          externalExecution={
            externalWork.state && externalAgent
              ? {
                  name: externalAgent.name,
                  ready: externalWork.state.canResume && !executionBlocked,
                }
              : undefined
          }
          checkingExecution={executionBlocked || Boolean(externalWork.state && !externalAgent)}
          contextUsage={
            <ContextUsage
              services={services}
              sessionId={chat.activeSessionId}
              runId={
                chat.activeRunId ??
                chat.messages.findLast((message) => message.role === 'assistant')?.runId ??
                null
              }
              revision={latestRequest?.revision ?? 0}
              modelId={chat.modelSettings.offeringId}
              contextWindow={
                chat.modelSettings.profiles
                  .find((profile) => profile.profileId === chat.modelSettings.activeProfileId)
                  ?.models.find((model) => model.offeringId === selectedModel?.offeringId)?.metadata
                  ?.contextWindow ??
                selectedModel?.contextWindow ??
                null
              }
              messages={chat.messages}
              running={chat.isRunning}
            />
          }
          characterControl={
            nativeWorkControls && (
              <ConversationCharacterPicker
                key={chat.activeSessionId ?? 'draft'}
                services={services}
                sessionId={chat.activeSessionId}
                characters={chat.characters}
                selectedId={chat.characterId}
                nickname={nickname}
                binding={chat.characterBinding}
                busy={chat.isRunning || chat.isSending}
                onSelect={chat.setCharacterId}
                onRefresh={chat.refreshCharacters}
              />
            )
          }
          centered={isWelcome}
          isRunning={chat.isRunning}
          queueing={nativeWorkControls && Boolean(chat.activeSessionId)}
          queuePanel={
            nativeWorkControls && (
              <InputQueue
                queue={sessionInputs.queue}
                runId={chat.activeRunId}
                act={sessionInputs.act}
                failed={sessionInputs.failed}
              />
            )
          }
          isSending={chat.isSending || conversationCommands.sending}
          reasoningSelection={reasoningSelection}
          onReasoningSelectionChange={onReasoningSelectionChange}
          sessionReasoningLevel={chat.activeSession?.reasoningLevel ?? null}
          modelSettings={chat.modelSettings}
          workspaceBound={chat.activeSession?.workspaceBoundAt != null}
          workspaceSelection={chat.workspaceChoice.selection}
          workspaceSelectionPending={Boolean(chat.workspaceChoice.draft.workspaceRequest)}
          selectedWorkspace={chat.workspaceChoice.draft.workspace}
          listWorkspaceBranches={
            active && activeView === 'workspace' ? services.listBranches : undefined
          }
          onRefreshWorkspaces={chat.workspaceChoice.refresh}
          onSelectWorkspace={async (id) => {
            try {
              await chat.workspaceChoice.select(id);
            } catch {
              chat.setWorkspaceError();
            }
          }}
          permissionMode={
            chat.activeSession?.workspaceBoundAt != null
              ? (chat.activeSession.permissionMode ?? 'request')
              : chat.workspaceChoice.draft.mode
          }
          isSavingPermission={chat.isSavingPermission}
          onPermissionChange={chat.setPermission}
          value={chat.workspaceChoice.draft.content}
          inputContext={nativeWorkControls ? chat.workspaceChoice.draft.inputContext : undefined}
          knowledgeServices={services}
          onInputContextChange={chat.workspaceChoice.setInputContext}
          onRemoveInputContext={() => chat.workspaceChoice.setInputContext(undefined)}
          onValueChange={chat.workspaceChoice.setContent}
          isChoosingWorkspace={projectEditor?.draftId === chat.workspaceChoice.draft.id}
          onEditProject={openProjectEditor}
          vendors={chat.modelServices}
          isSelectingModel={nativeWorkControls && isSavingModelSettings}
          onSelectModel={(profileId, offeringId) =>
            mutateModelSettings(() => services.selectModelProfile(profileId, offeringId))
          }
          selectedModel={selectedModel}
          onOpenSettings={openSettings}
          attachments={nativeWorkControls ? composerAttachments : undefined}
          onSend={async (content, reasoning) => {
            if (executionBlocked) return false;
            if (computer.selection) {
              if (
                !canPick ||
                composerAttachments.submission ||
                chat.workspaceChoice.draft.inputContext
              ) {
                computer.setError('电脑任务需要独立发送，请先移除附件、引用或排队任务。');
                return false;
              }
              const sent = await chat.sendMessage(content, reasoning, undefined, undefined, {
                computerTicket: computer.selection.ticket,
              });
              if (!sent) await computer.request({ kind: 'discard' });
              else void computer.request({ kind: 'view' });
              return sent;
            }
            if (externalWork.state) {
              const sessionId = chat.activeSessionId;
              if (!sessionId || !externalWork.state.canResume || chat.isRunning) return false;
              if (
                externalSendRequest.current?.sessionId !== sessionId ||
                externalSendRequest.current.content !== content
              )
                externalSendRequest.current = { sessionId, content, key: crypto.randomUUID() };
              const request = externalSendRequest.current;
              const sent = await chat.sendMessage(content, undefined, undefined, request.key, {
                externalExecution: true,
              });
              if (sent && externalSendRequest.current === request)
                externalSendRequest.current = null;
              return sent;
            }
            const attached = composerAttachments.submission;
            const attachmentSession = composerAttachments.sessionKey;
            // 运行中或已有排队消息时进入会话队列；空闲且队列为空时照常开始。
            if (
              chat.activeSessionId &&
              (chat.isRunning || Boolean(sessionInputs.queue?.items.length))
            ) {
              const draft = chat.workspaceChoice.current.current;
              if (
                queueRequest.current?.draftId !== draft.id ||
                queueRequest.current.content !== content ||
                queueRequest.current.attachments !== JSON.stringify(attached ?? null)
              )
                queueRequest.current = {
                  draftId: draft.id,
                  content,
                  attachments: JSON.stringify(attached ?? null),
                  requestKey: crypto.randomUUID(),
                };
              const result = await sessionInputs.act({
                action: 'enqueue',
                requestKey: queueRequest.current.requestKey,
                content,
                ...(draft.inputContext
                  ? { inputContext: trimInputContext(content, draft.inputContext) }
                  : {}),
                ...(reasoning ? { reasoningLevel: reasoning } : {}),
                ...(attached ?? {}),
              });
              // 带附件的待发项不能引导，入队本身已成功。
              if (result?.outcome !== 'ok' && result?.outcome !== 'not-steerable') return false;
              if (attached) composerAttachments.clear(attachmentSession);
              // 持久入队成功才清空对应草稿，不覆盖用户之后输入的新草稿。
              queueRequest.current = null;
              chat.workspaceChoice.clearSubmittedDraft(draft);
              return true;
            }
            const sent = await chat.sendMessage(content, reasoning, undefined, undefined, {
              ...(attached ? { attachments: attached } : {}),
            });
            if (sent && attached) composerAttachments.clear(attachmentSession);
            return sent;
          }}
          onStop={stopWorkSession}
        />
      </PickComputer.Provider>
    </>
  );

  return (
    <CommandUiContext.Provider value={services}>
      <AttachmentServicesContext.Provider value={services}>
        {active && <ComputerBar state={computer} />}
        {(canPick ||
          computer.view?.task?.paused ||
          (computer.view?.prompt && computer.view.prompt.sessionId === chat.activeSessionId)) &&
          active && <ComputerPicker state={computer} fullAccess={fullComputerAccess} />}
        {active &&
          (activeView === 'workspace' || projectEditor?.startFresh) &&
          projectEditor?.draftId === chat.workspaceChoice.draft.id && (
            <ProjectEditorDialog
              project={projectEditor.project}
              services={services}
              mode={conversationMode}
              returnFocus={projectEditor.returnFocus}
              onClose={() =>
                setProjectEditor((current) => (current === projectEditor ? null : current))
              }
              onSaved={(workspace) => {
                const draft = chat.workspaceChoice.current.current;
                if (projectEditor.startFresh && draft.id === projectEditor.draftId) {
                  if (startNewSession(false))
                    chat.workspaceChoice.setWorkspace(
                      chat.workspaceChoice.current.current.id,
                      workspace,
                    );
                } else if (!projectEditor.project)
                  chat.workspaceChoice.setWorkspace(projectEditor.draftId, workspace);
                else if (draft.workspace?.workspaceId === workspace.workspaceId)
                  chat.workspaceChoice.update(projectEditor.draftId, { workspace });
                setProjectEditor((current) => (current === projectEditor ? null : current));
                void chat.workspaceChoice.refresh().catch(() => {});
              }}
            />
          )}
        {active && (
          <SpeechAutoReader
            sessionId={chat.activeSessionId}
            messages={chat.messages}
            loading={chat.activeSessionId !== null && chat.isLoadingMessages}
          />
        )}
        <TooltipProvider>
          <main
            className="workspace-root"
            data-conversation-mode={conversationMode}
            hidden={!active}
            inert={!active}
            style={active ? undefined : { display: 'none' }}
          >
            <WorkspaceTitlebar
              mode={conversationMode}
              onModeChange={onModeChange}
              onToggleSidebar={sidebarLayout.toggleSidebar}
              services={services}
              showModes={activeView === 'workspace' || activeView === 'moments'}
              sidebarCollapsed={sidebarCollapsed}
            />
            <div
              className="workspace-layout"
              data-sidebar-collapsed={sidebarCollapsed}
              ref={sidebarLayout.containerRef}
            >
              <div
                aria-hidden={sidebarCollapsed}
                className="workspace-panel workspace-sidebar-panel"
                data-panel="sidebar"
                inert={sidebarCollapsed}
                ref={sidebarLayout.panelRef}
                style={sidebarLayout.panelStyle}
              >
                {activeView === 'settings' ? (
                  <SettingsSidebar
                    page={settingsPage}
                    onPageChange={setSettingsPage}
                    isSaving={isSavingModelSettings || isSavingCharacterSettings}
                    backLabel={t(
                      typeof view === 'string' ? 'settings.backToWorkspace' : 'settings.backToTeam',
                    )}
                    onBack={() => {
                      if (typeof view === 'string') {
                        setActiveView('workspace');
                      } else {
                        setActiveView(view.teamReturnView);
                        onModeChange('group');
                      }
                    }}
                  />
                ) : (
                  <WorkspaceSidebar
                    services={services}
                    active={active}
                    showProjects={modeConfig.projects}
                    showAutomations={modeConfig.automations}
                    showCharacterFilter={conversationMode === 'chat'}
                    characters={chat.characters}
                    activeSessionId={chat.activeSessionId}
                    archivedSessions={chat.archivedSessions}
                    sessionCharacterAvatars={chat.sessionCharacterAvatars}
                    archivedWorkspaces={chat.workspaceChoice.selection?.archived ?? []}
                    avatarUrl={avatarUrl}
                    isLoading={chat.isLoading}
                    nickname={nickname}
                    runningBySession={chat.runningBySession}
                    attentionBySession={attentionBySession}
                    onNewSession={() => startNewSession()}
                    onOpenSettings={openSettings}
                    onOpenGeneralSettings={openGeneralSettings}
                    onOpenAutomations={openAutomations}
                    onOpenMoments={openMoments}
                    momentsActive={activeView === 'moments'}
                    onOpenProfile={openProfile}
                    onQuit={() => void services.quitApp().catch(() => undefined)}
                    onSelectSession={selectSession}
                    sessions={chat.sessions}
                    workspaces={chat.workspaceChoice.selection?.recent ?? []}
                    onUpdateSession={chat.updateSessionSidebar}
                    onSelectWorkspace={(id) => {
                      if (startNewSession(false))
                        void chat.workspaceChoice.select(id).catch(() => chat.setWorkspaceError());
                    }}
                    onAddWorkspace={() => {
                      openProjectEditor(
                        null,
                        document.activeElement instanceof HTMLElement
                          ? document.activeElement
                          : null,
                        true,
                      );
                    }}
                    onRemoveWorkspace={(id) =>
                      void services
                        .removeWorkspace(id, conversationMode)
                        .then(() => {
                          if (conversationMode === 'work') invalidateTeamWorkProject(id);
                          return chat.workspaceChoice.refresh();
                        })
                        .catch(() => chat.setSidebarError())
                    }
                    onSetWorkspaceArchived={(id, archived) =>
                      void services
                        .setWorkspaceArchived({ workspaceId: id, archived }, conversationMode)
                        .then(() => {
                          if (conversationMode === 'work' && archived)
                            invalidateTeamWorkProject(id);
                          return chat.workspaceChoice.refresh();
                        })
                        .catch(() => chat.setSidebarError())
                    }
                    onSetWorkspaceOrder={(ids) =>
                      void services
                        .setWorkspaceOrder(ids, conversationMode)
                        .then(() => chat.workspaceChoice.refresh())
                        .catch(() => chat.setSidebarError())
                    }
                  />
                )}
              </div>
              <div
                {...sidebarLayout.separatorProps}
                aria-label={t(sidebarCollapsed ? 'chat.expandSidebar' : 'chat.collapseSidebar')}
                className="workspace-separator"
              />
              <div className="workspace-panel workspace-main-panel" data-panel="main">
                <div className="workspace-panes">
                  {hasOpenedSettings && (
                    <div
                      className="workspace-single-surface"
                      ref={setSettingsContainer}
                      data-inactive={activeView !== 'settings'}
                      inert={activeView !== 'settings'}
                    >
                      <div
                        hidden={settingsPage !== 'characters'}
                        className="character-settings-surface"
                      >
                        <CharacterLibraryPage
                          services={services}
                          refreshRevision={characterLibraryRevision}
                          onSavingChange={onCharacterSavingChange}
                          onChange={() => void chat.refreshCharacters()}
                        />
                      </div>
                      {settingsPage === 'moments' || settingsPage === 'moments-members' ? (
                        active &&
                        activeView === 'settings' && (
                          <MomentsSettings
                            services={services}
                            cards={chat.characters}
                            managingMembers={settingsPage === 'moments-members'}
                            onManageMembersChange={(open) =>
                              setSettingsPage(open ? 'moments-members' : 'moments')
                            }
                            onOpenFeed={openMoments}
                            onManageCards={() => setSettingsPage('characters')}
                          />
                        )
                      ) : settingsPage === 'company' ? (
                        active &&
                        activeView === 'settings' && (
                          <CompanySettingsPage
                            services={services}
                            onOpenDepartment={(id) => {
                              setActiveView(
                                typeof view === 'string' ? 'workspace' : view.teamReturnView,
                              );
                              onOpenTeamConversation(id);
                            }}
                          />
                        )
                      ) : settingsPage === 'mcp' ? (
                        <McpSettingsPage services={services} />
                      ) : settingsPage === 'computer' ? (
                        <ComputerSettings state={computer} />
                      ) : settingsPage === 'browser' ? (
                        <BrowserSettingsPage services={services} />
                      ) : settingsPage === 'subagents' ? (
                        <SubagentSettingsPage
                          services={services}
                          models={chat.modelSettings}
                          vendors={chat.modelServices}
                        />
                      ) : settingsPage === 'characters' ? null : settingsPage === 'services' ||
                        settingsPage === 'plugins' ? (
                        <ServiceSettingsPage
                          active={activeView === 'settings'}
                          services={services}
                          page={settingsPage}
                          onOpenPluginMarket={() => setSettingsPage('plugin-market')}
                        />
                      ) : settingsPage === 'plugin-market' ? (
                        <PluginMarketPage
                          services={services}
                          onManage={() => setSettingsPage('plugins')}
                        />
                      ) : settingsPage === 'character-market' ? (
                        <CharacterMarketPage
                          services={services}
                          onChange={() => {
                            setCharacterLibraryRevision((revision) => revision + 1);
                            void chat.refreshCharacters();
                          }}
                        />
                      ) : settingsPage === 'speech' ? (
                        <SpeechSettingsPage />
                      ) : settingsPage === 'skills' ? (
                        <SkillsSettingsPage services={services} />
                      ) : settingsPage === 'knowledge' ? (
                        <KnowledgeSettingsPage
                          services={services}
                          active={active && activeView === 'settings'}
                          onChat={(request) => {
                            if (typeof view !== 'string') setActiveView(view.teamReturnView);
                            onKnowledgeChat(request);
                          }}
                        />
                      ) : settingsPage === 'usage' ? (
                        <UsageSettingsPage services={services} />
                      ) : settingsPage === 'profile' ? (
                        active &&
                        activeView === 'settings' && (
                          <ProfileSettingsPage
                            services={services}
                            nickname={nickname}
                            avatarUrl={avatarUrl}
                            onEdit={() => setProfileOpen(true)}
                          />
                        )
                      ) : settingsPage === 'disclaimer' ? (
                        <DisclaimerSettingsPage />
                      ) : settingsPage === 'general' ? (
                        <GeneralSettingsPage
                          services={services}
                          active={active && activeView === 'settings'}
                          modelSettings={chat.modelSettings}
                          modelServices={chat.modelServices}
                          loadingModels={chat.isLoading}
                          onOpenModelSettings={() => setSettingsPage('models')}
                          onDefaultPermissionChange={chat.updateDefaultPermission}
                        />
                      ) : settingsPage === 'memory' ? (
                        <MemorySettingsPage services={services} onOpenSession={selectSession} />
                      ) : settingsPage === 'preferences' ? (
                        <PreferencesSettingsPage services={services} />
                      ) : settingsPage === 'appearance' ? (
                        <AppearanceSettingsPage />
                      ) : (
                        <ModelSettingsPage
                          isLoading={chat.isLoading}
                          isSaving={isSavingModelSettings}
                          onSave={(input) =>
                            mutateModelSettings(() => services.saveModelSettings(input))
                          }
                          onSelect={(profileId, offeringId) =>
                            mutateModelSettings(() =>
                              services.selectModelProfile(profileId, offeringId),
                            )
                          }
                          onRemove={(profileId) =>
                            mutateModelSettings(() => services.removeModelProfile(profileId))
                          }
                          onRefreshPluginProvider={(providerId) =>
                            mutateModelSettings(async () => {
                              const next = await services.refreshPluginModelProvider(providerId);
                              await chat.refreshModelCatalog();
                              return next;
                            })
                          }
                          onSetPluginDefaultModel={(profileId, offeringId) =>
                            mutateModelSettings(() =>
                              services.setPluginModelDefault(profileId, offeringId),
                            )
                          }
                          vendors={chat.modelServices}
                          openRevision={settingsOpenRevision}
                          settings={chat.modelSettings}
                        />
                      )}
                    </div>
                  )}
                  {active && activeView === 'moments' && (
                    <Suspense fallback={null}>
                      <MomentsFeed
                        services={services}
                        cards={chat.characters}
                        nickname={nickname}
                        avatarUrl={avatarUrl}
                        onSettings={() => openMomentsSettings('moments')}
                        onManageMembers={() => openMomentsSettings('moments-members')}
                        onBack={() => setActiveView('workspace')}
                      />
                    </Suspense>
                  )}
                  {hasOpenedAutomations && (
                    <div
                      className="workspace-single-surface"
                      data-inactive={activeView !== 'automations'}
                      inert={activeView !== 'automations'}
                    >
                      <AutomationsPage
                        requested={automationTarget}
                        onOpenOwner={(id) => onOpenTeamConversation(privateId(id))}
                        onOpenGroupMessage={onOpenTeamConversation}
                        active={active && activeView === 'automations'}
                        onOpenSession={selectSession}
                        services={services}
                      />
                    </div>
                  )}
                  <div
                    className="workspace-workbench"
                    data-inactive={activeView !== 'workspace'}
                    inert={activeView !== 'workspace'}
                  >
                    <Group
                      className="workspace-content-layout"
                      data-details-collapsed={detailsCollapsed}
                      defaultLayout={
                        workspaceLayout.defaultLayout ??
                        (modeConfig.detailsInitiallyOpen
                          ? { chat: 50, details: 50 }
                          : { chat: 100, details: 0 })
                      }
                      id={`limea-workspace-v2${conversationMode === 'work' ? '' : `-${conversationMode}`}`}
                      onLayoutChanged={(layout, meta) => {
                        workspaceLayout.onLayoutChanged(layout, meta);
                        const detailsSize = layout.details;
                        if (detailsSize !== undefined && detailsSize > 0) {
                          lastDetailsSize.current = detailsSize;
                          expandedWorkspaceLayout.onLayoutChanged(layout, meta);
                        }
                      }}
                      orientation="horizontal"
                    >
                      <Panel
                        className="workspace-panel workspace-chat-slot"
                        defaultSize="50%"
                        id="chat"
                        minSize="360px"
                      >
                        <section
                          aria-label={t('chat.workspace')}
                          className="workspace-chat"
                          data-ask-active={askActive ? 'true' : undefined}
                          ref={setRequestContainer}
                          tabIndex={-1}
                        >
                          <header className="chat-header" data-welcome={isWelcome}>
                            <div className="chat-header-title">
                              <Citrus aria-hidden="true" className="chat-title-icon size-icon-md" />
                              <CharacterAvatar
                                src={assistantAvatarUrl}
                                className="chat-message-avatar chat-header-avatar"
                              />
                              <span title={headerSession?.workspaceRoot ?? undefined}>
                                {headerSession?.title ?? t('chat.newSession')}
                              </span>
                            </div>
                            <div className="chat-header-status">
                              {nativeWorkControls && modeConfig.sessionStatus && (
                                <SandboxStatus
                                  services={services}
                                  active={active && activeView === 'workspace'}
                                />
                              )}
                            </div>
                            <div className="chat-header-actions">
                              {nativeWorkControls && modeConfig.sessionStatus && (
                                <SessionStatusToggle
                                  active={hasSessionStatusActivity}
                                  onToggle={() => setStatusPanelOpen((value) => !value)}
                                  open={statusPanelOpen}
                                />
                              )}
                            </div>
                          </header>
                          {isWelcome ? (
                            <div className="chat-welcome">
                              {messageList}
                              {composer}
                            </div>
                          ) : (
                            <>
                              {messageList}
                              {composer}
                            </>
                          )}
                          <div className="chat-question-layer">
                            <ToolQuestionPrompt
                              services={services}
                              sessionId={chat.activeSessionId}
                              running={chat.isRunning}
                              runId={chat.activeRunId}
                              onStop={() => {
                                void chat.stopRun();
                              }}
                              onStopDelegated={() => void stopWorkSession()}
                              onActiveChange={setAskActive}
                              onQuizContinueChange={setQuizContinueRunId}
                              onOpenDelegatedRole={(id) => onOpenTeamConversation(privateId(id))}
                            />
                          </div>
                          {requestDetails &&
                            requestContainer &&
                            requestDetails.sessionId === chat.activeSessionId &&
                            active &&
                            activeView === 'workspace' && (
                              <ModelRequestDetails
                                key={`${requestDetails.sessionId}/${requestDetails.runId}`}
                                services={services}
                                identity={requestDetails}
                                container={requestContainer}
                                revision={
                                  latestRequest?.runId === requestDetails.runId
                                    ? latestRequest.revision
                                    : 0
                                }
                                trigger={requestTrigger.current}
                                onClose={() => setRequestDetails(null)}
                              />
                            )}
                          {nativeWorkControls && active && statusPanelOpen && !isWelcome && (
                            <SessionStatusPanel
                              branchActions={branchActions}
                              commitActions={commitActions}
                              graphActions={graphActions}
                              container={requestContainer}
                              data={sessionStatus}
                              onOpenBrowser={openBrowser}
                              onOpenTerminal={openTerminal}
                              onOpenJob={(executionId) => {
                                if (!chat.activeSessionId) return;
                                setCommandNavigationError(false);
                                setCommandNavigation({
                                  sessionId: chat.activeSessionId,
                                  executionId,
                                  requestId: crypto.randomUUID(),
                                });
                                setStatusPanelOpen(false);
                              }}
                              onOpenAgent={openAgent}
                              onOpenAgents={() => openAgent(null)}
                              onClose={() => setStatusPanelOpen(false)}
                              workspaceRoot={statusWorkspaceRoot}
                            />
                          )}
                        </section>
                      </Panel>
                      <Separator className="workspace-separator" disabled={detailsCollapsed} />
                      <Panel
                        aria-hidden={detailsCollapsed}
                        className="workspace-panel workspace-details-slot"
                        collapsible
                        collapsedSize="0px"
                        defaultSize="50%"
                        id="details"
                        inert={detailsCollapsed}
                        maxSize="60%"
                        minSize="220px"
                        onResize={(size, _id, previous) => {
                          if (previous && previous.inPixels > 0 && size.inPixels === 0) {
                            setFileNavigation(null);
                          }
                          if (!previous || (size.inPixels === 0) !== (previous.inPixels === 0))
                            setDetailsCollapsed(size.inPixels === 0);
                        }}
                        panelRef={detailsPanelRef}
                      >
                        <RightWorkspacePanel
                          terminalNavigation={terminalNavigation}
                          onTerminalNavigationComplete={finishTerminalNavigation}
                          terminalWorkspaceRoot={chat.activeSession?.workspaceRoot ?? null}
                          browserNavigation={browserNavigation}
                          onBrowserNavigationComplete={finishBrowserNavigation}
                          agents={agents}
                          agentNavigation={agentNavigation}
                          onAgentNavigationComplete={finishAgentNavigation}
                          sideChatNavigation={sideChatNavigation}
                          onSideChatNavigationComplete={finishSideChatNavigation}
                          onNavigationIntent={() => {
                            commandNavigationEpoch.current++;
                          }}
                          busy={chat.isRunning || chat.isSending}
                          characterName={chat.activeCharacterName}
                          characterAvatar={assistantAvatarUrl}
                          characterId={chat.activeCharacterId}
                          townCharacters={chat.characters}
                          onStartPluginRun={(toolName, message) =>
                            chat.sendMessage(message, undefined, toolName)
                          }
                          onReveal={() => detailsPanelRef.current?.expand()}
                          conversationMode={conversationMode}
                          onManagePlugins={() => {
                            setSettingsPage('plugins');
                            openSettings();
                          }}
                          onInsertDraftText={insertDraftText}
                          draftId={chat.workspaceChoice.draft.id}
                          onInsertPrompt={insertPrompt}
                          availableEntries={modeConfig.panels}
                          key={JSON.stringify([
                            chat.activeSessionId,
                            chat.activeSession?.workspaceId ??
                              chat.workspaceChoice.draft.workspace?.workspaceId ??
                              chat.workspaceChoice.selection?.defaultWorkspace.workspaceId,
                          ])}
                          sessionId={chat.activeSessionId}
                          messages={chat.messages}
                          changes={
                            changesDetails?.sessionId === chat.activeSessionId
                              ? changesDetails
                              : null
                          }
                          changesRefresh={
                            changesDetails?.sessionId === fileChanges.card?.sessionId &&
                            changesDetails?.runId === fileChanges.card?.runId
                              ? fileChanges.card
                              : null
                          }
                          onCloseChanges={() => setChangesDetails(null)}
                          pendingNavigation={
                            fileNavigation?.sessionId === chat.activeSessionId
                              ? fileNavigation
                              : null
                          }
                          onNavigationComplete={finishFileNavigation}
                          onOpenFileReference={openFileReference}
                          imageNavigation={
                            imageNavigation?.input.sessionId === chat.activeSessionId
                              ? imageNavigation
                              : null
                          }
                          onImageNavigationComplete={() => setImageNavigation(null)}
                          services={services}
                          workspace={
                            chat.activeSession?.workspaceId && chat.activeSession.workspaceRoot
                              ? {
                                  workspaceId: chat.activeSession.workspaceId,
                                  root: chat.activeSession.workspaceRoot,
                                  kind: 'project',
                                  visible: true,
                                  lastSelectedAt: 0,
                                }
                              : (chat.workspaceChoice.draft.workspace ??
                                chat.workspaceChoice.selection?.defaultWorkspace ??
                                null)
                          }
                          active={active && activeView === 'workspace' && !detailsCollapsed}
                        />
                      </Panel>
                    </Group>
                    <SidebarToggle
                      collapsed={detailsCollapsed}
                      onToggle={toggleDetails}
                      side="right"
                    />
                  </div>
                </div>
              </div>
            </div>
            <UserProfileDialog
              container={activeView === 'settings' ? settingsContainer : requestContainer}
              open={active && profileOpen}
              services={services}
              avatarUrl={avatarUrl}
              onAvatarChange={onAvatarChange}
              onOpenChange={setProfileOpen}
              onSaved={(profile) => onNicknameChange(profile.nickname)}
            />
          </main>
        </TooltipProvider>
      </AttachmentServicesContext.Provider>
    </CommandUiContext.Provider>
  );
}
