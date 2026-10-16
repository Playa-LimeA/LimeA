import type { DesktopApi } from '../../shared/contracts/app';
import type { i18n } from 'i18next';

export function createDesktopClient(i18n: i18n): DesktopApi {
  const bridge = window.limea;
  if (!bridge) throw new Error(i18n.t('errors.bridgeMissing'));

  return {
    listModelAttempts: (input) => bridge.listModelAttempts(input),
    getModelAttempt: (input) => bridge.getModelAttempt(input),
    listApprovals: (id) => bridge.listApprovals(id),
    decideApproval: (input) => bridge.decideApproval(input),
    getAppInfo: () => bridge.getAppInfo(),
    getStartupState: () => bridge.getStartupState(),
    getUserProfile: () => bridge.getUserProfile(),
    saveUserProfile: (profile) => bridge.saveUserProfile(profile),
    getUserAvatar: () => bridge.getUserAvatar(),
    chooseUserAvatar: () => bridge.chooseUserAvatar(),
    clearUserAvatar: () => bridge.clearUserAvatar(),
    onStartupStateChanged: (listener) => bridge.onStartupStateChanged(listener),
    getWindowState: () => bridge.getWindowState(),
    minimizeWindow: () => bridge.minimizeWindow(),
    toggleMaximizeWindow: () => bridge.toggleMaximizeWindow(),
    closeWindow: () => bridge.closeWindow(),
    onWindowStateChanged: (listener) => bridge.onWindowStateChanged(listener),
    openConversation: (input) => bridge.openConversation(input),
    closeConversation: (subscriptionId) => bridge.closeConversation(subscriptionId),
    chooseWorkspace: (sessionId) => bridge.chooseWorkspace(sessionId),
    getWorkspaces: () => bridge.getWorkspaces(),
    selectWorkspace: (id) => bridge.selectWorkspace(id),
    removeWorkspace: (id) => bridge.removeWorkspace(id),
    setWorkspaceArchived: (input) => bridge.setWorkspaceArchived(input),
    setWorkspaceOrder: (ids) => bridge.setWorkspaceOrder(ids),
    setPermission: (input) => bridge.setPermission(input),
    getSandboxState: () => bridge.getSandboxState(),
    retrySandboxSetup: () => bridge.retrySandboxSetup(),
    getToolResult: (input) => bridge.getToolResult(input),
    listSessions: (input) => bridge.listSessions(input),
    updateSessionSidebar: (input) => bridge.updateSessionSidebar(input),
    listMessages: (input) => bridge.listMessages(input),
    listChatModels: () => bridge.listChatModels(),
    listModelServices: () => bridge.listModelServices(),
    getModelSettings: () => bridge.getModelSettings(),
    saveModelSettings: (input) => bridge.saveModelSettings(input),
    selectModelProfile: (profileId, offeringId) => bridge.selectModelProfile(profileId, offeringId),
    removeModelProfile: (profileId) => bridge.removeModelProfile(profileId),
    startRun: (input) => bridge.startRun(input),
    cancelRun: (runId) => bridge.cancelRun(runId),
    onChatEvent: (listener) => bridge.onChatEvent(listener),
  };
}
