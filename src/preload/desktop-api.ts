import { ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import type { DesktopApi, StartupState, WindowState } from '../shared/contracts/app';
import type { ChatEvent } from '../shared/contracts/chat';
import { DESKTOP_IPC } from '../shared/protocol/desktop-ipc';

export function createDesktopApi(): DesktopApi {
  return {
    getAppInfo: () => ipcRenderer.invoke(DESKTOP_IPC.getAppInfo),
    getStartupState: () => ipcRenderer.invoke(DESKTOP_IPC.getStartupState),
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
    chooseWorkspace: (sessionId) => ipcRenderer.invoke(DESKTOP_IPC.chatChooseWorkspace, sessionId),
    getToolResult: (input) => ipcRenderer.invoke(DESKTOP_IPC.chatGetToolResult, input),
    listSessions: (input) => ipcRenderer.invoke(DESKTOP_IPC.chatListSessions, input),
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
