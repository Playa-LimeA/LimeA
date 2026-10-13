import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Group, Panel, Separator, useDefaultLayout, usePanelRef } from 'react-resizable-panels';
import { Sparkles } from 'lucide-react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { ModelSettingsView } from '../../../../shared/contracts/chat';
import { TooltipProvider } from '../../components/ui/tooltip';
import { useChatWorkspace } from './use-chat-workspace';
import { WorkspaceSidebar } from './workspace-sidebar';
import { WorkspaceTitlebar } from './workspace-titlebar';
import { SidebarToggle } from './sidebar-toggle';
import type { ConversationMode } from './mode-switch';
import { MessageList } from './message-list';
import { ChatComposer, type ComposerReasoningSelection } from './chat-composer';
import { RightWorkspacePanel } from './right-workspace-panel';
import { ModelSettingsPage } from '../settings/model-settings-page';
import { SettingsSidebar } from '../settings/settings-sidebar';

type ActiveView = 'workspace' | 'settings';

export function WorkspacePage({ services }: { services: DesktopApi }) {
  const { t } = useTranslation('shell');
  const chat = useChatWorkspace(services);
  const {
    startNewSession: startChatSession,
    selectSession: selectChatSession,
    updateModelSettings,
  } = chat;
  const selectedModel = chat.modelOptions.find(
    (option) => option.offeringId === chat.modelSettings.offeringId,
  );
  const [activeView, setActiveView] = useState<ActiveView>('workspace');
  const [hasOpenedSettings, setHasOpenedSettings] = useState(false);
  const [settingsOpenRevision, setSettingsOpenRevision] = useState(0);
  const [isSavingModelSettings, setIsSavingModelSettings] = useState(false);
  const modelSavePending = useRef(false);
  const [conversationMode, setConversationMode] = useState<ConversationMode>('work');
  // 欢迎页与对话页会重挂输入框，临时思考选择由稳定的工作区持有。
  const [reasoningSelection, setReasoningSelection] = useState<ComposerReasoningSelection>({
    key: '',
    level: '__auto__',
  });
  const detailsPanelRef = usePanelRef();
  const sidebarPanelRef = usePanelRef();
  const shellLayout = useDefaultLayout({
    id: 'limea-shell-v2',
    panelIds: ['sidebar', 'main'],
    storage: localStorage,
  });
  // The layout library remembers collapse state; retain an expanded layout as
  // well so reopening after a restart restores the user's previous width.
  const expandedShellLayout = useDefaultLayout({
    id: 'limea-shell-expanded-v1',
    panelIds: ['sidebar', 'main'],
    storage: localStorage,
  });
  const lastSidebarSize = useRef(
    shellLayout.defaultLayout?.sidebar || expandedShellLayout.defaultLayout?.sidebar || 17,
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    shellLayout.defaultLayout?.sidebar === 0,
  );
  const workspaceLayout = useDefaultLayout({
    id: 'limea-workspace-v2',
    panelIds: ['chat', 'details'],
    storage: localStorage,
  });
  const expandedWorkspaceLayout = useDefaultLayout({
    id: 'limea-workspace-expanded-v1',
    panelIds: ['chat', 'details'],
    storage: localStorage,
  });
  const lastDetailsSize = useRef(
    workspaceLayout.defaultLayout?.details || expandedWorkspaceLayout.defaultLayout?.details || 30,
  );
  const [detailsCollapsed, setDetailsCollapsed] = useState(
    workspaceLayout.defaultLayout?.details === 0,
  );
  const isWelcome = chat.messages.length === 0 && !chat.isLoadingMessages;

  const openSettings = useCallback(() => {
    setHasOpenedSettings(true);
    setSettingsOpenRevision((revision) => revision + 1);
    setActiveView('settings');
  }, []);

  const startNewSession = useCallback(() => {
    if (modelSavePending.current) return;
    setActiveView('workspace');
    startChatSession();
  }, [startChatSession]);

  const selectSession = useCallback(
    (sessionId: string) => {
      setActiveView('workspace');
      void selectChatSession(sessionId);
    },
    [selectChatSession],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 'n')
        return;
      event.preventDefault();
      startNewSession();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [startNewSession]);

  const toggleDetails = useCallback(() => {
    const panel = detailsPanelRef.current;
    if (panel?.isCollapsed()) {
      panel.resize(`${lastDetailsSize.current}%`);
    } else {
      panel?.collapse();
    }
  }, [detailsPanelRef]);

  const toggleSidebar = useCallback(() => {
    const panel = sidebarPanelRef.current;
    if (panel?.isCollapsed()) {
      panel.resize(`${lastSidebarSize.current}%`);
    } else {
      panel?.collapse();
    }
  }, [sidebarPanelRef]);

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

  const messageList = (
    <MessageList
      error={chat.error}
      hasOlder={Boolean(chat.olderCursor)}
      isLoading={chat.isLoadingMessages}
      isLoadingOlder={chat.isLoadingOlder}
      isRunning={chat.isRunning}
      messages={chat.messages}
      getToolResult={services.getToolResult}
      reasoningPreferences={chat.reasoningPreferences}
      onClearError={chat.clearError}
      onLoadOlder={() => {
        void chat.loadOlderMessages();
      }}
    />
  );
  const composer = (
    <ChatComposer
      centered={isWelcome}
      isRunning={chat.isRunning}
      isSending={chat.isSending}
      reasoningSelection={reasoningSelection}
      onReasoningSelectionChange={setReasoningSelection}
      modelSettings={chat.modelSettings}
      workspaceRoot={chat.activeSession?.workspaceRoot ?? null}
      isChoosingWorkspace={chat.isChoosingWorkspace}
      onChooseWorkspace={chat.chooseWorkspace}
      vendors={chat.modelServices}
      isSelectingModel={isSavingModelSettings}
      onSelectModel={(profileId, offeringId) =>
        mutateModelSettings(() => services.selectModelProfile(profileId, offeringId))
      }
      selectedModel={selectedModel}
      onConfigureModel={openSettings}
      onSend={chat.sendMessage}
      onStop={chat.stopRun}
    />
  );

  return (
    <TooltipProvider>
      <main className="workspace-root">
        <WorkspaceTitlebar
          mode={conversationMode}
          onModeChange={setConversationMode}
          onToggleSidebar={toggleSidebar}
          services={services}
          showModes={activeView === 'workspace'}
          sidebarCollapsed={sidebarCollapsed}
        />
        <Group
          className="workspace-layout"
          data-sidebar-collapsed={sidebarCollapsed}
          defaultLayout={shellLayout.defaultLayout ?? { sidebar: 17, main: 83 }}
          id="limea-shell-v2"
          onLayoutChanged={(layout, meta) => {
            shellLayout.onLayoutChanged(layout, meta);
            const sidebarSize = layout.sidebar;
            if (sidebarSize !== undefined && sidebarSize > 0) {
              lastSidebarSize.current = sidebarSize;
              expandedShellLayout.onLayoutChanged(layout, meta);
            }
          }}
          orientation="horizontal"
        >
          <Panel
            aria-hidden={sidebarCollapsed}
            className="workspace-panel"
            collapsedSize="0px"
            collapsible
            defaultSize="17%"
            id="sidebar"
            inert={sidebarCollapsed}
            maxSize="28%"
            minSize="180px"
            onResize={(size) => setSidebarCollapsed(size.inPixels === 0)}
            panelRef={sidebarPanelRef}
          >
            {activeView === 'settings' ? (
              <SettingsSidebar
                isSaving={isSavingModelSettings}
                onBack={() => setActiveView('workspace')}
              />
            ) : (
              <WorkspaceSidebar
                activeSessionId={chat.activeSessionId}
                isLoading={chat.isLoading}
                onNewSession={startNewSession}
                onOpenSettings={openSettings}
                onSelectSession={selectSession}
                sessions={chat.sessions}
              />
            )}
          </Panel>
          <Separator className="workspace-separator" />
          <Panel
            className="workspace-panel workspace-main-panel"
            defaultSize="83%"
            id="main"
            minSize="540px"
          >
            <div className="workspace-panes">
              {hasOpenedSettings && (
                <div
                  className="workspace-single-surface"
                  data-inactive={activeView !== 'settings'}
                  inert={activeView !== 'settings'}
                >
                  <ModelSettingsPage
                    isLoading={chat.isLoading}
                    isSaving={isSavingModelSettings}
                    onSave={(input) => mutateModelSettings(() => services.saveModelSettings(input))}
                    onSelect={(profileId, offeringId) =>
                      mutateModelSettings(() => services.selectModelProfile(profileId, offeringId))
                    }
                    onRemove={(profileId) =>
                      mutateModelSettings(() => services.removeModelProfile(profileId))
                    }
                    vendors={chat.modelServices}
                    openRevision={settingsOpenRevision}
                    settings={chat.modelSettings}
                  />
                </div>
              )}
              <div
                className="workspace-workbench"
                data-inactive={activeView === 'settings'}
                inert={activeView === 'settings'}
              >
                <Group
                  className="workspace-content-layout"
                  data-details-collapsed={detailsCollapsed}
                  defaultLayout={workspaceLayout.defaultLayout ?? { chat: 70, details: 30 }}
                  id="limea-workspace-v2"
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
                    defaultSize="70%"
                    id="chat"
                    minSize="360px"
                  >
                    <section aria-label={t('chat.workspace')} className="workspace-chat">
                      {isWelcome ? (
                        <div className="chat-welcome">
                          {messageList}
                          {composer}
                        </div>
                      ) : (
                        <>
                          <header className="chat-header">
                            <div className="chat-header-title">
                              <Sparkles
                                aria-hidden="true"
                                className="chat-title-icon size-icon-md"
                              />
                              <span>{chat.activeSession?.title ?? t('chat.newSession')}</span>
                            </div>
                            <div className="chat-header-actions">
                              <span className="chat-header-model">
                                {selectedModel?.modelName ?? t('chat.configureModel')}
                              </span>
                            </div>
                          </header>
                          {messageList}
                          {composer}
                        </>
                      )}
                    </section>
                  </Panel>
                  <Separator className="workspace-separator" disabled={detailsCollapsed} />
                  <Panel
                    aria-hidden={detailsCollapsed}
                    className="workspace-panel workspace-details-slot"
                    collapsible
                    collapsedSize="0px"
                    defaultSize="30%"
                    id="details"
                    inert={detailsCollapsed}
                    maxSize="46%"
                    minSize="220px"
                    onResize={(size) => setDetailsCollapsed(size.inPixels === 0)}
                    panelRef={detailsPanelRef}
                  >
                    <RightWorkspacePanel />
                  </Panel>
                </Group>
                <SidebarToggle collapsed={detailsCollapsed} onToggle={toggleDetails} side="right" />
              </div>
            </div>
          </Panel>
        </Group>
      </main>
    </TooltipProvider>
  );
}
