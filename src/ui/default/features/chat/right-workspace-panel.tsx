import { ComputerPanel } from './computer/computer-ui';
import { Monitor } from 'lucide-react';
import type { PluginPromptDraft } from '@limea/plugin-api/browser';
import { TerminalPanel } from './terminal/terminal-panel';
import type { BrowserNavigation } from './browser/browser-status';
import { BrowserPanel } from './browser/browser-panel';
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  Blocks,
  Bot,
  FileDiff,
  FileStack,
  Gamepad2,
  Globe2,
  Grid2X2,
  MessageCirclePlus,
  Plus,
  SquareTerminal,
  X,
} from 'lucide-react';
import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import { FileIcon } from '../../components/file-icon';
import { characterAvatarUrl } from '../../components/character-avatar';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { CharacterSummary } from '../../../../shared/contracts/character-library';
import type { Workspace } from '../../../../shared/contracts/workspaces';
import type { FileNavigationRequest } from '../../../../shared/file-reference';
import type { OpenFileReference } from '../../components/ai-elements/file-reference-context';
import type { MessageImageNavigation } from '../../../../shared/contracts/local-images';
import type { FileChangeCard } from '../../../../shared/contracts/file-changes';
import type { ChatMessage } from '../../../../shared/contracts/chat';
import type { AgentSnapshot } from '../../../../shared/contracts/subagents';
import type { SubagentNavigation } from './subagent-context';
import type { FileChangeDetailsIdentity } from './file-change-details';
import { LocalImageHostContext } from '../../components/ai-elements/local-image';
import { SubagentsPanel } from './subagents-panel';
import { SideChatPanel, type SideChatFocus } from './side-chat-panel';
import {
  isActiveConversationMode,
  panelAvailableInMode,
  type ConversationMode,
} from '../../../../shared/conversation-modes';
import { PluginLauncher } from './plugin-launcher';
import { PluginWorkspacePanel } from '../../../../plugins/renderer/workspace-panel';
import type { PluginPanelView } from '../../../../shared/contracts/plugin-panels';
import { pluginPanelIconUrl, usePluginTabPanels } from './use-plugin-tab-panels';
import { FileViewController } from './files/file-view-controller';
import {
  WORKSPACE_ENTRY_IDS,
  filePanelTab,
  imagePanelTab,
  pluginPanelTab,
  tabAfterClose,
  workspacePanelTabs,
  type WorkspaceEntry,
  type WorkspacePanelTab,
} from './workspace-panel-tabs';
import './workspace-panel-tabs.css';

const ENTRY_ICONS = {
  files: { fallback: FileStack, name: 'workspace' },
  conversation: { fallback: MessageCirclePlus, name: 'side-chat' },
  computer: { fallback: Monitor, name: 'browser-control' },
  browser: { fallback: Globe2, name: 'browser-control' },
  terminal: { fallback: SquareTerminal, name: 'terminal' },
  review: { fallback: FileDiff, name: 'review' },
  miniApp: { fallback: Grid2X2, name: 'plugins' },
  miniGame: { fallback: Gamepad2, name: 'game-center' },
  subagents: { fallback: Bot, name: 'subagent' },
} as const;
const loadFiles = () => import('./files/file-workspace');
const loadChanges = () => import('./file-change-details');
const FileChangeDetails = lazy(() =>
  loadChanges().then((module) => ({ default: module.FileChangeDetails })),
);
const LatestFileChangeDetails = lazy(() =>
  loadChanges().then((module) => ({ default: module.LatestFileChangeDetails })),
);
type PreviewNavigation = Omit<FileNavigationRequest, 'sessionId'>;

export function RightWorkspacePanel({
  active = true,
  conversationMode,
  onManagePlugins,
  onInsertDraftText,
  busy = false,
  characterName = null,
  characterAvatar = null,
  characterId = null,
  townCharacters,
  onStartPluginRun,
  draftId,
  onInsertPrompt,
  onReveal,
  availableEntries = WORKSPACE_ENTRY_IDS,
  services,
  workspace,
  sessionId,
  terminalWorkspaceRoot,
  terminalNavigation,
  onTerminalNavigationComplete,
  messages,
  changes,
  changesRefresh,
  onCloseChanges,
  pendingNavigation,
  onOpenFileReference,
  onNavigationComplete,
  imageNavigation,
  onImageNavigationComplete,
  agents = { tasks: [], waiting: false, cursor: 0 },
  browserNavigation,
  onBrowserNavigationComplete,
  agentNavigation,
  onAgentNavigationComplete,
  sideChatNavigation,
  onSideChatNavigationComplete,
  onNavigationIntent,
}: {
  active?: boolean;
  draftId?: string | undefined;
  onInsertPrompt?: ((prompt: PluginPromptDraft, draftId: string) => boolean) | undefined;
  busy?: boolean;
  characterName?: string | null;
  characterAvatar?: string | null;
  characterId?: string | null;
  townCharacters?: readonly CharacterSummary[];
  onStartPluginRun?: (toolName: string, message: string) => Promise<boolean>;
  onReveal?: () => void;
  conversationMode: ConversationMode;
  onManagePlugins: () => void;
  onInsertDraftText?: (text: string, sessionId: string) => boolean;
  availableEntries?: readonly WorkspaceEntry[];
  services: DesktopApi;
  workspace: Workspace | null;
  sessionId: string | null;
  terminalNavigation?: { sessionId: string; terminalId: string; requestId: string } | null;
  onTerminalNavigationComplete?: (requestId: string) => void;
  terminalWorkspaceRoot?: string | null;
  messages: ChatMessage[];
  changes: { sessionId: string; runId: string; path?: string } | null;
  changesRefresh: FileChangeCard | null;
  onCloseChanges: () => void;
  pendingNavigation: FileNavigationRequest | null;
  onOpenFileReference: OpenFileReference;
  onNavigationComplete: (navigationId: string) => void;
  imageNavigation?: MessageImageNavigation | null;
  onImageNavigationComplete?: () => void;
  agents?: AgentSnapshot;
  browserNavigation?: BrowserNavigation | null;
  onBrowserNavigationComplete?: (requestId: string) => void;
  agentNavigation?: SubagentNavigation | null;
  onAgentNavigationComplete?: (requestId: string) => void;
  /** 在主聊消息上点“在侧边问”：打开侧边对话标签并选中该消息。 */
  sideChatNavigation?: { sessionId: string; focus: SideChatFocus | null; requestId: string } | null;
  onSideChatNavigationComplete?: (requestId: string) => void;
  onNavigationIntent?: () => void;
}) {
  const { t } = useTranslation('shell');
  const controller = useMemo(() => new FileViewController(services.files), [services.files]);
  const files = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [entries, setEntries] = useState<WorkspaceEntry[]>([]);
  const pluginPanels = usePluginTabPanels(services, conversationMode);
  const townResidentAvatars = useMemo(() => {
    if (!townCharacters || !pluginPanels.some((panel) => panel.readsTownResidentAvatars)) {
      return undefined;
    }
    const avatars = new Map<string, string>();
    for (const { characterId, avatar } of townCharacters) {
      const source = characterAvatarUrl({ mode: 'custom', avatar });
      if (source) avatars.set(characterId, source);
    }
    return avatars;
  }, [pluginPanels, townCharacters]);
  const [pluginTabIds, setPluginTabIds] = useState<string[]>([]);
  // 主聊调用插件工具时，用户正在看其他标签则只标记更新，不抢焦点。
  const [updatedTabs, setUpdatedTabs] = useState<ReadonlySet<string>>(() => new Set());
  // 停用、移除或换模式后不再可用的面板随插件列表一起移出标签栏，实例由面板组件撤销。
  const openPluginTabs = pluginTabIds.flatMap((id) => {
    const panel = pluginPanels.find((item) => item.id === id);
    return panel ? [panel] : [];
  });
  // 标注 API 逐层传进文件工作区；这里固定引用，避免每次渲染都触发面板重新载入。
  const annotationApi = useMemo(
    () => ({
      getImageAnnotation: services.getImageAnnotation,
      saveImageAnnotation: services.saveImageAnnotation,
      planImageAnnotationInsert: services.planImageAnnotationInsert,
    }),
    [services],
  );

  const [agentTaskId, setAgentTaskId] = useState<string | null>(null);
  const [sideChatFocus, setSideChatFocus] = useState<SideChatFocus | null>(null);
  const [sideChatRefresh, setSideChatRefresh] = useState<string>();
  const clearSideChatFocus = useCallback(() => {
    onNavigationIntent?.();
    setSideChatFocus(null);
  }, [onNavigationIntent]);
  const [agentChanges, setAgentChanges] = useState<FileChangeDetailsIdentity | null>(null);
  const [selected, setSelected] = useState<WorkspacePanelTab | null>(null);
  const [imageTabs, setImageTabs] = useState<Extract<WorkspacePanelTab, { kind: 'image' }>[]>([]);
  useEffect(() => {
    if (!active || !imageNavigation || imageNavigation.input.sessionId !== sessionId) return;
    const tab = imagePanelTab(imageNavigation.input, imageNavigation.snapshot);
    setImageTabs((tabs) => [...tabs.filter((item) => item.id !== tab.id), tab].slice(-12));
    setSelected(tab);
    onImageNavigationComplete?.();
  }, [active, imageNavigation, sessionId, onImageNavigationComplete]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [localNavigation, setLocalNavigation] = useState<PreviewNavigation | null>(null);
  const navigation = pendingNavigation ?? localNavigation;
  const navigationRef = useRef(navigation);
  navigationRef.current = navigation;
  const handledNavigation = useRef<string | null>(null);
  const panel = useRef<HTMLElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const failedNavigation = useRef<PreviewNavigation | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [loadRevision, setLoadRevision] = useState(0);
  const [FileWorkspace, setFileWorkspace] = useState<
    (typeof import('./files/file-workspace'))['FileWorkspace'] | null
  >(null);
  const fileSelected = selected?.kind === 'file';
  const imageSelected = selected?.kind === 'image';
  const fileActive = active && (fileSelected || imageSelected || selected?.id === 'files');
  const selectedPath = fileSelected ? controller.resolvePath(selected.path) : null;
  const selectedId = selectedPath ? filePanelTab(selectedPath).id : (selected?.id ?? '');
  const focusRef = useRef({ active, selectedId });
  focusRef.current = { active, selectedId };
  useEffect(() => {
    if (!active || !updatedTabs.has(selectedId)) return;
    setUpdatedTabs((current) => {
      const next = new Set(current);
      next.delete(selectedId);
      return next;
    });
  }, [active, selectedId, updatedTabs]);
  const paths =
    selectedPath && !files.tabs.includes(selectedPath) ? [...files.tabs, selectedPath] : files.tabs;
  const tabs = [
    ...workspacePanelTabs(
      entries,
      paths,
      openPluginTabs.map((panel) => panel.id),
    ),
    ...imageTabs,
  ];
  const hasFileResources = entries.includes('files') || paths.length > 0 || imageTabs.length > 0;
  const fileSurface = useRef({ id: 'files', mode: 'browser' as 'browser' | 'preview' });
  if (fileSelected || imageSelected || selected?.id === 'files')
    fileSurface.current = {
      id: selectedId,
      mode: fileSelected || imageSelected ? 'preview' : 'browser',
    };

  const finishNavigation = useCallback(
    (id: string) => {
      setLocalNavigation((current) => (current?.navigationId === id ? null : current));
      onNavigationComplete(id);
    },
    [onNavigationComplete],
  );
  const openEntry = useCallback(
    (id: WorkspaceEntry, latest = true) => {
      const pending = navigationRef.current;
      if (pending) {
        controller.cancelNavigation();
        finishNavigation(pending.navigationId);
      }
      if (id === 'review' && latest) {
        onCloseChanges();
        setAgentChanges(null);
      }
      setEntries((current) => (current.includes(id) ? current : [...current, id]));
      setSelected({ kind: 'entry', id });
      setMenuOpen(false);
    },
    [controller, finishNavigation, onCloseChanges],
  );
  const openPluginTab = useCallback(
    (panelId: string) => {
      const pending = navigationRef.current;
      if (pending) {
        controller.cancelNavigation();
        finishNavigation(pending.navigationId);
      }
      setPluginTabIds((current) => (current.includes(panelId) ? current : [...current, panelId]));
      setSelected(pluginPanelTab(panelId));
      setMenuOpen(false);
    },
    [controller, finishNavigation],
  );
  useEffect(() => {
    const available = new Set(pluginPanels.map((panel) => panel.id));
    setPluginTabIds((current) => {
      const next = current.filter((id) => available.has(id));
      return next.length === current.length ? current : next;
    });
    setSelected((current) =>
      current?.kind === 'plugin' && !available.has(current.panelId) ? null : current,
    );
  }, [pluginPanels]);
  useEffect(() => {
    if (
      active &&
      browserNavigation?.sessionId === sessionId &&
      availableEntries.includes('browser')
    )
      openEntry('browser');
  }, [active, browserNavigation, sessionId, availableEntries, openEntry]);
  useEffect(() => {
    if (
      active &&
      terminalNavigation?.sessionId === sessionId &&
      availableEntries.includes('terminal')
    )
      openEntry('terminal');
  }, [active, terminalNavigation, sessionId, availableEntries, openEntry]);
  const [autoOpenTool, setAutoOpenTool] = useState<string>();
  useEffect(() => {
    if (
      !active ||
      !agentNavigation ||
      agentNavigation.sessionId !== sessionId ||
      !availableEntries.includes('subagents')
    )
      return;
    setAgentTaskId(agentNavigation.taskId);
    openEntry('subagents');
    onAgentNavigationComplete?.(agentNavigation.requestId);
  }, [active, agentNavigation, sessionId, availableEntries, openEntry, onAgentNavigationComplete]);
  useEffect(() => {
    if (
      !active ||
      !sideChatNavigation ||
      sideChatNavigation.sessionId !== sessionId ||
      !availableEntries.includes('conversation')
    )
      return;
    setSideChatFocus(sideChatNavigation.focus);
    setSideChatRefresh(sideChatNavigation.requestId);
    openEntry('conversation');
    onSideChatNavigationComplete?.(sideChatNavigation.requestId);
  }, [
    active,
    sideChatNavigation,
    sessionId,
    availableEntries,
    openEntry,
    onSideChatNavigationComplete,
  ]);
  const openedPluginRun = useRef<string | null>(null);
  const latestMessage = messages.at(-1);
  const latestRunId = latestMessage?.runId;
  const activePluginTool = busy
    ? latestMessage?.parts?.find((part) => part.tool?.name.startsWith('plugin_'))?.tool?.name
    : undefined;
  const revealRef = useRef(onReveal);
  revealRef.current = onReveal;
  useEffect(() => {
    if (!activePluginTool || !latestRunId || openedPluginRun.current === latestRunId) return;
    let disposed = false;
    void services
      .getPluginSettings()
      .then((settings) => {
        if (disposed) return;
        const panel = settings.plugins
          .flatMap((plugin) => plugin.panels ?? [])
          .find((panel) => panel.tools?.some((tool) => tool.name === activePluginTool));
        if (panel?.placement === 'tab') {
          if (!panelAvailableInMode(panel, conversationMode)) return;
          openedPluginRun.current = latestRunId;
          const tabId = pluginPanelTab(panel.id).id;
          const focus = focusRef.current;
          if (focus.active && focus.selectedId && focus.selectedId !== tabId) {
            setPluginTabIds((current) =>
              current.includes(panel.id) ? current : [...current, panel.id],
            );
            setUpdatedTabs((current) => new Set(current).add(tabId));
            return;
          }
          openPluginTab(panel.id);
          revealRef.current?.();
          return;
        }
        if (
          !panel ||
          panel.placement === 'teamOffice' ||
          !availableEntries.includes(panel.placement) ||
          !panel.modes.includes(conversationMode)
        )
          return;
        openedPluginRun.current = latestRunId;
        setAutoOpenTool(activePluginTool);
        openEntry(panel.placement);
        revealRef.current?.();
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [
    activePluginTool,
    latestRunId,
    services,
    availableEntries,
    conversationMode,
    openEntry,
    openPluginTab,
  ]);
  const previousChanges = useRef<typeof changes>(null);
  useEffect(() => {
    if (changes && changes !== previousChanges.current) {
      setAgentChanges(null);
      openEntry('review', false);
    }
    previousChanges.current = changes;
  }, [changes, openEntry]);
  useEffect(() => {
    if (
      !active ||
      !navigation ||
      navigation.workspaceId !== workspace?.workspaceId ||
      handledNavigation.current === navigation.navigationId
    )
      return;
    handledNavigation.current = navigation.navigationId;
    setSelected(filePanelTab(navigation.reference.relativePath));
  }, [active, navigation, workspace?.workspaceId]);

  const openFile = useCallback(
    (path: string, reveal = false) => {
      setSelected(filePanelTab(path));
      const pending = navigationRef.current;
      if (pending) finishNavigation(pending.navigationId);
      if (fileActive && controller.getSnapshot().status === 'ready') {
        void (reveal ? controller.revealFile(path) : controller.openFile(path));
      } else if (workspace) {
        setLocalNavigation({
          navigationId: crypto.randomUUID(),
          workspaceId: workspace.workspaceId,
          reference: { relativePath: path },
        });
      }
    },
    [controller, fileActive, finishNavigation, workspace],
  );
  function activateTab(tab: WorkspacePanelTab) {
    if (tab.kind === 'file') openFile(tab.path);
    else if (tab.kind === 'image' || tab.kind === 'plugin') setSelected(tab);
    else openEntry(tab.id, false);
  }
  const [terminalCloseError, setTerminalCloseError] = useState(false);
  async function closeTab(tab: WorkspacePanelTab) {
    if (tab.kind === 'entry' && tab.id === 'terminal' && sessionId) {
      try {
        await services.terminalRequest({ action: 'closeAll', sessionId });
        setTerminalCloseError(false);
      } catch {
        setTerminalCloseError(true);
        return;
      }
    }
    const next = tabAfterClose(tabs, selectedId, tab.id);
    if (tab.kind === 'file') controller.closeFile(tab.path, false);
    else if (tab.kind === 'image')
      setImageTabs((tabs) => tabs.filter((item) => item.id !== tab.id));
    else if (tab.kind === 'plugin')
      setPluginTabIds((ids) => ids.filter((id) => id !== tab.panelId));
    else {
      setEntries((current) => current.filter((id) => id !== tab.id));
      if (tab.id === 'review') onCloseChanges();
    }
    if (selectedId === tab.id) {
      if (next) activateTab(next);
      else {
        const pending = navigationRef.current;
        if (pending) finishNavigation(pending.navigationId);
        setSelected(null);
      }
      requestAnimationFrame(() =>
        (
          strip.current?.querySelector<HTMLElement>('[role="tab"][data-state="active"]') ??
          panel.current?.querySelector<HTMLElement>('.details-launcher-entry')
        )?.focus(),
      );
    }
  }
  useEffect(() => {
    if (!active || !hasFileResources) return;
    let subscribed = true;
    void loadFiles()
      .then((module) => {
        if (subscribed) {
          setFileWorkspace(() => module.FileWorkspace);
          setLoadError(false);
        }
      })
      .catch(() => {
        if (!subscribed) return;
        setLoadError(true);
      });
    return () => {
      subscribed = false;
    };
  }, [active, hasFileResources, loadRevision]);
  useEffect(() => {
    if (loadError && navigation) {
      failedNavigation.current = navigation;
      finishNavigation(navigation.navigationId);
    }
  }, [loadError, navigation, finishNavigation]);
  useEffect(() => () => controller.dispose(), [controller]);
  useEffect(() => {
    const root = strip.current;
    if (!active || !root) return;
    const reveal = () =>
      root
        .querySelector('[role="tab"][data-state="active"]')
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(root);
    return () => observer.disconnect();
  }, [active, selectedId, tabs.length]);
  const title = (tab: WorkspacePanelTab) =>
    tab.kind === 'plugin'
      ? (pluginPanels.find((panel) => panel.id === tab.panelId)?.name ?? tab.panelId)
      : tab.kind !== 'entry'
        ? (tab.path.split(/[\\/]/).at(-1) ?? tab.path) +
          (tab.kind === 'image' ? ` · ${t('files.image.snapshot')}` : '')
        : t(`chat.workspaceLauncher.${tab.id}.title`);
  return (
    <aside aria-label={t('chat.rightPanel')} className="workspace-details" ref={panel}>
      <Tabs
        className="workspace-tabs"
        value={selectedId}
        onValueChange={(id) => {
          onNavigationIntent?.();
          const target = tabs.find((tab) => tab.id === id);
          if (target) activateTab(target);
        }}
      >
        {tabs.length > 0 && (
          <header className="workspace-tabs-header">
            <div className="workspace-tabs-scroll" ref={strip}>
              <TabsList className="workspace-tabs-list" aria-label={t('chat.panelTabs.label')}>
                {tabs.map((tab) => {
                  return (
                    <div
                      className="workspace-tab"
                      key={tab.id}
                      onMouseDown={(event) => {
                        if (event.button === 1) event.preventDefault();
                      }}
                      onAuxClick={(event) => {
                        if (event.button === 1) {
                          event.preventDefault();
                          void closeTab(tab);
                        }
                      }}
                    >
                      <TabsTrigger
                        className="workspace-tab-trigger"
                        value={tab.id}
                        title={tab.kind === 'file' || tab.kind === 'image' ? tab.path : title(tab)}
                        aria-label={
                          updatedTabs.has(tab.id)
                            ? t('chat.panelTabs.updated', { name: title(tab) })
                            : title(tab)
                        }
                        data-updated={updatedTabs.has(tab.id) || undefined}
                        onKeyDown={(event) => {
                          if (event.key === 'Delete') {
                            event.preventDefault();
                            void closeTab(tab);
                          }
                        }}
                      >
                        {tab.kind === 'plugin' ? (
                          <PluginTabIcon
                            panel={pluginPanels.find((panel) => panel.id === tab.panelId)}
                          />
                        ) : tab.kind !== 'entry' ? (
                          <FileIcon path={tab.path} size={14} />
                        ) : (
                          <ScrapbookIcon {...ENTRY_ICONS[tab.id]} size={14} aria-hidden="true" />
                        )}
                        <span>{title(tab)}</span>
                      </TabsTrigger>
                      <Button
                        className="workspace-tab-close"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={t('chat.panelTabs.close', { name: title(tab) })}
                        onClick={() => void closeTab(tab)}
                      >
                        <X size={12} aria-hidden="true" />
                      </Button>
                    </div>
                  );
                })}
              </TabsList>
            </div>
            <Popover open={menuOpen} onOpenChange={setMenuOpen}>
              <PopoverTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('chat.panelTabs.add')}
                  title={t('chat.panelTabs.add')}
                >
                  <Plus aria-hidden="true" />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="workspace-tab-menu" align="end">
                <WorkspaceEntries
                  entries={availableEntries}
                  plugins={pluginPanels}
                  onOpen={openEntry}
                  onOpenPlugin={openPluginTab}
                />
              </PopoverContent>
            </Popover>
          </header>
        )}
        <div className="workspace-tab-stack">
          {!tabs.length && (
            <div className="details-launcher">
              <div className="details-launcher-content">
                <h2 className="details-launcher-heading">{t('chat.workspaceLauncher.start')}</h2>
                {active && (
                  <WorkspaceEntries
                    entries={availableEntries}
                    plugins={pluginPanels}
                    onOpen={openEntry}
                    onOpenPlugin={openPluginTab}
                  />
                )}
              </div>
            </div>
          )}
          {hasFileResources && (
            <TabsContent
              value={fileSurface.current.id}
              forceMount
              className="workspace-tab-panel"
              data-active={fileActive}
              aria-hidden={!fileActive}
              inert={!fileActive}
            >
              {FileWorkspace ? (
                <FileWorkspace
                  controller={controller}
                  active={fileActive}
                  mode={fileSurface.current.mode}
                  selectedFilePath={selectedPath}
                  onOpenFile={openFile}
                  workspace={workspace}
                  pendingNavigation={navigation}
                  onNavigationComplete={finishNavigation}
                  snapshot={selected?.kind === 'image' ? selected : undefined}
                  getMessageImage={services.getMessageImage}
                  annotations={annotationApi}
                  onInsertText={onInsertDraftText}
                  draftSessionId={sessionId}
                />
              ) : (
                <div className="file-workspace-loading" role="status">
                  <span>{t(loadError ? 'files.error' : 'files.loading')}</span>
                  {loadError && (
                    <Button
                      variant="ghost"
                      onClick={() => {
                        const failed = failedNavigation.current;
                        if (failed)
                          setLocalNavigation({ ...failed, navigationId: crypto.randomUUID() });
                        setLoadError(false);
                        setLoadRevision((value) => value + 1);
                      }}
                    >
                      {t('files.retry')}
                    </Button>
                  )}
                </div>
              )}
            </TabsContent>
          )}
          {entries.includes('review') && (
            <TabsContent
              value="review"
              forceMount
              className="workspace-tab-panel"
              data-active={active && selectedId === 'review'}
              aria-hidden={!active || selectedId !== 'review'}
              inert={!active || selectedId !== 'review'}
            >
              <Suspense
                fallback={
                  <p className="file-change-empty" role="status">
                    {t('chat.fileChanges.loading')}
                  </p>
                }
              >
                {agentChanges || changes ? (
                  <FileChangeDetails
                    services={services}
                    identity={(agentChanges ?? changes)!}
                    refreshToken={agentChanges ? null : changesRefresh}
                    active={active && selectedId === 'review'}
                  />
                ) : (
                  <LatestFileChangeDetails
                    services={services}
                    sessionId={sessionId}
                    messages={messages}
                    active={active && selectedId === 'review'}
                  />
                )}
              </Suspense>
            </TabsContent>
          )}
          {entries.includes('subagents') && (
            <TabsContent
              value="subagents"
              forceMount
              className="workspace-tab-panel"
              data-active={active && selectedId === 'subagents'}
              aria-hidden={!active || selectedId !== 'subagents'}
              inert={!active || selectedId !== 'subagents'}
            >
              <LocalImageHostContext.Provider
                value={{
                  generated: services.getGeneratedImage,
                  get: services.getMessageImage,
                  open: (input, snapshot) => {
                    const tab = imagePanelTab(input, snapshot);
                    setImageTabs((tabs) =>
                      [...tabs.filter((item) => item.id !== tab.id), tab].slice(-12),
                    );
                    setSelected(tab);
                  },
                }}
              >
                <SubagentsPanel
                  services={services}
                  sessionId={sessionId}
                  snapshot={agents}
                  active={active && selectedId === 'subagents'}
                  taskId={agentTaskId}
                  onSelect={setAgentTaskId}
                  onOpenChanges={(identity) => {
                    setAgentChanges(identity);
                    openEntry('review', false);
                  }}
                  onOpenFileReference={
                    workspace && sessionId
                      ? (reference, _childSessionId, application) => {
                          if (application) {
                            if (
                              focusRef.current.active &&
                              focusRef.current.selectedId === 'subagents'
                            )
                              onOpenFileReference(reference, sessionId, application);
                            return;
                          }
                          setLocalNavigation({
                            navigationId: crypto.randomUUID(),
                            workspaceId: workspace.workspaceId,
                            reference,
                          });
                          setSelected(filePanelTab(reference.relativePath));
                        }
                      : undefined
                  }
                />
              </LocalImageHostContext.Provider>
            </TabsContent>
          )}
          {entries
            .filter((id) => id !== 'files' && id !== 'review' && id !== 'subagents')
            .map((id) => {
              return (
                <TabsContent
                  key={id}
                  value={id}
                  forceMount
                  className="workspace-tab-panel"
                  data-active={active && selectedId === id}
                  aria-hidden={!active || selectedId !== id}
                  inert={!active || selectedId !== id}
                >
                  {id === 'computer' ? (
                    <ComputerPanel
                      services={services}
                      sessionId={sessionId}
                      active={active && selectedId === id}
                    />
                  ) : id === 'browser' ? (
                    <BrowserPanel
                      navigation={browserNavigation ?? null}
                      onNavigationComplete={onBrowserNavigationComplete}
                      services={services}
                      sessionId={sessionId}
                      active={active && selectedId === id}
                    />
                  ) : id === 'terminal' ? (
                    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
                      {terminalCloseError && <p role="alert">{t('terminal.closeFailed')}</p>}
                      <TerminalPanel
                        navigation={terminalNavigation}
                        onNavigationComplete={onTerminalNavigationComplete}
                        services={services}
                        sessionId={sessionId}
                        active={active && selectedId === id}
                        hasWorkspace={Boolean(terminalWorkspaceRoot)}
                      />
                    </div>
                  ) : id === 'conversation' && isActiveConversationMode(conversationMode) ? (
                    <SideChatPanel
                      services={services}
                      parentSessionId={sessionId}
                      conversationMode={conversationMode}
                      active={active && selectedId === id}
                      focus={sideChatFocus}
                      refreshRequest={sideChatRefresh}
                      onClearFocus={clearSideChatFocus}
                      onInsertDraftText={onInsertDraftText}
                    />
                  ) : id === 'miniGame' || id === 'miniApp' ? (
                    <PluginLauncher
                      busy={busy}
                      characterName={characterName}
                      {...(autoOpenTool ? { autoOpenTool } : {})}
                      {...(onStartPluginRun ? { onStartRun: onStartPluginRun } : {})}
                      draftId={draftId}
                      onInsertPrompt={onInsertPrompt}
                      placement={id}
                      mode={conversationMode}
                      services={services}
                      sessionId={sessionId}
                      workspaceId={workspace?.workspaceId ?? null}
                      active={active && selectedId === id}
                      onManage={onManagePlugins}
                    />
                  ) : (
                    <div className="workspace-entry-placeholder">
                      <ScrapbookIcon {...ENTRY_ICONS[id]} aria-hidden="true" />
                      <h2>{t(`chat.workspaceLauncher.${id}.title`)}</h2>
                      <p>{t('chat.notConnected')}</p>
                      <p>{t(`chat.workspaceLauncher.${id}.description`)}</p>
                    </div>
                  )}
                </TabsContent>
              );
            })}
          {openPluginTabs.map((panel) => {
            const id = pluginPanelTab(panel.id).id;
            return (
              <TabsContent
                key={id}
                value={id}
                forceMount
                className="workspace-tab-panel"
                data-active={active && selectedId === id}
                aria-hidden={!active || selectedId !== id}
                inert={!active || selectedId !== id}
              >
                <PluginWorkspacePanel
                  panel={panel}
                  busy={busy}
                  characterName={characterName}
                  {...(conversationMode === 'chat' && panel.readsCharacterAvatar
                    ? { characterAvatar }
                    : {})}
                  {...(conversationMode === 'chat' && panel.readsCharacterTownState
                    ? { characterId }
                    : {})}
                  {...(panel.readsTownResidentAvatars && townResidentAvatars
                    ? { townResidentAvatars }
                    : {})}
                  {...(onStartPluginRun ? { onStartRun: onStartPluginRun } : {})}
                  draftId={draftId}
                  onInsertPrompt={onInsertPrompt}
                  services={services}
                  mode={conversationMode}
                  sessionId={sessionId}
                  workspaceId={workspace?.workspaceId ?? null}
                  active={active && selectedId === id}
                />
              </TabsContent>
            );
          })}
        </div>
      </Tabs>
    </aside>
  );
}

function PluginTabIcon({
  panel,
  size = 14,
}: {
  panel: PluginPanelView | undefined;
  size?: number;
}) {
  const url = panel ? pluginPanelIconUrl(panel) : null;
  return url ? (
    <img className="workspace-plugin-icon" src={url} alt="" width={size} height={size} />
  ) : (
    <Blocks size={size} aria-hidden="true" />
  );
}

function WorkspaceEntries({
  entries,
  plugins = [],
  onOpen,
  onOpenPlugin,
}: {
  entries: readonly WorkspaceEntry[];
  plugins?: readonly PluginPanelView[];
  onOpen: (entry: WorkspaceEntry) => void;
  onOpenPlugin?: (panelId: string) => void;
}) {
  const { t } = useTranslation('shell');
  return (
    <nav aria-label={t('chat.workspaceLauncher.label')} className="details-launcher-entries">
      {entries.map((id) => {
        const preload = () => {
          if (id === 'files') void loadFiles().catch(() => {});
          if (id === 'review') void loadChanges().catch(() => {});
        };
        return (
          <Button
            className="details-launcher-entry"
            key={id}
            onClick={() => onOpen(id)}
            onPointerEnter={preload}
            onFocus={preload}
            type="button"
            variant="ghost"
          >
            <ScrapbookIcon {...ENTRY_ICONS[id]} aria-hidden="true" className="size-icon-md" />
            <span className="details-launcher-entry-label">
              {t(`chat.workspaceLauncher.${id}.title`)}
            </span>
          </Button>
        );
      })}
      {onOpenPlugin &&
        plugins.map((panel) => (
          <Button
            className="details-launcher-entry"
            key={panel.id}
            data-plugin-panel={panel.id}
            onClick={() => onOpenPlugin(panel.id)}
            type="button"
            variant="ghost"
          >
            <PluginTabIcon panel={panel} size={16} />
            <span className="details-launcher-entry-label">{panel.name}</span>
          </Button>
        ))}
    </nav>
  );
}
