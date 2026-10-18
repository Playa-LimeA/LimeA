import { ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import type { DesktopApi, StartupState, WindowState } from '../shared/contracts/app';
import type { ChatEvent } from '../shared/contracts/chat';
import { DESKTOP_IPC } from '../shared/protocol/desktop-ipc';

export function createDesktopApi(): DesktopApi {
  return {
    getSearchSettings: () => ipcRenderer.invoke(DESKTOP_IPC.getSearchSettings),
    selectSearchProvider: (input) => ipcRenderer.invoke(DESKTOP_IPC.selectSearchProvider, input),
    saveSearchSource: (input) => ipcRenderer.invoke(DESKTOP_IPC.saveSearchSource, input),
    testSearchProvider: (input) => ipcRenderer.invoke(DESKTOP_IPC.testSearchProvider, input),
    importSearchPlugin: () => ipcRenderer.invoke(DESKTOP_IPC.importSearchPlugin),
    setSearchPluginEnabled: (input) =>
      ipcRenderer.invoke(DESKTOP_IPC.setSearchPluginEnabled, input),
    removeSearchPlugin: (input) => ipcRenderer.invoke(DESKTOP_IPC.removeSearchPlugin, input),
    getCommandSettings: (refresh) => ipcRenderer.invoke(DESKTOP_IPC.getCommandSettings, refresh),
    saveCommandSettings: (selected) =>
      ipcRenderer.invoke(DESKTOP_IPC.saveCommandSettings, selected),
    saveDefaultPermission: (mode) => ipcRenderer.invoke(DESKTOP_IPC.saveDefaultPermission, mode),
    listCommands: (sessionId) => ipcRenderer.invoke(DESKTOP_IPC.listCommands, sessionId),
    controlCommand: (input) => ipcRenderer.invoke(DESKTOP_IPC.controlCommand, input),
    listModelAttempts: (input) => ipcRenderer.invoke(DESKTOP_IPC.listModelAttempts, input),
    getModelAttempt: (input) => ipcRenderer.invoke(DESKTOP_IPC.getModelAttempt, input),
    listApprovals: (sessionId) => ipcRenderer.invoke(DESKTOP_IPC.listApprovals, sessionId),
    decideApproval: (input) => ipcRenderer.invoke(DESKTOP_IPC.decideApproval, input),
    getAppInfo: () => ipcRenderer.invoke(DESKTOP_IPC.getAppInfo),
    getStartupState: () => ipcRenderer.invoke(DESKTOP_IPC.getStartupState),
    getUserProfile: () => ipcRenderer.invoke(DESKTOP_IPC.getUserProfile),
    saveUserProfile: (profile) => ipcRenderer.invoke(DESKTOP_IPC.saveUserProfile, profile),
    getUserAvatar: () => ipcRenderer.invoke(DESKTOP_IPC.getUserAvatar),
    chooseUserAvatar: () => ipcRenderer.invoke(DESKTOP_IPC.chooseUserAvatar),
    clearUserAvatar: () => ipcRenderer.invoke(DESKTOP_IPC.clearUserAvatar),
    onStartupStateChanged(listener) {
      const onChanged = (_event: IpcRendererEvent, state: StartupState): void => listener(state);
      ipcRenderer.on(DESKTOP_IPC.startupStateChanged, onChanged);
      return () => {
        ipcRenderer.removeListener(DESKTOP_IPC.startupStateChanged, onChanged);
      };
    },
    getWindowState: () => ipcRenderer.invoke(DESKTOP_IPC.windowGetState),
    minimizeWindow: () => ipcRenderer.invoke(DESKTOP_IPC.windowMinimize),
    toggleMaximizeWindow: () => ipcRenderer.invoke(DESKTOP_IPC.windowToggleMaximize),
    closeWindow: () => ipcRenderer.invoke(DESKTOP_IPC.windowClose),
    onWindowStateChanged(listener) {
      const onChanged = (_event: IpcRendererEvent, state: WindowState): void => listener(state);
      ipcRenderer.on(DESKTOP_IPC.windowStateChanged, onChanged);
      return () => {
        ipcRenderer.removeListener(DESKTOP_IPC.windowStateChanged, onChanged);
      };
    },
    chooseWorkspace: (draftId) => ipcRenderer.invoke(DESKTOP_IPC.chatChooseWorkspace, draftId),
    getWorkspaces: () => ipcRenderer.invoke(DESKTOP_IPC.getWorkspaces),
    selectWorkspace: (id) => ipcRenderer.invoke(DESKTOP_IPC.selectWorkspace, id),
    removeWorkspace: (id) => ipcRenderer.invoke(DESKTOP_IPC.removeWorkspace, id),
    setWorkspaceArchived: (input) => ipcRenderer.invoke(DESKTOP_IPC.setWorkspaceArchived, input),
    setWorkspaceOrder: (ids) => ipcRenderer.invoke(DESKTOP_IPC.setWorkspaceOrder, ids),
    setPermission: (input) => ipcRenderer.invoke(DESKTOP_IPC.setPermission, input),
    getSandboxState: () => ipcRenderer.invoke(DESKTOP_IPC.getSandboxState),
    retrySandboxSetup: () => ipcRenderer.invoke(DESKTOP_IPC.retrySandboxSetup),
    getToolResult: (input) => ipcRenderer.invoke(DESKTOP_IPC.chatGetToolResult, input),
    listSessions: (input) => ipcRenderer.invoke(DESKTOP_IPC.chatListSessions, input),
    updateSessionSidebar: (input) =>
      ipcRenderer.invoke(DESKTOP_IPC.chatUpdateSessionSidebar, input),
    openConversation: (input) => ipcRenderer.invoke(DESKTOP_IPC.chatOpenConversation, input),
    closeConversation: (subscriptionId) =>
      ipcRenderer.invoke(DESKTOP_IPC.chatCloseConversation, subscriptionId),
    listMessages: (input) => ipcRenderer.invoke(DESKTOP_IPC.chatListMessages, input),
    listChatModels: () => ipcRenderer.invoke(DESKTOP_IPC.chatListModels),
    listModelServices: () => ipcRenderer.invoke(DESKTOP_IPC.modelListServices),
    getModelSettings: () => ipcRenderer.invoke(DESKTOP_IPC.chatGetModelSettings),
    saveModelSettings: (input) => ipcRenderer.invoke(DESKTOP_IPC.chatSaveModelSettings, input),
    selectModelProfile: (profileId, offeringId) =>
      ipcRenderer.invoke(DESKTOP_IPC.modelSelectProfile, profileId, offeringId),
    removeModelProfile: (profileId) =>
      ipcRenderer.invoke(DESKTOP_IPC.modelRemoveProfile, profileId),
    startRun: (input) => ipcRenderer.invoke(DESKTOP_IPC.chatStartRun, input),
    cancelRun: (runId) => ipcRenderer.invoke(DESKTOP_IPC.chatCancelRun, runId),
    onChatEvent(listener) {
      const onEvent = (_event: IpcRendererEvent, value: ChatEvent): void => listener(value);
      ipcRenderer.on(DESKTOP_IPC.chatEvent, onEvent);
      return () => {
        ipcRenderer.removeListener(DESKTOP_IPC.chatEvent, onEvent);
      };
    },
  };
}
