import { ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import type { DesktopApi, StartupState, WindowState } from '../shared/contracts/app';
import type { AppUpdateSnapshot } from '../shared/contracts/app-updates';
import type { AnnouncementSnapshot } from '../shared/contracts/announcements';
import type { ChatEvent } from '../shared/contracts/chat';
import type { PluginSubmission } from '../shared/contracts/plugin-management';
import { DESKTOP_IPC } from '../shared/protocol/desktop-ipc';
import type { SpeechEvent } from '../shared/contracts/speech';

async function invokeCoded<T>(channel: string, input?: unknown, ...extra: unknown[]): Promise<T> {
  const reply = (await ipcRenderer.invoke(channel, input, ...extra)) as
    { ok: true; value: T } | { ok: false; code: string };
  if (!reply.ok) throw Object.assign(new Error(reply.code), { code: reply.code });
  return reply.value;
}

export function createDesktopApi(): DesktopApi {
  // Only an active trusted click (including native keyboard activation) can spend this gesture.
  let gesture: MouseEvent | undefined;
  if (process.isMainFrame && typeof window !== 'undefined')
    window.addEventListener(
      'click',
      (event) => {
        if (!event.isTrusted) return;
        gesture = event;
        // Don't retain the last clicked DOM subtree between user actions.
        setTimeout(() => {
          if (gesture === event) gesture = undefined;
        }, 0);
      },
      true,
    );
  // 发送手势只在隔离的预加载环境内消费。目录检查只保留原消息，不保留事件。
  let submit: Event | undefined;
  let pending: PluginSubmission | undefined;
  let checked: PluginSubmission | undefined;
  if (process.isMainFrame && typeof window !== 'undefined') {
    const capture = (event: MouseEvent | KeyboardEvent) => {
      if (!event.isTrusted || !(event.target instanceof Element)) return;
      if (event instanceof KeyboardEvent) {
        if (
          event.key !== 'Enter' ||
          event.isComposing ||
          event.shiftKey ||
          event.repeat ||
          !event.target.closest(
            '.chat-composer-area textarea, .chat-composer-area [contenteditable="true"]',
          )
        )
          return;
      } else if (!event.target.closest('.chat-composer-area [data-main-submit="true"]')) return;
      pending = undefined;
      submit = event;
      setTimeout(() => {
        if (submit === event) submit = undefined;
      }, 0);
    };
    window.addEventListener('click', capture, true);
    window.addEventListener('keydown', capture, true);
  }
  return {
    openPluginWindow(input) {
      if (!gesture?.eventPhase) return Promise.resolve({ ok: false, code: 'gesture-required' });
      gesture = undefined;
      return ipcRenderer.invoke(DESKTOP_IPC.openPluginWindow, input);
    },
    getExternalWorkState: (sessionId) =>
      ipcRenderer.invoke(DESKTOP_IPC.getExternalWorkState, sessionId),
    reviewExternalWorkApproval: (id) =>
      ipcRenderer.invoke(DESKTOP_IPC.reviewExternalWorkApproval, id),
    getExternalAgents: () => ipcRenderer.invoke(DESKTOP_IPC.getExternalAgents),
    chooseExternalAgentExecutable: (engine) =>
      ipcRenderer.invoke(DESKTOP_IPC.chooseExternalAgentExecutable, engine),
    refreshExternalAgent: (engine) => ipcRenderer.invoke(DESKTOP_IPC.refreshExternalAgent, engine),
    clearExternalAgentExecutable: (engine) =>
      ipcRenderer.invoke(DESKTOP_IPC.clearExternalAgentExecutable, engine),
    getTeamWorkAgent: (characterId) =>
      ipcRenderer.invoke(DESKTOP_IPC.getTeamWorkAgent, characterId),
    setTeamWorkAgent: (input) => ipcRenderer.invoke(DESKTOP_IPC.setTeamWorkAgent, input),
    momentsRequest: (input) => invokeCoded(DESKTOP_IPC.momentsRequest, input),
    mcp: { request: (input) => invokeCoded(DESKTOP_IPC.mcpRequest, input) },
    memory: {
      getOverview: (input) =>
        invokeCoded(DESKTOP_IPC.memoryRequest, { op: 'overview', ...(input ? { input } : {}) }),
      saveSettings: (input) => invokeCoded(DESKTOP_IPC.memoryRequest, { op: 'settings', input }),
      ensureBucket: (input) => invokeCoded(DESKTOP_IPC.memoryRequest, { op: 'ensure', input }),
      mutate: (input) => invokeCoded(DESKTOP_IPC.memoryRequest, { op: 'mutate', input }),
      retry: (input) => invokeCoded(DESKTOP_IPC.memoryRequest, { op: 'retry', input }),
      dismiss: (input) => invokeCoded(DESKTOP_IPC.memoryRequest, { op: 'dismiss', input }),
      provenance: (input) => invokeCoded(DESKTOP_IPC.memoryRequest, { op: 'provenance', input }),
      exportPage: (input) => invokeCoded(DESKTOP_IPC.memoryRequest, { op: 'export', input }),
      purge: (input) => invokeCoded(DESKTOP_IPC.memoryRequest, { op: 'purge', input }),
    },
    exportMemory: () => ipcRenderer.invoke(DESKTOP_IPC.memoryExport),
    connectionRequest: (input) => invokeCoded(DESKTOP_IPC.connectionRequest, input),
    knowledgeRequest: (input) => invokeCoded(DESKTOP_IPC.knowledgeRequest, input),
    terminalRequest: (input) => ipcRenderer.invoke(DESKTOP_IPC.terminalRequest, input),
    computerRequest: (input) => {
      if (
        input.kind === 'settings' &&
        !input.confirmBeforeControl &&
        gesture?.eventPhase &&
        gesture.target instanceof Element
      ) {
        const control = gesture.target.closest<HTMLButtonElement>(
          'button[data-computer-preference]',
        );
        const field = control?.dataset.computerPreference;
        if (
          control &&
          !control.disabled &&
          ((field === 'confirmBeforeControl' && control.getAttribute('aria-checked') === 'true') ||
            (field === 'enabled' &&
              control.getAttribute('aria-checked') === 'false' &&
              input.enabled))
        ) {
          gesture = undefined;
          return ipcRenderer.invoke(
            DESKTOP_IPC.computerRequest,
            input,
            field === 'confirmBeforeControl',
          );
        }
      }
      if (
        input.kind === 'resume' &&
        gesture?.eventPhase &&
        gesture.target instanceof Element &&
        gesture.target.closest('button[data-computer-resume]')
      ) {
        gesture = undefined;
        return ipcRenderer.invoke(DESKTOP_IPC.computerRequest, input, true);
      }
      if (input.kind !== 'select') return ipcRenderer.invoke(DESKTOP_IPC.computerRequest, input);
      const click = gesture;
      gesture = undefined;
      const button =
        click?.eventPhase && click.target instanceof Element
          ? click.target.closest<HTMLButtonElement>('button[data-computer-choice]')
          : null;
      if (!button || button.disabled || button.dataset.computerChoice !== JSON.stringify(input))
        return Promise.reject(new Error('需要点击授权按钮'));
      return ipcRenderer.invoke(
        DESKTOP_IPC.computerRequest,
        input,
        button.dataset.computerGrant === 'full',
      );
    },
    browserRequest: (input) => invokeCoded(DESKTOP_IPC.browserRequest, input),
    browserMount: (input) => invokeCoded(DESKTOP_IPC.browserMount, input),
    listPluginMarket: () => ipcRenderer.invoke(DESKTOP_IPC.pluginMarketList),
    getPluginMarketIcon: (input) => ipcRenderer.invoke(DESKTOP_IPC.pluginMarketIcon, input),
    installMarketPlugin: (input) => ipcRenderer.invoke(DESKTOP_IPC.pluginMarketInstall, input),
    characterLibrary: (input) => ipcRenderer.invoke(DESKTOP_IPC.characterLibrary, input),
    listPositionTemplates: () => ipcRenderer.invoke(DESKTOP_IPC.positionTemplateList),
    readPositionTemplate: (input) => ipcRenderer.invoke(DESKTOP_IPC.positionTemplateRead, input),
    listCharacterMarket: () => ipcRenderer.invoke(DESKTOP_IPC.characterMarketList),
    getCharacterMarketPreferences: () =>
      ipcRenderer.invoke(DESKTOP_IPC.getCharacterMarketPreferences),
    saveCharacterMarketPreferences: (input) =>
      ipcRenderer.invoke(DESKTOP_IPC.saveCharacterMarketPreferences, input),
    getCharacterWorkIcon: (input) => ipcRenderer.invoke(DESKTOP_IPC.characterWorkIcon, input),
    getCharacterMarketLikes: (input) => ipcRenderer.invoke(DESKTOP_IPC.characterMarketLikes, input),
    getCharacterMarketComments: (input) =>
      ipcRenderer.invoke(DESKTOP_IPC.characterMarketComments, input),
    getCharacterMarketDetail: (input) =>
      ipcRenderer.invoke(DESKTOP_IPC.characterMarketDetail, input),
    getCharacterMarketCover: (input) => ipcRenderer.invoke(DESKTOP_IPC.characterMarketCover, input),
    installMarketCharacter: (input) =>
      ipcRenderer.invoke(DESKTOP_IPC.characterMarketInstall, input),
    chooseCharacterImage: (input) => ipcRenderer.invoke(DESKTOP_IPC.chooseCharacterImage, input),
    importCharacterCard: () => ipcRenderer.invoke(DESKTOP_IPC.importCharacterCard),
    exportCharacterCard: (id) => ipcRenderer.invoke(DESKTOP_IPC.exportCharacterCard, id),
    files: {
      getExternalOpenIcons: () => ipcRenderer.invoke(DESKTOP_IPC.filesExternalOpenIcons),
      requestSerialized: (input) => ipcRenderer.invoke(DESKTOP_IPC.filesRequest, input),
      async request(input) {
        const reply = JSON.parse(
          await ipcRenderer.invoke(DESKTOP_IPC.filesRequest, input),
        ) as import('../shared/contracts/files').FileReply<never>;
        if (!reply.ok) throw Object.assign(new Error(reply.error.code), { code: reply.error.code });
        return reply.value;
      },
      onEvent(listener) {
        const handler = (
          _event: IpcRendererEvent,
          value: import('../shared/contracts/files').FileEvent,
        ) => listener(value);
        ipcRenderer.on(DESKTOP_IPC.filesEvent, handler);
        return () => {
          ipcRenderer.removeListener(DESKTOP_IPC.filesEvent, handler);
        };
      },
    },
    getCharacterSettings: () => ipcRenderer.invoke(DESKTOP_IPC.getCharacterSettings),
    saveCharacterSettings: (input) => ipcRenderer.invoke(DESKTOP_IPC.saveCharacterSettings, input),
    chooseCharacterAvatar: () => ipcRenderer.invoke(DESKTOP_IPC.chooseCharacterAvatar),
    saveSpeechPreferences: (input) => invokeCoded(DESKTOP_IPC.saveSpeechPreferences, input),
    getSpeechChannels: () => invokeCoded(DESKTOP_IPC.getSpeechChannels),
    speechProfileCommand: (input) => invokeCoded(DESKTOP_IPC.speechProfileCommand, input),
    saveSpeechChannel: (input) => invokeCoded(DESKTOP_IPC.saveSpeechChannel, input),
    speechChannelAction: (input) => invokeCoded(DESKTOP_IPC.speechChannelAction, input),
    chooseSpeechFile: (selection) => invokeCoded(DESKTOP_IPC.chooseSpeechFile, selection),
    getSpeechVoices: () => invokeCoded(DESKTOP_IPC.getSpeechVoices),
    refreshSpeechVoices: (id) => invokeCoded(DESKTOP_IPC.refreshSpeechVoices, id),
    getSpeechSettings: () => invokeCoded(DESKTOP_IPC.getSpeechSettings),
    saveSpeechSettings: (input) => invokeCoded(DESKTOP_IPC.saveSpeechSettings, input),
    startSpeech: (input) => invokeCoded(DESKTOP_IPC.startSpeech, input),
    cancelSpeech: (id) => invokeCoded(DESKTOP_IPC.cancelSpeech, id),
    getSpeechAudio: (key) => invokeCoded(DESKTOP_IPC.getSpeechAudio, key),
    uploadSpeechAudio: (selection) => invokeCoded(DESKTOP_IPC.uploadSpeechAudio, selection),
    cloneSpeechVoice: (input) => invokeCoded(DESKTOP_IPC.cloneSpeechVoice, input),
    onSpeechEvent(listener) {
      const handler = (_event: IpcRendererEvent, value: SpeechEvent) => listener(value);
      ipcRenderer.on(DESKTOP_IPC.speechEvent, handler);
      return () => {
        ipcRenderer.removeListener(DESKTOP_IPC.speechEvent, handler);
      };
    },
    getSkills: () => ipcRenderer.invoke(DESKTOP_IPC.getSkills),
    setSkillEnabled: (input) => ipcRenderer.invoke(DESKTOP_IPC.setSkillEnabled, input),
    importSkill: () => ipcRenderer.invoke(DESKTOP_IPC.importSkill),
    removeSkill: (input) => ipcRenderer.invoke(DESKTOP_IPC.removeSkill, input),
    rescanSkills: () => ipcRenderer.invoke(DESKTOP_IPC.rescanSkills),
    openSkillsFolder: () => ipcRenderer.invoke(DESKTOP_IPC.openSkillsFolder),
    getPluginSettings: () => ipcRenderer.invoke(DESKTOP_IPC.getPluginSettings),
    async checkPluginSubmission(input, onChecked) {
      const direct = Boolean(submit?.eventPhase);
      submit = undefined;
      pending = direct ? input : undefined;
      try {
        const view = await ipcRenderer.invoke(DESKTOP_IPC.getPluginSettings);
        if (direct && pending !== input) return;
        checked = pending === input ? input : undefined;
        // 回调内的首个 startRun 消费本次证明。不可等待回调或跨异步任务复用。
        try {
          onChecked(view);
        } finally {
          checked = undefined;
        }
      } finally {
        if (pending === input) pending = undefined;
      }
    },
    getImageGenerationSettings: () => ipcRenderer.invoke(DESKTOP_IPC.getImageGenerationSettings),
    testImageGenerationModel: (revision) =>
      ipcRenderer.invoke(DESKTOP_IPC.testImageGenerationModel, revision),
    saveImageGenerationSettings: (input) =>
      ipcRenderer.invoke(DESKTOP_IPC.saveImageGenerationSettings, input),
    getGeneratedImage: (input) => ipcRenderer.invoke(DESKTOP_IPC.getGeneratedImage, input),
    retryGeneratedImageOutput: (input) =>
      ipcRenderer.invoke(DESKTOP_IPC.retryGeneratedImageOutput, input),
    getSearchSettings: () => ipcRenderer.invoke(DESKTOP_IPC.getSearchSettings),
    selectSearchProvider: (input) => ipcRenderer.invoke(DESKTOP_IPC.selectSearchProvider, input),
    saveSearchSource: (input) => ipcRenderer.invoke(DESKTOP_IPC.saveSearchSource, input),
    testSearchProvider: (input) => ipcRenderer.invoke(DESKTOP_IPC.testSearchProvider, input),
    importPlugin: (updatePluginId) => ipcRenderer.invoke(DESKTOP_IPC.importPlugin, updatePluginId),
    setPluginEnabled: (input) => ipcRenderer.invoke(DESKTOP_IPC.setPluginEnabled, input),
    setPluginTeamDirectEnabled: (input) =>
      ipcRenderer.invoke(DESKTOP_IPC.setPluginTeamDirectEnabled, input),
    setPluginViewMode: (input) => ipcRenderer.invoke(DESKTOP_IPC.setPluginViewMode, input),
    removePlugin: (input) => ipcRenderer.invoke(DESKTOP_IPC.removePlugin, input),
    pluginCommand: (input) => ipcRenderer.invoke(DESKTOP_IPC.pluginCommand, input),
    getTownEventSettings: () => ipcRenderer.invoke(DESKTOP_IPC.getTownEventSettings),
    updateTownEventSettings: (input) =>
      ipcRenderer.invoke(DESKTOP_IPC.updateTownEventSettings, input),
    getCommandSettings: (refresh) => ipcRenderer.invoke(DESKTOP_IPC.getCommandSettings, refresh),
    saveCommandSettings: (selected) =>
      ipcRenderer.invoke(DESKTOP_IPC.saveCommandSettings, selected),
    saveDefaultPermission: (mode) => ipcRenderer.invoke(DESKTOP_IPC.saveDefaultPermission, mode),
    getGitStatus: (workspaceRoot, sessionId) =>
      ipcRenderer.invoke(DESKTOP_IPC.getGitStatus, workspaceRoot, sessionId),
    commitChanges: (input) => ipcRenderer.invoke(DESKTOP_IPC.gitCommit, input),
    pushChanges: (input) => ipcRenderer.invoke(DESKTOP_IPC.gitPush, input),
    getGraph: (workspaceRoot, sessionId) =>
      ipcRenderer.invoke(DESKTOP_IPC.gitGraph, workspaceRoot, sessionId),
    listBranches: (workspaceRoot, sessionId) =>
      ipcRenderer.invoke(DESKTOP_IPC.gitBranches, workspaceRoot, sessionId),
    switchBranch: (input) => ipcRenderer.invoke(DESKTOP_IPC.gitSwitchBranch, input),
    commandRuntime: (input) => ipcRenderer.invoke(DESKTOP_IPC.commandRuntime, input),
    listCommands: (sessionId) => ipcRenderer.invoke(DESKTOP_IPC.listCommands, sessionId),
    listSessionTodos: (sessionId) => ipcRenderer.invoke(DESKTOP_IPC.listSessionTodos, sessionId),
    listAutomations: () => ipcRenderer.invoke(DESKTOP_IPC.listAutomations),
    createAutomation: (input) => ipcRenderer.invoke(DESKTOP_IPC.createAutomation, input),
    updateAutomation: (automationId, input) =>
      ipcRenderer.invoke(DESKTOP_IPC.updateAutomation, automationId, input),
    runAutomationNow: (automationId) =>
      ipcRenderer.invoke(DESKTOP_IPC.runAutomationNow, automationId),
    restartAutomation: (automationId) =>
      ipcRenderer.invoke(DESKTOP_IPC.restartAutomation, automationId),
    deleteAutomation: (automationId) =>
      ipcRenderer.invoke(DESKTOP_IPC.deleteAutomation, automationId),
    listAutomationRuns: (input) => ipcRenderer.invoke(DESKTOP_IPC.listAutomationRuns, input),
    deleteAutomationRun: (runId) => ipcRenderer.invoke(DESKTOP_IPC.deleteAutomationRun, runId),
    controlCommand: (input) => ipcRenderer.invoke(DESKTOP_IPC.controlCommand, input),
    listModelAttempts: (input) => ipcRenderer.invoke(DESKTOP_IPC.listModelAttempts, input),
    getModelAttempt: (input) => ipcRenderer.invoke(DESKTOP_IPC.getModelAttempt, input),
    getSessionCacheUsage: (input) => ipcRenderer.invoke(DESKTOP_IPC.getSessionCacheUsage, input),
    sessionInput: (input) => ipcRenderer.invoke(DESKTOP_IPC.sessionInput, input),
    attachmentCreateDraft: (input) => invokeCoded(DESKTOP_IPC.attachmentCreateDraft, input),
    attachmentPick: (input) => invokeCoded(DESKTOP_IPC.attachmentPick, input),
    attachmentStageBytes: (input) => invokeCoded(DESKTOP_IPC.attachmentStageBytes, input),
    attachmentCancel: (input) => invokeCoded(DESKTOP_IPC.attachmentCancel, input),
    attachmentDiscardDraft: (input) => invokeCoded(DESKTOP_IPC.attachmentDiscardDraft, input),
    attachmentListDraft: (input) => invokeCoded(DESKTOP_IPC.attachmentListDraft, input),
    attachmentPreview: (input) => invokeCoded(DESKTOP_IPC.attachmentPreview, input),
    getUsageStats: (input) => ipcRenderer.invoke(DESKTOP_IPC.getUsageStats, input),
    getFileChanges: (input) => ipcRenderer.invoke(DESKTOP_IPC.getFileChanges, input),
    getLatestFileChanges: (input) => ipcRenderer.invoke(DESKTOP_IPC.getLatestFileChanges, input),
    getFileChangeDiff: (input) => ipcRenderer.invoke(DESKTOP_IPC.getFileChangeDiff, input),
    previewFileChangesRewind: (input) =>
      ipcRenderer.invoke(DESKTOP_IPC.previewFileChangesRewind, input),
    rewindFileChanges: (input) => ipcRenderer.invoke(DESKTOP_IPC.rewindFileChanges, input),
    listQuestions: (sessionId) => ipcRenderer.invoke(DESKTOP_IPC.listQuestions, sessionId),
    answerQuestion: (input) => invokeCoded(DESKTOP_IPC.answerQuestion, input),
    continuePopQuiz: (input) => invokeCoded(DESKTOP_IPC.continuePopQuiz, input),
    getAskSettings: () => ipcRenderer.invoke(DESKTOP_IPC.getAskSettings),
    saveAskSettings: (input) => ipcRenderer.invoke(DESKTOP_IPC.saveAskSettings, input),
    getModelPreferences: () => ipcRenderer.invoke(DESKTOP_IPC.getModelPreferences),
    saveModelPreferences: (input) => ipcRenderer.invoke(DESKTOP_IPC.saveModelPreferences, input),
    getModelAssistanceSettings: () => ipcRenderer.invoke(DESKTOP_IPC.getModelAssistanceSettings),
    saveModelAssistanceSettings: (input) =>
      ipcRenderer.invoke(DESKTOP_IPC.saveModelAssistanceSettings, input),
    nextMessageSuggestion: (input) => ipcRenderer.invoke(DESKTOP_IPC.nextMessageSuggestion, input),
    listApprovals: (sessionId) => ipcRenderer.invoke(DESKTOP_IPC.listApprovals, sessionId),
    decideApproval: (input) => ipcRenderer.invoke(DESKTOP_IPC.decideApproval, input),
    mountApprovalCard: (input) => ipcRenderer.invoke(DESKTOP_IPC.mountApprovalCard, input),
    getAppInfo: () => ipcRenderer.invoke(DESKTOP_IPC.getAppInfo),
    getAppUpdateState: () => ipcRenderer.invoke(DESKTOP_IPC.getAppUpdateState),
    onAppUpdateStateChanged(listener) {
      const onChanged = (_event: IpcRendererEvent, state: AppUpdateSnapshot): void =>
        listener(state);
      ipcRenderer.on(DESKTOP_IPC.appUpdateStateChanged, onChanged);
      return () => {
        ipcRenderer.removeListener(DESKTOP_IPC.appUpdateStateChanged, onChanged);
      };
    },
    requestAppUpdate: (action) => ipcRenderer.invoke(DESKTOP_IPC.requestAppUpdate, action),
    getAnnouncementState: () => ipcRenderer.invoke(DESKTOP_IPC.getAnnouncementState),
    onAnnouncementStateChanged(listener) {
      const onChanged = (_event: IpcRendererEvent, state: AnnouncementSnapshot): void =>
        listener(state);
      ipcRenderer.on(DESKTOP_IPC.announcementStateChanged, onChanged);
      return () => {
        ipcRenderer.removeListener(DESKTOP_IPC.announcementStateChanged, onChanged);
      };
    },
    refreshAnnouncements: () => ipcRenderer.invoke(DESKTOP_IPC.refreshAnnouncements),
    acknowledgeAnnouncements: (noticeRevision) =>
      ipcRenderer.invoke(DESKTOP_IPC.acknowledgeAnnouncements, noticeRevision),
    getSystemLanguage: () => ipcRenderer.invoke(DESKTOP_IPC.getSystemLanguage),
    getStartupState: () => ipcRenderer.invoke(DESKTOP_IPC.getStartupState),
    getUserProfile: () => ipcRenderer.invoke(DESKTOP_IPC.getUserProfile),
    saveUserProfile: (profile) => ipcRenderer.invoke(DESKTOP_IPC.saveUserProfile, profile),
    getUserAvatar: () => ipcRenderer.invoke(DESKTOP_IPC.getUserAvatar),
    chooseUserAvatar: () => ipcRenderer.invoke(DESKTOP_IPC.chooseUserAvatar),
    clearUserAvatar: () => ipcRenderer.invoke(DESKTOP_IPC.clearUserAvatar),
    getUserCover: () => ipcRenderer.invoke(DESKTOP_IPC.getUserCover),
    chooseUserCover: () => ipcRenderer.invoke(DESKTOP_IPC.chooseUserCover),
    clearUserCover: () => ipcRenderer.invoke(DESKTOP_IPC.clearUserCover),
    getFirstLaunchState: () => ipcRenderer.invoke(DESKTOP_IPC.getFirstLaunchState),
    chooseFirstLaunchAvatar: () => ipcRenderer.invoke(DESKTOP_IPC.chooseFirstLaunchAvatar),
    completeFirstLaunch: (input, deferHandoff) =>
      ipcRenderer.invoke(DESKTOP_IPC.completeFirstLaunch, input, deferHandoff),
    skipFirstLaunch: () => ipcRenderer.invoke(DESKTOP_IPC.skipFirstLaunch),
    enterFirstLaunchWorkspace: () => ipcRenderer.invoke(DESKTOP_IPC.enterFirstLaunchWorkspace),
    getAppearanceSettings: () => ipcRenderer.invoke(DESKTOP_IPC.getAppearanceSettings),
    saveAppearanceSettings: (settings) =>
      ipcRenderer.invoke(DESKTOP_IPC.saveAppearanceSettings, settings),
    getSiteIcon: (url) => ipcRenderer.invoke(DESKTOP_IPC.getSiteIcon, url),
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
    openGameCenter: () => ipcRenderer.invoke(DESKTOP_IPC.openGameCenter),
    gameCenterRequest: (input) => invokeCoded(DESKTOP_IPC.gameCenterRequest, input),
    quitApp: () => ipcRenderer.invoke(DESKTOP_IPC.appQuit),
    onWindowStateChanged(listener) {
      const onChanged = (_event: IpcRendererEvent, state: WindowState): void => listener(state);
      ipcRenderer.on(DESKTOP_IPC.windowStateChanged, onChanged);
      return () => {
        ipcRenderer.removeListener(DESKTOP_IPC.windowStateChanged, onChanged);
      };
    },
    chooseWorkspace: (draftId, mode) =>
      ipcRenderer.invoke(DESKTOP_IPC.chatChooseWorkspace, draftId, mode),
    openProjectEditor: (formId) => ipcRenderer.invoke(DESKTOP_IPC.openProjectEditor, formId),
    pickProjectFolders: (formId) => ipcRenderer.invoke(DESKTOP_IPC.pickProjectFolders, formId),
    closeProjectEditor: (formId) => ipcRenderer.invoke(DESKTOP_IPC.closeProjectEditor, formId),
    saveProject: (formId, input, mode) =>
      ipcRenderer.invoke(DESKTOP_IPC.saveProject, formId, input, mode),
    getWorkspaces: (mode) => ipcRenderer.invoke(DESKTOP_IPC.getWorkspaces, mode),
    selectWorkspace: (id, mode) => ipcRenderer.invoke(DESKTOP_IPC.selectWorkspace, id, mode),
    removeWorkspace: (id, mode) => ipcRenderer.invoke(DESKTOP_IPC.removeWorkspace, id, mode),
    setWorkspaceArchived: (input, mode) =>
      ipcRenderer.invoke(DESKTOP_IPC.setWorkspaceArchived, input, mode),
    setWorkspaceOrder: (ids, mode) => ipcRenderer.invoke(DESKTOP_IPC.setWorkspaceOrder, ids, mode),
    setPermission: (input) => ipcRenderer.invoke(DESKTOP_IPC.setPermission, input),
    setReasoningLevel: (input) => ipcRenderer.invoke(DESKTOP_IPC.setReasoningLevel, input),
    getSandboxState: () => ipcRenderer.invoke(DESKTOP_IPC.getSandboxState),
    retrySandboxSetup: () => ipcRenderer.invoke(DESKTOP_IPC.retrySandboxSetup),
    getToolResult: (input) => ipcRenderer.invoke(DESKTOP_IPC.chatGetToolResult, input),
    getMessageImage: (input) => ipcRenderer.invoke(DESKTOP_IPC.messageImage, input),
    getImageAnnotation: (input) => ipcRenderer.invoke(DESKTOP_IPC.imageAnnotationGet, input),
    saveImageAnnotation: (input) => ipcRenderer.invoke(DESKTOP_IPC.imageAnnotationSave, input),
    planImageAnnotationInsert: (input) =>
      ipcRenderer.invoke(DESKTOP_IPC.imageAnnotationPlan, input),
    listSessions: (input) => ipcRenderer.invoke(DESKTOP_IPC.chatListSessions, input),
    listWorkSessionAttention: () => ipcRenderer.invoke(DESKTOP_IPC.chatListWorkSessionAttention),
    updateSessionSidebar: (input) =>
      ipcRenderer.invoke(DESKTOP_IPC.chatUpdateSessionSidebar, input),
    branchConversation: (input) => ipcRenderer.invoke(DESKTOP_IPC.chatBranchConversation, input),
    submitConversationCommand: (input) =>
      invokeCoded(DESKTOP_IPC.chatSubmitConversationCommand, input),
    getConversationCommand: (input) => invokeCoded(DESKTOP_IPC.chatGetConversationCommand, input),
    listConversationCommands: (input) =>
      invokeCoded(DESKTOP_IPC.chatListConversationCommands, input),
    cancelConversationCommand: (input) =>
      invokeCoded(DESKTOP_IPC.chatCancelConversationCommand, input),
    retryConversationCommand: (input) =>
      invokeCoded(DESKTOP_IPC.chatRetryConversationCommand, input),
    getConversationBranch: (sessionId) =>
      ipcRenderer.invoke(DESKTOP_IPC.chatGetConversationBranch, sessionId),
    getSideChat: (parentSessionId) =>
      ipcRenderer.invoke(DESKTOP_IPC.chatGetSideChat, parentSessionId),
    startSideChatRun: (input) => ipcRenderer.invoke(DESKTOP_IPC.chatStartSideChatRun, input),
    teamRoster: (input) => ipcRenderer.invoke(DESKTOP_IPC.teamRoster, input),
    teamGroup: (input) => ipcRenderer.invoke(DESKTOP_IPC.teamGroup, input),
    onGameCenterEvent(listener) {
      const onEvent = (_event: IpcRendererEvent, value: Parameters<typeof listener>[0]) =>
        listener(value);
      ipcRenderer.on(DESKTOP_IPC.gameCenterEvent, onEvent);
      return () => {
        ipcRenderer.removeListener(DESKTOP_IPC.gameCenterEvent, onEvent);
      };
    },
    onTeamGroupChanged(listener) {
      const onEvent = (_event: IpcRendererEvent, value: Parameters<typeof listener>[0]): void =>
        listener(value);
      ipcRenderer.on(DESKTOP_IPC.teamGroupChanged, onEvent);
      return () => {
        ipcRenderer.removeListener(DESKTOP_IPC.teamGroupChanged, onEvent);
      };
    },
    getTeamOfficeSnapshot: () => ipcRenderer.invoke(DESKTOP_IPC.teamOfficeSnapshot),
    listTeamLetters: (id) => ipcRenderer.invoke(DESKTOP_IPC.teamLetters, id),
    listTeamDirectChats: () => ipcRenderer.invoke(DESKTOP_IPC.teamDirectList),
    previewTeamGithubSkill: (input) =>
      ipcRenderer.invoke(DESKTOP_IPC.teamGithubSkillPreview, input),
    confirmTeamGithubSkill: (input) =>
      ipcRenderer.invoke(DESKTOP_IPC.teamGithubSkillConfirm, input),
    listTeamSkills: (characterId) => ipcRenderer.invoke(DESKTOP_IPC.teamSkillList, characterId),
    removeTeamSkill: (input) => ipcRenderer.invoke(DESKTOP_IPC.teamSkillRemove, input),
    teamReplyModel: (input) => ipcRenderer.invoke(DESKTOP_IPC.teamReplyModel, input),
    listTeamWorkTasks: (characterId) => ipcRenderer.invoke(DESKTOP_IPC.teamWorkTasks, characterId),
    getTeamReadSettings: (characterId) =>
      ipcRenderer.invoke(DESKTOP_IPC.teamReadSettingsGet, characterId),
    changeTeamReadSettings: (input) =>
      ipcRenderer.invoke(DESKTOP_IPC.teamReadSettingsChange, input),
    getTeamWorkProject: (characterId) =>
      ipcRenderer.invoke(DESKTOP_IPC.teamWorkProjectGet, characterId),
    setTeamWorkProject: (input) => ipcRenderer.invoke(DESKTOP_IPC.teamWorkProjectSet, input),
    startTeamDirectRun: (input) => invokeCoded(DESKTOP_IPC.teamDirectStart, input),
    openConversation: (input) => ipcRenderer.invoke(DESKTOP_IPC.chatOpenConversation, input),
    closeConversation: (subscriptionId) =>
      ipcRenderer.invoke(DESKTOP_IPC.chatCloseConversation, subscriptionId),
    listMessages: (input) => ipcRenderer.invoke(DESKTOP_IPC.chatListMessages, input),
    listChatModels: () => ipcRenderer.invoke(DESKTOP_IPC.chatListModels),
    listModelServices: () => ipcRenderer.invoke(DESKTOP_IPC.modelListServices),
    refreshPluginModelProvider: (providerId) =>
      ipcRenderer.invoke(DESKTOP_IPC.modelRefreshPluginProvider, providerId),
    setPluginModelDefault: (profileId, offeringId) =>
      ipcRenderer.invoke(DESKTOP_IPC.modelSetPluginDefaultModel, profileId, offeringId),
    onModelProvidersChanged(listener) {
      const handler = () => listener();
      ipcRenderer.on(DESKTOP_IPC.modelProvidersChanged, handler);
      return () => {
        ipcRenderer.removeListener(DESKTOP_IPC.modelProvidersChanged, handler);
      };
    },
    getModelSettings: () => ipcRenderer.invoke(DESKTOP_IPC.chatGetModelSettings),
    saveModelSettings: (input) => ipcRenderer.invoke(DESKTOP_IPC.chatSaveModelSettings, input),
    selectModelProfile: (profileId, offeringId) =>
      ipcRenderer.invoke(DESKTOP_IPC.modelSelectProfile, profileId, offeringId),
    removeModelProfile: (profileId) =>
      ipcRenderer.invoke(DESKTOP_IPC.modelRemoveProfile, profileId),
    subagentRequest: (input) => ipcRenderer.invoke(DESKTOP_IPC.subagentRequest, input),
    startRun: (input) => {
      const original = checked;
      checked = pending = undefined;
      const direct = Boolean(submit?.eventPhase);
      submit = undefined;
      const matches =
        original !== undefined &&
        original.sessionId === input.sessionId &&
        original.conversationMode === input.conversationMode &&
        original.content === input.content;
      return invokeCoded(DESKTOP_IPC.chatStartRun, input, direct || matches);
    },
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
