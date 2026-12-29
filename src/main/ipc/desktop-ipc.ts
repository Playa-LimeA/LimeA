import { registerMcpIpc } from './mcp-ipc';
import { createGamePackDownloads } from './game-pack-downloads';
import type { CharacterMarketSource } from '../../shared/contracts/character-market';
import {
  GAME_CENTER_ERRORS,
  gameCenterRequestSchema,
  type GameCenterResponse,
} from '../../shared/contracts/game-center';
import {
  listGameModelOptions,
  usableAssignments,
  withTrustedCreateFields,
  type GameCenterModelStore,
} from '../settings/game-center-models';
import { registerExternalAgentsIpc } from './external-agents-ipc';
import {
  createExternalWorkConfirmation,
  type ExternalWorkLaunchConfirmation,
} from './external-work-confirmation';
import { registerConnectionIpc } from './connection-ipc';
import { teamGroupApprovalScopeSchema } from '../../shared/contracts/approvals';
import { createConnectionApprovalCards } from './connection-approval-card';
import { z } from 'zod';
import type { SessionInputRequest } from '../../shared/contracts/session-inputs';
import { pluginId as pluginIdSchema } from '../../shared/contracts/plugin-common';
import { registerTerminalIpc } from './terminal-ipc';
import { registerAttachmentIpc } from './attachment-ipc';
import { registerBrowserIpc } from './browser-ipc';
import type { createBrowserHost } from '../browser/browser-host';
import { agentRequestSchema } from '../../shared/contracts/subagents';
import { ASK_ERROR_CODES, answerQuestionInputSchema } from '../../shared/contracts/tools/ask';
import { continuePopQuizInputSchema } from '../../shared/contracts/tools/pop-quiz';
import type { createAskSettingsStore } from '../settings/ask-settings-store';
import { modelPreferencesSchema } from '../../shared/contracts/model-preferences';
import { modelAssistanceSettingsPatchSchema } from '../../shared/contracts/model-assistance';
import { nextMessageSuggestionRequestSchema } from '../../shared/contracts/next-message-suggestion';
import { app, ipcMain, dialog, net, safeStorage, shell } from 'electron';
import { registerSpeechIpc } from './speech-ipc';
import { registerCharacterIpc } from './character-ipc';
import { registerPluginMarketIpc } from './plugin-market-ipc';
import { registerFilesIpc } from './files-ipc';
import { registerKnowledgeIpc } from './knowledge-ipc';
import { registerMemoryIpc } from './memory-ipc';
import { registerFirstLaunchIpc } from './first-launch-ipc';
import {
  teamDirectSubmissionSchema,
  teamReplyModelRequestSchema,
} from '../../shared/contracts/team-direct';
import { teamRosterRequest, teamMemberId } from '../../shared/contracts/team-messaging';
import { teamGroupApiRequestSchema, type TeamGroupResult } from '../../shared/contracts/team-group';
import { setTeamWorkProjectSchema } from '../../shared/contracts/team-work';
import { teamReadSettingsRequestSchema } from '../../shared/contracts/team-read';
import {
  confirmGithubSkillSchema,
  previewGithubSkillSchema,
  teamSkillNameSchema,
} from '../../shared/contracts/team-skills';
import { momentsRequestSchema } from '../../shared/contracts/moments';
import { registerConversationCommandIpc } from './conversation-command-ipc';
import { messageImageInputSchema } from '../../shared/contracts/local-images';
import {
  imageAnnotationInputSchema,
  imageAnnotationSaveSchema,
} from '../../shared/contracts/image-annotation';
import type { BrowserWindow, IpcMainInvokeEvent, WebContents } from 'electron';
import {
  saveImageConfigSchema,
  IMAGE_SERVICE_ID,
  imagePreviewRequest,
  imageOutputRequest,
} from '../../shared/contracts/image-generation';
import { saveSearchSourceSchema, searchProviderId } from '../../shared/contracts/web-search';
import {
  pluginCommandInputSchema,
  pluginViewMode,
  setPluginTeamDirectEnabledSchema,
} from '../../shared/contracts/plugin-management';
import { updateTownEventSettingsSchema } from '../../shared/contracts/town-events';
import { removeSkillInputSchema, setSkillEnabledInputSchema } from '../../shared/contracts/skills';
import { usageStatsRangeSchema, type UsageStatsRequest } from '../../shared/contracts/usage-stats';
import { fileChangeDiffRequestSchema } from '../../shared/contracts/file-change-diff';
import {
  fileChangeCardRequestSchema,
  fileChangePreviewRequestSchema,
  fileChangeRewindRequestSchema,
  latestFileChangesRequestSchema,
} from '../../shared/contracts/file-changes';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { emptyGitStatus, readGitStatus } from '../git/git-status';
import { commitChanges, pushChanges } from '../git/git-actions';
import { listBranches, switchBranch } from '../git/git-branches';
import { readGitGraph } from '../git/git-graph';
import { isAllowedWorkspace } from '../git/git-workspace';
import { normalizeCommitPaths } from '../git/git-stage-select';
import type {
  GitCommitInput,
  GitPushInput,
  GitSwitchBranchInput,
} from '../../shared/contracts/git';
import {
  chooseAvatarImage,
  chooseCoverImage,
  toAvatarDataUrl,
  toCoverDataUrl,
} from '../media/avatar-image';
import { createSiteIconLoader } from '../../infrastructure/web/site-icon';
import type { AppInfo, WindowState } from '../../shared/contracts/app';
import { appUpdateActionSchema } from '../../shared/contracts/app-updates';
import type { createAppUpdateHost } from '../updates/app-update-host';
import type { createAnnouncementService } from '../announcements/announcement-service';
import { MAX_CONVERSATION_SUBSCRIPTIONS } from '../../shared/contracts/message-limits';
import { DESKTOP_IPC } from '../../shared/protocol/desktop-ipc';
import { registerProjectEditorIpc } from './project-editor-ipc';
import type { WindowManager } from '../windows/window-manager';
import { getSystemLanguage, tHost } from '../i18n/host-i18n';
import { canCallModelProfile, getModelEndpoint } from '../../shared/models/model-endpoint';
import type { StartupStateStore } from '../lifecycle/startup-state';
import type { Workspace, PermissionMode } from '../../shared/contracts/workspaces';
import type { ActiveConversationMode } from '../../shared/conversation-modes';
import type { ChooseAvatarResult, ChooseCoverResult } from '../../shared/contracts/user-profile';
import type { createBackendHost } from '../backend/backend-host';
import type { ModelSettingsCoordinator } from '../settings/model-settings-coordinator';
import type { createUserProfileStore } from '../settings/user-profile-store';
import type { createAppearanceSettingsStore } from '../settings/appearance-settings-store';
import type { createFirstLaunchSetup } from '../settings/first-launch-setup';
import type { createFirstLaunchWindow } from '../windows/first-launch-window';
import type { GameCenterWindow } from '../windows/game-center-window';
import { resolveThemeColors } from '../../shared/contracts/appearance';
import type {
  ChatMessage,
  ChatConversationSnapshot,
  ChatMessageCursor,
  ChatPage,
  ChatSession,
  ChatConversationBranch,
  ChatSideChat,
  StartSideChatRunInput,
  ChatSessionCursor,
  WorkSessionAttention,
  ChatModelOption,
  ModelServiceVendor,
  ModelSettingsView,
  SaveModelSettingsInput,
  StartChatRunInput,
  StartChatRunResult,
} from '../../shared/contracts/chat';

function encryptServiceKey(providerId: string, endpoint: string, apiKey: string) {
  if (
    !safeStorage.isEncryptionAvailable() ||
    (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
  )
    throw new Error('系统密钥保护不可用');
  return safeStorage
    .encryptString(JSON.stringify({ providerId, endpoint, apiKey }))
    .toString('base64');
}

export function registerDesktopIpc(
  windows: WindowManager,
  startup: StartupStateStore,
  backend: ReturnType<typeof createBackendHost>,
  modelSettings: ModelSettingsCoordinator,
  userProfile: ReturnType<typeof createUserProfileStore>,
  appearanceSettings: ReturnType<typeof createAppearanceSettingsStore>,
  askSettings: ReturnType<typeof createAskSettingsStore>,
  browser: ReturnType<typeof createBrowserHost>,
  computer: ReturnType<typeof import('../computer/host').createComputerHost>,
  firstLaunch: {
    setup: ReturnType<typeof createFirstLaunchSetup>;
    window: ReturnType<typeof createFirstLaunchWindow>;
    onDeferred: (window: BrowserWindow) => void;
    onFinished: () => void;
  },
  appUpdates: ReturnType<typeof createAppUpdateHost>,
  announcements: ReturnType<typeof createAnnouncementService>,
  gameCenter: GameCenterWindow,
  gameCenterModels: GameCenterModelStore,
  readMarketSource: () => Promise<CharacterMarketSource>,
): () => Promise<void> {
  const gamePacks = createGamePackDownloads(readMarketSource, {
    userData: app.getPath('userData'),
    async choose() {
      const owner = gameCenter.getWindow();
      if (!owner || owner.isDestroyed()) return;
      const result = await dialog.showOpenDialog(owner, {
        properties: ['openDirectory', 'createDirectory'],
      });
      if (!result.canceled && !owner.isDestroyed()) return result.filePaths[0];
    },
  });
  const confirmExternalWork = createExternalWorkConfirmation();
  const subscriptions = new Map<string, object>();
  const owners = new Map<WebContents, { generation: number; dispose: () => Promise<void> }>();
  const clearSubscriptions = (): Promise<void> => {
    const owned = [...subscriptions.keys()];
    subscriptions.clear();
    return Promise.allSettled(
      owned.map((subscriptionId) =>
        backend.request<void>({ type: 'close-conversation', subscriptionId }),
      ),
    ).then(() => undefined);
  };
  type FrameSource = 'main' | 'first-launch' | 'game-center';
  const sourceWindow = (source: FrameSource): BrowserWindow | undefined =>
    source === 'main'
      ? windows.getMainWindow()
      : source === 'first-launch'
        ? firstLaunch.window.getWindow()
        : gameCenter.getWindow();
  /** 按接口传入允许的窗口来源；未列出的窗口一律拒绝。 */
  function assertFrame(event: IpcMainInvokeEvent, sources: readonly FrameSource[]): BrowserWindow {
    for (const window of sources.map(sourceWindow)) {
      if (
        window &&
        !window.isDestroyed() &&
        event.sender === window.webContents &&
        event.senderFrame === window.webContents.mainFrame
      )
        return window;
    }
    throw new Error(tHost('errors.requestSource'));
  }
  const assertMainFrame = (event: IpcMainInvokeEvent) => assertFrame(event, ['main']);
  const assertFirstLaunchFrame = (event: IpcMainInvokeEvent) =>
    assertFrame(event, ['main', 'first-launch']);
  // 游戏中心窗口只开放窗口控制、外观读取和系统语言。
  const assertShellFrame = (event: IpcMainInvokeEvent) =>
    assertFrame(event, ['main', 'first-launch', 'game-center']);

  function ownWindowRequest(event: IpcMainInvokeEvent, window: BrowserWindow): () => boolean {
    const sender = event.sender;
    let owner = owners.get(sender);
    if (!owner) {
      const isMain = window === windows.getMainWindow();
      const invalidate = (): Promise<void> => {
        record.generation++;
        return isMain ? clearSubscriptions() : Promise.resolve();
      };
      const onOwnerGone = () => {
        void invalidate();
      };
      const onNavigation = (event: { isMainFrame: boolean; isSameDocument: boolean }) => {
        if (event.isMainFrame && !event.isSameDocument) onOwnerGone();
      };
      const onDestroyed = () => {
        owners.delete(sender);
        onOwnerGone();
      };
      const record = {
        generation: 0,
        dispose() {
          sender.off('did-start-navigation', onNavigation);
          sender.off('render-process-gone', onOwnerGone);
          sender.off('destroyed', onDestroyed);
          return invalidate();
        },
      };
      sender.on('did-start-navigation', onNavigation);
      sender.on('render-process-gone', onOwnerGone);
      sender.once('destroyed', onDestroyed);
      owners.set(sender, record);
      owner = record;
    }
    const frame = event.senderFrame;
    const generation = owner.generation;
    return () =>
      owners.get(sender)?.generation === generation &&
      !sender.isDestroyed() &&
      sender.mainFrame === frame;
  }

  const ownRequest = (event: IpcMainInvokeEvent) => ownWindowRequest(event, assertMainFrame(event));
  const disposeTerminalIpc = registerTerminalIpc(backend, assertMainFrame);
  const attachmentIpc = registerAttachmentIpc({ backend, assertMainFrame });
  ipcMain.handle(DESKTOP_IPC.computerRequest, (event, input: unknown, pickerGrant?: unknown) => {
    const parent = assertMainFrame(event);
    const trusted =
      typeof pickerGrant === 'boolean' && parent.isFocused() && parent.isVisible()
        ? pickerGrant
        : undefined;
    return computer.ui(input, trusted);
  });
  const disposeBrowserIpc = registerBrowserIpc({ browser, backend, assertMainFrame });
  const disposeProjectEditor = registerProjectEditorIpc({
    backend,
    windows,
    ownRequest,
  });
  const disposeFirstLaunch = registerFirstLaunchIpc({
    setup: firstLaunch.setup,
    assertMainFrame: assertFirstLaunchFrame,
    assertSetupFrame(event) {
      const window = assertFirstLaunchFrame(event);
      if (window !== firstLaunch.window.getWindow()) throw new Error(tHost('errors.requestSource'));
      return window;
    },
    ownRequest(event) {
      const isCurrent = ownWindowRequest(event, assertFirstLaunchFrame(event));
      return () => startup.getSnapshot().phase !== 'quitting' && isCurrent();
    },
    onDeferred(window) {
      if (window === firstLaunch.window.getWindow()) firstLaunch.onDeferred(window);
    },
    onFinished(window) {
      if (window === firstLaunch.window.getWindow()) firstLaunch.onFinished();
    },
  });
  /**
   * git 通道只允许作用于已登记的工作区。
   *
   * 只校验「是绝对路径」不够：渲染进程可以传任意目录，等于把本机所有仓库的
   * 读写权限交给了渲染层（插件也在渲染层跑）。判定逻辑抽在
   * `git-workspace.ts` 的纯函数里，便于脱离 Electron 单测。
   *
   * 拒绝时不抛异常：抛出会把文案钉死在主进程的 tHost（系统语言），
   * 而应用语言是用户可配的。统一返回带 errorCode 的结果，由渲染侧本地化。
   */
  /** 写操作被白名单拒绝时的统一返回值。 */
  const gitDeniedResult = () => ({
    ok: false as const,
    errorCode: 'workspace-denied' as const,
    error: null,
    status: emptyGitStatus(true, 'workspace-denied'),
  });

  async function isGitWorkspaceAllowed(
    root: string,
    mode: 'read' | 'write',
    sessionId?: string,
  ): Promise<boolean> {
    if (sessionId !== undefined) {
      const binding = await backend.request<{ root: string } | null>({
        type: 'get-bound-workspace',
        sessionId: z.string().min(1).max(128).parse(sessionId),
      });
      return Boolean(binding && isAllowedWorkspace([binding.root], root, mode));
    }
    // 工作区按模式登记，白名单取全部可见目录的并集，避免跨模式误拒。
    const roots = await backend.request<string[]>({ type: 'get-workspace-roots' });
    return isAllowedWorkspace(roots, root, mode);
  }

  const disposeSpeech = registerSpeechIpc({
    windows,
    backend,
    assertMainFrame,
    readUserProfile: userProfile.get,
  });
  const disposePluginMarket = registerPluginMarketIpc({ backend, assertMainFrame });
  const disposeCharacters = registerCharacterIpc({
    windows,
    backend,
    assertMainFrame,
    assertMarketPreferencesFrame: assertFirstLaunchFrame,
    onMarketSourceChanged(source) {
      appUpdates.sourceChanged(source);
      announcements.sourceChanged(source);
      const center = gameCenter.getWindow();
      if (center && !center.isDestroyed() && !center.webContents.isDestroyed())
        center.webContents.send(DESKTOP_IPC.gameCenterEvent, { type: 'game-pack-source', source });
    },
  });
  ipcMain.handle(DESKTOP_IPC.getAppUpdateState, (event) => {
    assertMainFrame(event);
    return appUpdates.getState();
  });
  ipcMain.handle(DESKTOP_IPC.requestAppUpdate, (event, raw: unknown) => {
    const isCurrent = ownRequest(event);
    return appUpdates.request(
      appUpdateActionSchema.parse(raw),
      () => startup.getSnapshot().phase === 'shell-ready' && isCurrent(),
    );
  });
  ipcMain.handle(DESKTOP_IPC.getAnnouncementState, (event) => {
    assertMainFrame(event);
    return announcements.getState();
  });
  ipcMain.handle(DESKTOP_IPC.refreshAnnouncements, (event) => {
    assertMainFrame(event);
    return announcements.refresh();
  });
  ipcMain.handle(DESKTOP_IPC.acknowledgeAnnouncements, (event, noticeRevision: unknown) => {
    assertMainFrame(event);
    if (
      typeof noticeRevision !== 'number' ||
      !Number.isSafeInteger(noticeRevision) ||
      noticeRevision < 0
    )
      throw new Error('announcement-notice-revision-invalid');
    return announcements.acknowledge(noticeRevision);
  });
  const disposeFiles = registerFilesIpc({ backend, assertMainFrame });
  const disposeConnections = registerConnectionIpc({ backend, assertMainFrame });
  const disposeKnowledge = registerKnowledgeIpc({ backend, assertMainFrame });
  const disposeMcp = registerMcpIpc({ backend, assertMainFrame });
  const disposeMemory = registerMemoryIpc({
    backend,
    assertMainFrame,
    assertOverviewFrame: assertFirstLaunchFrame,
  });
  const disposeExternalAgents = registerExternalAgentsIpc({
    backend,
    assertMainFrame,
    window: () => windows.getMainWindow(),
  });
  ipcMain.handle(DESKTOP_IPC.momentsRequest, async (event, raw: unknown) => {
    assertMainFrame(event);
    const parsed = momentsRequestSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, code: 'moments-invalid-request' };
    try {
      await backend.start();
      assertMainFrame(event);
      return { ok: true, value: await backend.request({ type: 'moments', input: parsed.data }) };
    } catch {
      return { ok: false, code: 'moments-operation-failed' };
    }
  });
  const disposeConversationCommands = registerConversationCommandIpc({
    backend,
    assertMainFrame,
    modelSettings,
    userProfile,
  });
  ipcMain.handle(DESKTOP_IPC.getPluginSettings, async (event) => {
    assertMainFrame(event);
    await backend.start();
    assertMainFrame(event);
    return backend.request({ type: 'get-plugin-settings' });
  });
  ipcMain.handle(DESKTOP_IPC.getImageGenerationSettings, async (event) => {
    assertMainFrame(event);
    await backend.start();
    assertMainFrame(event);
    return backend.request({ type: 'get-image-generation-settings' });
  });
  ipcMain.handle(DESKTOP_IPC.testImageGenerationModel, (event, raw: unknown) => {
    assertMainFrame(event);
    return backend.request({
      type: 'test-image-generation-model',
      expectedRevision: z.number().int().nonnegative().parse(raw),
    });
  });
  ipcMain.handle(DESKTOP_IPC.saveImageGenerationSettings, (event, raw: unknown) => {
    assertMainFrame(event);
    const { apiKey, ...input } = saveImageConfigSchema.parse(raw);
    const credential = apiKey
      ? encryptServiceKey(IMAGE_SERVICE_ID, input.endpoint, apiKey)
      : undefined;
    return backend.request({
      type: 'save-image-generation-settings',
      input,
      ...(credential ? { credential } : {}),
    });
  });
  ipcMain.handle(DESKTOP_IPC.getGeneratedImage, (event, raw: unknown) => {
    assertMainFrame(event);
    return backend.request({ type: 'get-generated-image', input: imagePreviewRequest.parse(raw) });
  });
  ipcMain.handle(DESKTOP_IPC.retryGeneratedImageOutput, (event, raw: unknown) => {
    assertMainFrame(event);
    return backend.request({
      type: 'retry-generated-image-output',
      input: imageOutputRequest.parse(raw),
    });
  });
  ipcMain.handle(DESKTOP_IPC.getSearchSettings, async (event) => {
    assertMainFrame(event);
    await backend.start();
    assertMainFrame(event);
    return backend.request({ type: 'get-search-settings' });
  });
  ipcMain.handle(DESKTOP_IPC.selectSearchProvider, (event, providerId: string | null) => {
    assertMainFrame(event);
    if (providerId !== null) searchProviderId.parse(providerId);
    return backend.request({ type: 'select-search-provider', providerId });
  });
  ipcMain.handle(DESKTOP_IPC.saveSearchSource, (event, raw: unknown) => {
    assertMainFrame(event);
    const parsed = saveSearchSourceSchema.parse(raw);
    let credential: string | null | undefined;
    if (parsed.apiKey)
      credential = encryptServiceKey(parsed.providerId, parsed.endpoint, parsed.apiKey);
    else if (parsed.clearKey) credential = null;
    return backend.request({
      type: 'save-search-source',
      input: {
        providerId: parsed.providerId,
        endpoint: parsed.endpoint,
        options: parsed.options,
        ...(credential !== undefined ? { credential } : {}),
      },
    });
  });
  ipcMain.handle(DESKTOP_IPC.testSearchProvider, (event, providerId: string) => {
    assertMainFrame(event);
    return backend.request({
      type: 'test-search-provider',
      providerId: searchProviderId.parse(providerId),
    });
  });
  ipcMain.handle(DESKTOP_IPC.importPlugin, async (event, updatePluginId?: string) => {
    assertMainFrame(event);
    const result = await dialog.showOpenDialog(windows.getMainWindow()!, {
      properties: ['openDirectory'],
    });
    assertMainFrame(event);
    if (result.canceled || !result.filePaths[0]) return null;
    return backend.request({
      type: 'import-plugin',
      directory: result.filePaths[0],
      ...(updatePluginId === undefined
        ? {}
        : { updatePluginId: pluginIdSchema.parse(updatePluginId) }),
    });
  });
  ipcMain.handle(
    DESKTOP_IPC.setPluginEnabled,
    (event, input: { pluginId: string; enabled: boolean }) => {
      assertMainFrame(event);
      if (typeof input?.enabled !== 'boolean') throw new Error('Invalid plugin state');
      return backend.request({
        type: 'set-plugin-enabled',
        pluginId: pluginIdSchema.parse(input.pluginId),
        enabled: input.enabled,
      });
    },
  );
  ipcMain.handle(DESKTOP_IPC.setPluginTeamDirectEnabled, (event, input: unknown) => {
    assertMainFrame(event);
    return backend.request({
      type: 'set-plugin-team-direct-enabled',
      input: setPluginTeamDirectEnabledSchema.parse(input),
    });
  });
  ipcMain.handle(DESKTOP_IPC.setPluginViewMode, (event, input: { viewMode?: string }) => {
    assertMainFrame(event);
    return backend.request({
      type: 'set-plugin-view-mode',
      viewMode: pluginViewMode.parse(input?.viewMode),
    });
  });
  ipcMain.handle(DESKTOP_IPC.removePlugin, (event, pluginId: string) => {
    assertMainFrame(event);
    return backend.request({
      type: 'remove-plugin',
      pluginId: pluginIdSchema.parse(pluginId),
    });
  });
  ipcMain.handle(DESKTOP_IPC.getSkills, async (event) => {
    assertMainFrame(event);
    await backend.start();
    assertMainFrame(event);
    return backend.request({ type: 'get-skills' });
  });
  ipcMain.handle(DESKTOP_IPC.setSkillEnabled, async (event, raw: unknown) => {
    assertMainFrame(event);
    const input = setSkillEnabledInputSchema.parse(raw);
    await backend.start();
    assertMainFrame(event);
    return backend.request({ type: 'set-skill-enabled', input });
  });
  ipcMain.handle(DESKTOP_IPC.importSkill, async (event) => {
    assertMainFrame(event);
    const window = windows.getMainWindow();
    if (!window) return null;
    const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
    assertMainFrame(event);
    if (result.canceled || !result.filePaths[0]) return null;
    await backend.start();
    assertMainFrame(event);
    return backend.request({ type: 'import-skill', directory: result.filePaths[0] });
  });
  ipcMain.handle(DESKTOP_IPC.removeSkill, async (event, raw: unknown) => {
    assertMainFrame(event);
    const input = removeSkillInputSchema.parse(raw);
    await backend.start();
    assertMainFrame(event);
    return backend.request({ type: 'remove-skill', input });
  });
  ipcMain.handle(DESKTOP_IPC.rescanSkills, async (event) => {
    assertMainFrame(event);
    await backend.start();
    assertMainFrame(event);
    return backend.request({ type: 'rescan-skills' });
  });
  ipcMain.handle(DESKTOP_IPC.openSkillsFolder, async (event) => {
    assertMainFrame(event);
    await backend.start();
    assertMainFrame(event);
    const directory = join(app.getPath('userData'), 'storage', 'skills');
    await mkdir(directory, { recursive: true });
    const failure = await shell.openPath(directory);
    if (failure) throw new Error(tHost('errors.skillsFolder'));
  });
  ipcMain.handle(DESKTOP_IPC.pluginCommand, (event, raw: unknown) => {
    assertMainFrame(event);
    const input = pluginCommandInputSchema.parse(raw);
    return backend.request({ type: 'plugin-command', input });
  });
  ipcMain.handle(DESKTOP_IPC.getTownEventSettings, (event) => {
    assertMainFrame(event);
    return backend.request({ type: 'get-town-event-settings' });
  });
  ipcMain.handle(DESKTOP_IPC.updateTownEventSettings, (event, raw: unknown) => {
    assertMainFrame(event);
    const input = updateTownEventSettingsSchema.parse(raw);
    return backend.request({ type: 'update-town-event-settings', input });
  });
  ipcMain.handle(DESKTOP_IPC.getCommandSettings, (event, refresh?: boolean) => {
    const window = assertFirstLaunchFrame(event);
    if (refresh !== undefined && typeof refresh !== 'boolean') throw new Error('Invalid refresh');
    if (refresh && window === firstLaunch.window.getWindow()) assertMainFrame(event);
    return backend.request({ type: 'get-command-settings', ...(refresh ? { refresh: true } : {}) });
  });
  ipcMain.handle(DESKTOP_IPC.saveCommandSettings, (event, selected: string) => {
    assertMainFrame(event);
    return backend.request({ type: 'save-command-settings', selected });
  });
  ipcMain.handle(
    DESKTOP_IPC.getGitStatus,
    async (event, workspaceRoot: string, sessionId?: string) => {
      assertMainFrame(event);
      if (typeof workspaceRoot !== 'string' || !isAbsolute(workspaceRoot))
        throw new Error(tHost('errors.requestSource'));
      if (!(await isGitWorkspaceAllowed(workspaceRoot, 'read', sessionId)))
        return emptyGitStatus(true, 'workspace-denied');
      return readGitStatus(workspaceRoot);
    },
  );
  ipcMain.handle(DESKTOP_IPC.gitCommit, async (event, raw: GitCommitInput) => {
    assertMainFrame(event);
    if (!raw || typeof raw.workspaceRoot !== 'string' || !isAbsolute(raw.workspaceRoot))
      throw new Error(tHost('errors.requestSource'));
    const message = typeof raw.message === 'string' ? raw.message.trim() : '';
    if (!message || message.length > 5000) throw new Error(tHost('errors.requestSource'));
    if (!(await isGitWorkspaceAllowed(raw.workspaceRoot, 'write', raw.sessionId)))
      return gitDeniedResult();
    // paths 只做类型收口；数量上限和「只认快照里存在的路径」由 commitChanges 兜底。
    // 注意 normalizeCommitPaths 区分「没传」（undefined）和「空数组」（[]）：
    // 前者表示按开关推导全部，后者表示一个都不提交（空数组在这里是 truthy，会被传下去）。
    const paths = normalizeCommitPaths(raw.paths);
    return commitChanges({
      workspaceRoot: raw.workspaceRoot,
      message,
      includeUnstaged: raw.includeUnstaged === true,
      includeUntracked: raw.includeUntracked === true,
      ...(paths ? { paths } : {}),
    });
  });
  ipcMain.handle(DESKTOP_IPC.gitPush, async (event, raw: GitPushInput) => {
    assertMainFrame(event);
    if (!raw || typeof raw.workspaceRoot !== 'string' || !isAbsolute(raw.workspaceRoot))
      throw new Error(tHost('errors.requestSource'));
    if (!(await isGitWorkspaceAllowed(raw.workspaceRoot, 'write', raw.sessionId)))
      return gitDeniedResult();
    return pushChanges({ workspaceRoot: raw.workspaceRoot });
  });
  ipcMain.handle(DESKTOP_IPC.gitGraph, async (event, workspaceRoot: string, sessionId?: string) => {
    assertMainFrame(event);
    if (typeof workspaceRoot !== 'string' || !isAbsolute(workspaceRoot))
      throw new Error(tHost('errors.requestSource'));
    if (!(await isGitWorkspaceAllowed(workspaceRoot, 'read', sessionId)))
      return { commits: [], current: null, errorCode: 'workspace-denied' as const };
    return readGitGraph(workspaceRoot);
  });
  ipcMain.handle(
    DESKTOP_IPC.gitBranches,
    async (event, workspaceRoot: string, sessionId?: string) => {
      assertMainFrame(event);
      if (typeof workspaceRoot !== 'string' || !isAbsolute(workspaceRoot))
        throw new Error(tHost('errors.requestSource'));
      if (!(await isGitWorkspaceAllowed(workspaceRoot, 'read', sessionId)))
        return { branches: [], current: null, errorCode: 'workspace-denied' as const };
      return listBranches(workspaceRoot);
    },
  );
  ipcMain.handle(DESKTOP_IPC.gitSwitchBranch, async (event, raw: GitSwitchBranchInput) => {
    assertMainFrame(event);
    if (!raw || typeof raw.workspaceRoot !== 'string' || !isAbsolute(raw.workspaceRoot))
      throw new Error(tHost('errors.requestSource'));
    // 分支名合法性交给 git 自己判断（check-ref-format），这里只挡明显的无效输入。
    const branch = typeof raw.branch === 'string' ? raw.branch.trim() : '';
    if (!branch || branch.length > 250) throw new Error(tHost('errors.requestSource'));
    if (!(await isGitWorkspaceAllowed(raw.workspaceRoot, 'write', raw.sessionId)))
      return gitDeniedResult();
    return switchBranch({ workspaceRoot: raw.workspaceRoot, branch, create: raw.create === true });
  });
  ipcMain.handle(DESKTOP_IPC.listCommands, (event, sessionId: string) => {
    assertMainFrame(event);
    return backend.request({ type: 'list-commands', sessionId });
  });
  ipcMain.handle(DESKTOP_IPC.subagentRequest, (event, input) => {
    assertMainFrame(event);
    return backend.request({ type: 'subagents', input: agentRequestSchema.parse(input) });
  });
  ipcMain.handle(DESKTOP_IPC.listSessionTodos, (event, sessionId: string) => {
    assertMainFrame(event);
    if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 192)
      throw new Error(tHost('errors.requestSource'));
    return backend.request({ type: 'list-session-todos', sessionId });
  });
  // 定时任务管理：主进程只做来源与标识长度校验，语义校验在后台服务层。
  const automationIdInput = (value: unknown): string => {
    if (typeof value !== 'string' || value.length === 0 || value.length > 192)
      throw new Error(tHost('errors.requestSource'));
    return value;
  };
  ipcMain.handle(DESKTOP_IPC.listAutomations, (event) => {
    assertMainFrame(event);
    return backend.request({ type: 'list-automations' });
  });
  ipcMain.handle(
    DESKTOP_IPC.createAutomation,
    (event, input: import('../../shared/contracts/automations').AutomationCreateInput) => {
      assertMainFrame(event);
      return backend.request({ type: 'create-automation', input });
    },
  );
  ipcMain.handle(
    DESKTOP_IPC.updateAutomation,
    (
      event,
      automationId: string,
      input: import('../../shared/contracts/automations').AutomationUpdateInput,
    ) => {
      assertMainFrame(event);
      return backend.request({
        type: 'update-automation',
        automationId: automationIdInput(automationId),
        input,
      });
    },
  );
  ipcMain.handle(DESKTOP_IPC.runAutomationNow, (event, automationId: string) => {
    assertMainFrame(event);
    return backend.request({
      type: 'run-automation-now',
      automationId: automationIdInput(automationId),
    });
  });
  ipcMain.handle(DESKTOP_IPC.restartAutomation, (event, automationId: string) => {
    assertMainFrame(event);
    return backend.request({
      type: 'restart-automation',
      automationId: automationIdInput(automationId),
    });
  });
  ipcMain.handle(DESKTOP_IPC.deleteAutomation, (event, automationId: string) => {
    assertMainFrame(event);
    return backend.request({
      type: 'delete-automation',
      automationId: automationIdInput(automationId),
    });
  });
  ipcMain.handle(
    DESKTOP_IPC.listAutomationRuns,
    (
      event,
      input: {
        automationId: string;
        limit?: number;
        before?: { createdAt: number; runId: string } | null;
      },
    ) => {
      assertMainFrame(event);
      return backend.request({ type: 'list-automation-runs', input });
    },
  );
  ipcMain.handle(DESKTOP_IPC.deleteAutomationRun, (event, runId: string) => {
    assertMainFrame(event);
    return backend.request({
      type: 'delete-automation-run',
      runId: automationIdInput(runId),
    });
  });
  ipcMain.handle(
    DESKTOP_IPC.saveDefaultPermission,
    (event, mode: import('../../shared/contracts/workspaces').PermissionMode) => {
      assertMainFrame(event);
      return backend.request({ type: 'save-default-permission', mode });
    },
  );
  ipcMain.handle(
    DESKTOP_IPC.controlCommand,
    (
      event,
      input: { sessionId: string; input: import('../../shared/contracts/commands').JobInput },
    ) => {
      assertMainFrame(event);
      return backend.request({ type: 'control-command', input });
    },
  );
  ipcMain.handle(DESKTOP_IPC.listQuestions, (event, sessionId: string) => {
    assertMainFrame(event);
    return backend.request({ type: 'list-questions', sessionId });
  });
  for (const action of ['answerQuestion', 'continuePopQuiz'] as const)
    ipcMain.handle(DESKTOP_IPC[action], async (event, raw: unknown) => {
      assertMainFrame(event);
      try {
        const parsed =
          action === 'answerQuestion'
            ? answerQuestionInputSchema
                .transform((input) => ({ type: 'answer-question' as const, input }))
                .safeParse(raw)
            : continuePopQuizInputSchema
                .transform((input) => ({ type: 'continue-pop-quiz' as const, input }))
                .safeParse(raw);
        if (!parsed.success) return { ok: false, code: 'ask-answer-invalid' };
        return {
          ok: true,
          value: await backend.request(parsed.data),
        };
      } catch (error) {
        const detail =
          error && typeof error === 'object' && 'detail' in error ? error.detail : undefined;
        const code =
          detail && typeof detail === 'object' && 'code' in detail
            ? detail.code
            : error && typeof error === 'object' && 'code' in error
              ? error.code
              : undefined;
        return {
          ok: false,
          code:
            typeof code === 'string' && (ASK_ERROR_CODES as readonly string[]).includes(code)
              ? code
              : 'ask-io-failed',
        };
      }
    });
  ipcMain.handle(DESKTOP_IPC.getAskSettings, (event) => {
    assertMainFrame(event);
    return askSettings.get();
  });
  ipcMain.handle(DESKTOP_IPC.messageImage, (event, raw: unknown) => {
    assertMainFrame(event);
    return backend.request({ type: 'message-image', input: messageImageInputSchema.parse(raw) });
  });
  ipcMain.handle(DESKTOP_IPC.imageAnnotationGet, (event, raw: unknown) => {
    assertMainFrame(event);
    return backend.request({
      type: 'get-image-annotation',
      input: imageAnnotationInputSchema.parse(raw),
    });
  });
  ipcMain.handle(DESKTOP_IPC.imageAnnotationSave, (event, raw: unknown) => {
    assertMainFrame(event);
    return backend.request({
      type: 'save-image-annotation',
      input: imageAnnotationSaveSchema.parse(raw),
    });
  });
  ipcMain.handle(DESKTOP_IPC.imageAnnotationPlan, (event, raw: unknown) => {
    assertMainFrame(event);
    return backend.request({
      type: 'plan-image-annotation-insert',
      input: imageAnnotationInputSchema.parse(raw),
    });
  });
  ipcMain.handle(DESKTOP_IPC.getModelPreferences, async (event) => {
    assertMainFrame(event);
    return backend.request({ type: 'get-model-preferences' });
  });
  ipcMain.handle(DESKTOP_IPC.saveModelPreferences, async (event, input: unknown) => {
    assertMainFrame(event);
    return backend.request({
      type: 'save-model-preferences',
      input: modelPreferencesSchema.parse(input),
    });
  });
  ipcMain.handle(DESKTOP_IPC.saveAskSettings, (event, raw: unknown) => {
    assertMainFrame(event);
    return askSettings.save(raw);
  });
  ipcMain.handle(DESKTOP_IPC.listApprovals, (event, sessionId: string) => {
    assertMainFrame(event);
    return backend.request({ type: 'list-approvals', sessionId });
  });
  ipcMain.handle(
    DESKTOP_IPC.listModelAttempts,
    (event, input: { sessionId: string; runId: string }) => {
      assertMainFrame(event);
      return backend.request({ type: 'list-model-attempts', input });
    },
  );
  ipcMain.handle(
    DESKTOP_IPC.getModelAttempt,
    (event, input: { sessionId: string; attemptId: string }) => {
      assertMainFrame(event);
      return backend.request({ type: 'get-model-attempt', input });
    },
  );
  ipcMain.handle(DESKTOP_IPC.sessionInput, async (event, input: SessionInputRequest) => {
    assertMainFrame(event);
    // 带附件入队时在任何异步等待之前取得调用页面的所有者键。
    const attachmentOwnerKey =
      input &&
      typeof input === 'object' &&
      input.action === 'enqueue' &&
      input.attachmentIds?.length
        ? attachmentIpc.ownerKey(event)
        : undefined;
    // 入队时记下当前模型档案引用（不含密钥），派发时由主进程按引用现解析。
    let modelSelection: { profileId: string; offeringId: string } | undefined;
    if (input && typeof input === 'object' && input.action === 'enqueue') {
      const view = await modelSettings.getView();
      if (view.activeProfileId && view.offeringId)
        modelSelection = { profileId: view.activeProfileId, offeringId: view.offeringId };
    }
    return backend.request({
      type: 'session-input',
      input,
      ...(modelSelection ? { modelSelection } : {}),
      ...(attachmentOwnerKey ? { attachmentOwnerKey } : {}),
    });
  });
  ipcMain.handle(DESKTOP_IPC.getSessionCacheUsage, (event, input: { sessionId: string }) => {
    assertMainFrame(event);
    return backend.request({ type: 'get-session-cache-usage', input });
  });
  ipcMain.handle(DESKTOP_IPC.getUsageStats, (event, input: UsageStatsRequest) => {
    assertMainFrame(event);
    return backend.request({
      type: 'get-usage-stats',
      input: {
        range: usageStatsRangeSchema.parse(input?.range),
        ...(input.includeFavoriteCharacters === true && { includeFavoriteCharacters: true }),
        ...(input.includeProfileRankings === true && { includeProfileRankings: true }),
        ...(typeof input?.timeZone === 'string' ? { timeZone: input.timeZone } : {}),
      },
    });
  });
  ipcMain.handle(DESKTOP_IPC.getFileChanges, (event, raw: unknown) => {
    assertMainFrame(event);
    return backend.request({
      type: 'get-file-changes',
      input: fileChangeCardRequestSchema.parse(raw),
    });
  });
  ipcMain.handle(DESKTOP_IPC.getFileChangeDiff, (event, raw: unknown) => {
    assertMainFrame(event);
    return backend.request({
      type: 'get-file-change-diff',
      input: fileChangeDiffRequestSchema.parse(raw),
    });
  });
  ipcMain.handle(DESKTOP_IPC.getLatestFileChanges, (event, raw: unknown) => {
    assertMainFrame(event);
    return backend.request({
      type: 'get-latest-file-changes',
      input: latestFileChangesRequestSchema.parse(raw),
    });
  });
  ipcMain.handle(DESKTOP_IPC.previewFileChangesRewind, (event, raw: unknown) => {
    assertMainFrame(event);
    return backend.request({
      type: 'preview-file-changes-rewind',
      input: fileChangePreviewRequestSchema.parse(raw),
    });
  });
  ipcMain.handle(DESKTOP_IPC.rewindFileChanges, (event, raw: unknown) => {
    assertMainFrame(event);
    return backend.request({
      type: 'rewind-file-changes',
      input: fileChangeRewindRequestSchema.parse(raw),
    });
  });
  const approvalCards = createConnectionApprovalCards({
    parent: () => windows.getMainWindow(),
    lookup: (approvalId, group) =>
      backend.request({ type: 'get-pending-approval', approvalId, ...(group && { group }) }),
    icon: async (name) => {
      const settings = await backend.request<
        import('../../shared/contracts/plugin-management').PluginSettingsView
      >({ type: 'get-plugin-settings' });
      return settings.plugins
        .flatMap((plugin) => plugin.tools ?? [])
        .find((tool) => tool.name === name);
    },
    decide: (input) => backend.request({ type: 'decide-approval', input }),
  });
  const mountApprovalSchema = z
    .object({
      approvalId: z.string().min(1).max(192),
      sessionId: z.string().min(1).max(192),
      group: teamGroupApprovalScopeSchema.optional(),
      visible: z.boolean(),
      bounds: z
        .object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
        .strict(),
      dark: z.boolean(),
      accent: z.string().max(80),
      language: z.enum(['zh-CN', 'en-US']),
    })
    .strict();
  ipcMain.handle(DESKTOP_IPC.mountApprovalCard, async (event, raw: unknown) => {
    assertMainFrame(event);
    return approvalCards.mount(mountApprovalSchema.parse(raw));
  });
  ipcMain.handle(
    DESKTOP_IPC.decideApproval,
    async (event, input: { approvalId: string; approved: boolean }) => {
      assertMainFrame(event);
      if (!input || typeof input.approvalId !== 'string' || typeof input.approved !== 'boolean')
        throw new Error('approval-invalid');
      const record = await backend.request<import('../../shared/contracts/approvals').ToolApproval>(
        { type: 'get-pending-approval', approvalId: input.approvalId },
      );
      // Connection writes can only be approved by the isolated inline host surface.
      if (['connection-write', 'mcp-tool'].includes(record.kind ?? '') && input.approved)
        throw new Error('approval-trusted-card-required');
      return backend.request({ type: 'decide-approval', input });
    },
  );

  ipcMain.handle(
    DESKTOP_IPC.chatChooseWorkspace,
    async (event, draftId: string, conversationMode: ActiveConversationMode) => {
      assertMainFrame(event);
      if (typeof draftId !== 'string' || !draftId || draftId.length > 128)
        throw new Error('会话参数无效');
      const isCurrent = ownRequest(event);
      const selected = await dialog.showOpenDialog(windows.getMainWindow()!, {
        properties: ['openDirectory'],
      });
      assertMainFrame(event);
      if (!isCurrent() || selected.canceled || !selected.filePaths[0]) return null;
      return backend.request<Workspace>({
        type: 'register-workspace',
        path: selected.filePaths[0],
        conversationMode,
      });
    },
  );
  ipcMain.handle(DESKTOP_IPC.getWorkspaces, (event, conversationMode: ActiveConversationMode) => {
    assertMainFrame(event);
    return backend.request({ type: 'get-workspaces', conversationMode });
  });
  ipcMain.handle(
    DESKTOP_IPC.selectWorkspace,
    (event, workspaceId: string, conversationMode: ActiveConversationMode) => {
      assertMainFrame(event);
      return backend.request({ type: 'select-workspace', workspaceId, conversationMode });
    },
  );
  ipcMain.handle(
    DESKTOP_IPC.removeWorkspace,
    (event, workspaceId: string, conversationMode: ActiveConversationMode) => {
      assertMainFrame(event);
      return backend.request({ type: 'remove-workspace', workspaceId, conversationMode });
    },
  );
  ipcMain.handle(
    DESKTOP_IPC.setWorkspaceArchived,
    (
      event,
      input: { workspaceId: string; archived: boolean },
      conversationMode: ActiveConversationMode,
    ) => {
      assertMainFrame(event);
      return backend.request({ type: 'set-workspace-archived', input, conversationMode });
    },
  );
  ipcMain.handle(
    DESKTOP_IPC.setWorkspaceOrder,
    (event, workspaceIds: string[], conversationMode: ActiveConversationMode) => {
      assertMainFrame(event);
      return backend.request({ type: 'set-workspace-order', workspaceIds, conversationMode });
    },
  );
  ipcMain.handle(
    DESKTOP_IPC.setPermission,
    (event, input: { sessionId: string; mode: PermissionMode }) => {
      assertMainFrame(event);
      computer.permissionChanging(input.sessionId);
      return backend.request({ type: 'set-permission', input });
    },
  );
  ipcMain.handle(
    DESKTOP_IPC.setReasoningLevel,
    (event, input: { sessionId: string; level: string }) => {
      assertMainFrame(event);
      return backend.request({ type: 'set-reasoning-level', input });
    },
  );
  ipcMain.handle(DESKTOP_IPC.getSandboxState, (event) => {
    assertMainFrame(event);
    const phase = startup.getSnapshot().phase;
    if (phase !== 'shell-ready')
      return {
        status: phase === 'starting' ? 'checking' : 'unavailable',
        platform: process.platform,
        ...(phase === 'starting' ? {} : { errorCode: 'sandbox-host-unavailable' }),
      };
    return backend.request({ type: 'get-sandbox-state' });
  });
  ipcMain.handle(DESKTOP_IPC.retrySandboxSetup, (event) => {
    assertMainFrame(event);
    return backend.request({ type: 'retry-sandbox-setup' });
  });
  ipcMain.handle(
    DESKTOP_IPC.chatGetToolResult,
    (event, input: { sessionId: string; executionId: string }) => {
      assertMainFrame(event);
      return backend.request({ type: 'get-tool-result', input });
    },
  );
  ipcMain.handle(DESKTOP_IPC.getAppInfo, (event): AppInfo => {
    assertMainFrame(event);

    return {
      name: app.getName(),
      version: app.getVersion(),
      platform: process.platform,
      versions: {
        electron: process.versions.electron,
        node: process.versions.node,
        chrome: process.versions.chrome,
      },
    };
  });
  ipcMain.handle(DESKTOP_IPC.getSystemLanguage, (event) => {
    assertShellFrame(event);
    return getSystemLanguage();
  });
  ipcMain.handle(DESKTOP_IPC.getStartupState, (event) => {
    assertFirstLaunchFrame(event);
    return startup.getSnapshot();
  });
  ipcMain.handle(DESKTOP_IPC.windowGetState, (event) => {
    const window = assertShellFrame(event);
    if (window === firstLaunch.window.getWindow()) return firstLaunch.window.getWindowState();
    if (window === gameCenter.getWindow()) return gameCenter.getWindowState();
    return windows.getWindowState();
  });
  ipcMain.handle(DESKTOP_IPC.windowMinimize, (event) => {
    assertShellFrame(event).minimize();
  });
  ipcMain.handle(DESKTOP_IPC.windowToggleMaximize, (event) => {
    // 引导窗口固定尺寸，不接受最大化。
    const window = assertFrame(event, ['main', 'game-center']);
    if (window !== gameCenter.getWindow()) return windows.toggleMaximize();
    if (window.isMaximized()) window.unmaximize();
    else window.maximize();
    return gameCenter.getWindowState();
  });
  ipcMain.handle(DESKTOP_IPC.windowClose, (event) => {
    assertShellFrame(event).close();
  });
  ipcMain.handle(DESKTOP_IPC.openGameCenter, async (event) => {
    assertMainFrame(event);
    await gameCenter.openOrFocus();
  });
  // 游戏中心专用通道：只接受游戏中心窗口的主框架，请求逐项校验后交给后台。
  ipcMain.handle(DESKTOP_IPC.gameCenterRequest, async (event, raw: unknown) => {
    assertFrame(event, ['game-center']);
    const parsed = gameCenterRequestSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, code: 'game-invalid-request' };
    try {
      if (
        parsed.data.op === 'game-pack-source' ||
        parsed.data.op === 'game-pack-manage' ||
        parsed.data.op === 'game-pack-import' ||
        parsed.data.op === 'game-pack-download' ||
        parsed.data.op === 'game-pack-read' ||
        parsed.data.op === 'game-pack-cancel'
      ) {
        const value = await gamePacks.request(event.sender, parsed.data, (progress) => {
          assertFrame(event, ['game-center']);
          event.sender.send(DESKTOP_IPC.gameCenterEvent, progress);
        });
        assertFrame(event, ['game-center']);
        return { ok: true, value };
      }
      // 用户资料只开放昵称、头像和立绘封面，其他字段（生日、城市等）不给游戏中心。
      if (parsed.data.op === 'user-identity') {
        const [profile, avatar, cover] = await Promise.all([
          userProfile.get(),
          userProfile.readAvatar(),
          userProfile.readCover(),
        ]);
        assertFrame(event, ['game-center']);
        return {
          ok: true,
          value: {
            op: 'user-identity',
            user: {
              nickname: profile.nickname,
              avatar: avatar ? toAvatarDataUrl(avatar) : null,
              portrait: cover ? toCoverDataUrl(cover) : null,
            },
          },
        };
      }
      if (parsed.data.op === 'character-models') {
        const [options, assignments, fallback] = await Promise.all([
          gameModelOptions(),
          gameCenterModels.getAll(),
          backend.start().then(() =>
            backend.request<GameCenterResponse>({
              type: 'game-center',
              input: { op: 'describe-model' },
            }),
          ),
        ]);
        assertFrame(event, ['game-center']);
        return {
          ok: true,
          value: {
            op: 'character-models',
            profiles: options,
            assignments: usableAssignments(assignments, options),
            fallback: fallback.op === 'describe-model' ? fallback.model : null,
          },
        };
      }
      if (parsed.data.op === 'set-character-model') {
        const { characterId, selection } = parsed.data;
        await gameCenterModels.set(characterId, selection, async (selected) => {
          const options = await gameModelOptions();
          if (Object.keys(usableAssignments({ [characterId]: selected }, options)).length === 0)
            throw Object.assign(new Error('game-model-unavailable'), {
              code: 'game-model-unavailable',
            });
        });
        assertFrame(event, ['game-center']);
        return { ok: true, value: { op: 'deleted' } };
      }
      if (parsed.data.op === 'set-narrator-voice') {
        await gameCenterModels.setNarrator(parsed.data.profileId);
        assertFrame(event, ['game-center']);
        return { ok: true, value: { op: 'deleted' } };
      }
      let input = parsed.data;
      if (input.op === 'journey-decision' || input.op === 'journey-comment') {
        const usable = usableAssignments({ seat: input.selection }, await gameModelOptions());
        if (!usable.seat) return { ok: false, code: 'game-model-unavailable' };
      }
      if (input.op === 'game' && input.game === 'mystery-script') {
        const inner = input.input;
        if (inner.op === 'import-script') {
          // 窗口不能指定路径：由主进程打开文件选择框，再把选中的路径交给后台。
          if (inner.path !== undefined) return { ok: false, code: 'game-invalid-request' };
          const owner = gameCenter.getWindow();
          const picked = await (owner
            ? dialog.showOpenDialog(owner, {
                properties: ['openFile'],
                filters: [{ name: 'LimeA Script', extensions: ['limea-script'] }],
              })
            : dialog.showOpenDialog({
                properties: ['openFile'],
                filters: [{ name: 'LimeA Script', extensions: ['limea-script'] }],
              }));
          if (picked.canceled || !picked.filePaths[0])
            return { ok: true, value: { op: 'deleted' } };
          input = { ...input, input: { op: 'import-script', path: picked.filePaths[0] } };
        }
        if (inner.op === 'narrator-voices') {
          await backend.start();
          const result = await backend.request<GameCenterResponse>({ type: 'game-center', input });
          assertFrame(event, ['game-center']);
          return result.op === 'narrator-voices'
            ? { ok: true, value: { ...result, selected: await gameCenterModels.getNarrator() } }
            : { ok: true, value: result };
        }
      }
      if (input.op === 'game' && input.input.op === 'create-match') {
        // 昵称、角色模型和旁白音色都由主进程填入，不信任窗口传来的值。
        const [profile, options, assignments, narrator] = await Promise.all([
          userProfile.get(),
          gameModelOptions(),
          gameCenterModels.getAll(),
          gameCenterModels.getNarrator(),
        ]);
        input = withTrustedCreateFields(
          input,
          profile.nickname,
          usableAssignments(assignments, options),
          narrator,
          // 同一份契约在这里按无后缀路径导入，类型检查视为另一份声明，结构相同。
        ) as unknown as typeof input;
      }
      await backend.start();
      assertFrame(event, ['game-center']);
      return { ok: true, value: await backend.request({ type: 'game-center', input }) };
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      return {
        ok: false,
        code:
          typeof code === 'string' && (GAME_CENTER_ERRORS as readonly string[]).includes(code)
            ? code
            : 'game-operation-failed',
      };
    }
  });
  ipcMain.handle(DESKTOP_IPC.appQuit, (event) => {
    assertMainFrame(event);
    app.quit();
  });
  ipcMain.handle(
    DESKTOP_IPC.chatOpenConversation,
    async (
      event,
      input: {
        sessionId: string;
        subscriptionId: string;
        limit?: number;
        conversationMode?: import('../../shared/conversation-modes').ActiveConversationMode;
      },
    ) => {
      assertMainFrame(event);
      if (
        typeof input?.subscriptionId !== 'string' ||
        !input.subscriptionId ||
        input.subscriptionId.length > 128
      )
        throw new Error('会话订阅参数无效');
      const isCurrent = ownRequest(event);
      const token = {};
      if (subscriptions.has(input.subscriptionId)) throw new Error('会话订阅标识已使用');
      if (subscriptions.size >= MAX_CONVERSATION_SUBSCRIPTIONS)
        throw new Error('会话订阅数量超过上限');
      subscriptions.set(input.subscriptionId, token);
      try {
        const snapshot = await backend.request<ChatConversationSnapshot>({
          type: 'open-conversation',
          input,
        });
        if (!isCurrent() || subscriptions.get(input.subscriptionId) !== token) {
          if (!subscriptions.has(input.subscriptionId))
            await backend.request<void>({
              type: 'close-conversation',
              subscriptionId: input.subscriptionId,
            });
          throw new Error('会话订阅已关闭');
        }
        return snapshot;
      } catch (error) {
        if (subscriptions.get(input.subscriptionId) === token)
          subscriptions.delete(input.subscriptionId);
        throw error;
      }
    },
  );
  ipcMain.handle(DESKTOP_IPC.chatCloseConversation, (event, subscriptionId: string) => {
    assertMainFrame(event);
    if (typeof subscriptionId !== 'string' || subscriptionId.length > 128)
      throw new Error('会话订阅参数无效');
    subscriptions.delete(subscriptionId);
    return backend.request<void>({ type: 'close-conversation', subscriptionId });
  });
  ipcMain.handle(
    DESKTOP_IPC.chatListSessions,
    (
      event,
      input?: {
        limit?: number;
        before?: ChatSessionCursor;
        archived?: boolean;
        conversationMode?: import('../../shared/conversation-modes').ActiveConversationMode;
      },
    ) => {
      assertMainFrame(event);
      return backend.request<ChatPage<ChatSession, ChatSessionCursor>>({
        type: 'list-sessions',
        ...(input === undefined ? {} : { input }),
      });
    },
  );
  ipcMain.handle(DESKTOP_IPC.chatListWorkSessionAttention, (event) => {
    assertMainFrame(event);
    return backend.request<WorkSessionAttention[]>({ type: 'list-work-session-attention' });
  });
  ipcMain.handle(
    DESKTOP_IPC.chatBranchConversation,
    (event, input: { sessionId: string; messageId: string; title: string }) => {
      assertMainFrame(event);
      return backend.request<ChatSession>({ type: 'branch-conversation', input });
    },
  );
  ipcMain.handle(DESKTOP_IPC.chatGetSideChat, (event, parentSessionId: string) => {
    assertMainFrame(event);
    return backend.request<ChatSideChat | null>({ type: 'get-side-chat', parentSessionId });
  });
  ipcMain.handle(DESKTOP_IPC.teamRoster, async (event, raw: unknown) => {
    assertMainFrame(event);
    const input = teamRosterRequest.parse(raw);
    await backend.start();
    return backend.request({ type: 'team-roster', input });
  });
  ipcMain.handle(DESKTOP_IPC.teamGroup, async (event, raw: unknown): Promise<TeamGroupResult> => {
    assertMainFrame(event);
    const input = teamGroupApiRequestSchema.safeParse(raw);
    if (!input.success) return { kind: 'error', code: 'team-group-invalid-request' };
    await backend.start();
    assertMainFrame(event);
    return backend.request({ type: 'team-group', input: input.data });
  });
  ipcMain.handle(DESKTOP_IPC.teamLetters, async (event, raw: unknown) => {
    assertMainFrame(event);
    const characterId = teamMemberId.parse(raw);
    await backend.start();
    return backend.request({ type: 'list-team-letters', characterId });
  });
  ipcMain.handle(DESKTOP_IPC.teamOfficeSnapshot, async (event) => {
    assertMainFrame(event);
    await backend.start();
    assertMainFrame(event);
    return backend.request({ type: 'get-team-office-snapshot' });
  });
  ipcMain.handle(DESKTOP_IPC.teamDirectList, async (event) => {
    assertMainFrame(event);
    await backend.start();
    return backend.request({ type: 'list-team-direct-chats' });
  });
  ipcMain.handle(DESKTOP_IPC.teamGithubSkillPreview, async (event, raw: unknown) => {
    assertMainFrame(event);
    const input = previewGithubSkillSchema.parse(raw);
    await backend.start();
    assertMainFrame(event);
    return backend.request({ type: 'preview-team-github-skill', input, windowId: event.sender.id });
  });
  ipcMain.handle(DESKTOP_IPC.teamGithubSkillConfirm, async (event, raw: unknown) => {
    assertMainFrame(event);
    const input = confirmGithubSkillSchema.parse(raw);
    await backend.start();
    assertMainFrame(event);
    return backend.request({ type: 'confirm-team-github-skill', input, windowId: event.sender.id });
  });
  ipcMain.handle(DESKTOP_IPC.teamSkillList, async (event, raw: unknown) => {
    assertMainFrame(event);
    const characterId = teamMemberId.parse(raw);
    await backend.start();
    assertMainFrame(event);
    return backend.request({ type: 'list-team-skills', input: { characterId } });
  });
  const removeTeamSkillInput = z
    .object({ characterId: teamMemberId, name: teamSkillNameSchema })
    .strict();
  ipcMain.handle(DESKTOP_IPC.teamSkillRemove, async (event, raw: unknown) => {
    assertMainFrame(event);
    const input = removeTeamSkillInput.parse(raw);
    await backend.start();
    assertMainFrame(event);
    return backend.request({ type: 'remove-team-skill', input });
  });
  ipcMain.handle(DESKTOP_IPC.teamWorkTasks, async (event, raw: unknown) => {
    assertMainFrame(event);
    const characterId = teamMemberId.parse(raw);
    await backend.start();
    return backend.request({ type: 'list-team-work-tasks', characterId });
  });
  ipcMain.handle(DESKTOP_IPC.teamReadSettingsGet, async (event, raw: unknown) => {
    assertMainFrame(event);
    const characterId = teamMemberId.parse(raw);
    await backend.start();
    return backend.request({ type: 'get-team-read-settings', characterId });
  });
  ipcMain.handle(DESKTOP_IPC.teamReadSettingsChange, async (event, raw: unknown) => {
    assertMainFrame(event);
    const input = teamReadSettingsRequestSchema.parse(raw);
    await backend.start();
    return backend.request({ type: 'change-team-read-settings', input });
  });
  ipcMain.handle(DESKTOP_IPC.teamWorkProjectGet, async (event, raw: unknown) => {
    assertMainFrame(event);
    const characterId = teamMemberId.parse(raw);
    await backend.start();
    return backend.request({ type: 'get-team-work-project', characterId });
  });
  ipcMain.handle(DESKTOP_IPC.teamWorkProjectSet, async (event, raw: unknown) => {
    assertMainFrame(event);
    const input = setTeamWorkProjectSchema.parse(raw);
    await backend.start();
    return backend.request({ type: 'set-team-work-project', input });
  });
  ipcMain.handle(DESKTOP_IPC.teamDirectStart, async (event, submission: unknown) => {
    assertMainFrame(event);
    try {
      const { modelSelection, externalWorkRequested, ...input } =
        teamDirectSubmissionSchema.parse(submission);
      if (input.workDispatch?.external) throw new Error('Unexpected renderer external selection');
      const attachmentOwnerKey = input.attachmentIds?.length
        ? attachmentIpc.ownerKey(event)
        : undefined;
      await backend.start();
      let authorizationId: string | undefined;
      if (
        !externalWorkRequested &&
        input.workDispatch &&
        (await backend.request({ type: 'get-team-work-agent', characterId: input.characterId }))
      )
        delete input.workDispatch;
      if (externalWorkRequested && !input.workDispatch)
        throw Object.assign(new Error('external-work-binding'), { code: 'external-work-binding' });
      if (input.workDispatch && externalWorkRequested) {
        if (input.attachmentIds?.length)
          throw Object.assign(new Error('external-work-text-only'), {
            code: 'external-work-text-only',
          });
        if (input.workDispatch.permissionMode && input.workDispatch.permissionMode !== 'full')
          throw Object.assign(new Error('external-work-permission-required'), {
            code: 'external-work-permission-required',
          });
        const projectRevision = input.workDispatch.projectRevision;
        if (projectRevision === undefined)
          throw Object.assign(new Error('team-work-project'), { code: 'team-work-project' });
        const isCurrent = ownRequest(event);
        const receipt = await backend.request<StartChatRunResult | null>({
          type: 'get-external-work-receipt',
          source: 'team',
          input: {
            characterId: input.characterId,
            requestKey: input.requestKey,
            content: input.content,
            workspaceId: input.workDispatch.workspaceId,
            projectRevision,
            ...(modelSelection ? { modelRef: modelSelection.offeringId } : {}),
          },
        });
        if (!isCurrent()) throw new Error('External work requester changed');
        assertMainFrame(event);
        if (receipt) return { ok: true, value: receipt };
        const launch = await backend.request<ExternalWorkLaunchConfirmation | null>({
          type: 'get-team-work-launch',
          characterId: input.characterId,
          workspaceId: input.workDispatch.workspaceId,
        });
        if (!launch)
          throw Object.assign(new Error('external-work-unavailable'), {
            code: 'external-work-unavailable',
          });
        if (projectRevision !== launch.revision)
          throw Object.assign(new Error('team-work-project'), { code: 'team-work-project' });
        if (!isCurrent()) throw new Error('External work requester changed');
        assertMainFrame(event);
        const parent = windows.getMainWindow();
        if (!parent) throw new Error('External work parent is missing');
        authorizationId = await confirmExternalWork(parent, {
          target: input.characterId,
          key: input.requestKey,
          content: input.content,
          launch,
        });
        if (!isCurrent()) throw new Error('External work requester changed');
        assertMainFrame(event);
        input.workDispatch = {
          ...input.workDispatch,
          projectRevision,
          permissionMode: 'full',
          external: launch.selection,
        };
      }
      const selection =
        modelSelection ?? (await modelSettings.getTeamReplyModel(input.characterId));
      const [connection, profile] = await Promise.all([
        modelSettings.getConnection(selection ?? undefined),
        userProfile.get(),
      ]);
      const value = await backend.request<StartChatRunResult>({
        type: 'start-team-direct-run',
        input,
        ...(authorizationId ? { authorizationId } : {}),
        connection,
        userProfile: profile,
        ...(attachmentOwnerKey ? { attachmentOwnerKey } : {}),
      });
      return { ok: true, value };
    } catch (error) {
      const code =
        error instanceof Error && 'code' in error && typeof error.code === 'string'
          ? error.code
          : 'chat-request-failed';
      return { ok: false, code };
    }
  });
  ipcMain.handle(DESKTOP_IPC.chatStartSideChatRun, async (event, input: StartSideChatRunInput) => {
    assertMainFrame(event);
    const [connection, profile] = await Promise.all([
      modelSettings.getConnection(),
      userProfile.get(),
    ]);
    return backend.request<StartChatRunResult>({
      type: 'start-side-chat-run',
      input,
      connection,
      userProfile: profile,
    });
  });
  ipcMain.handle(DESKTOP_IPC.chatGetConversationBranch, (event, sessionId: string) => {
    assertMainFrame(event);
    return backend.request<ChatConversationBranch | null>({
      type: 'get-conversation-branch',
      sessionId,
    });
  });
  ipcMain.handle(
    DESKTOP_IPC.chatUpdateSessionSidebar,
    (
      event,
      input: {
        sessionId: string;
        pinned?: boolean;
        title?: string;
        archived?: boolean;
        unread?: boolean;
      },
    ) => {
      assertMainFrame(event);
      return backend.request<ChatSession>({ type: 'update-session-sidebar', input });
    },
  );
  ipcMain.handle(
    DESKTOP_IPC.chatListMessages,
    (event, input: { sessionId: string; limit?: number; before?: ChatMessageCursor }) => {
      assertMainFrame(event);
      return backend.request<ChatPage<ChatMessage, ChatMessageCursor>>({
        type: 'list-messages',
        input,
      });
    },
  );
  ipcMain.handle(DESKTOP_IPC.chatListModels, async (event) => {
    assertMainFrame(event);
    await backend.start();
    assertMainFrame(event);
    return backend.request<ChatModelOption[]>({ type: 'list-chat-models' });
  });
  ipcMain.handle(DESKTOP_IPC.chatGetModelSettings, (event) => {
    assertFirstLaunchFrame(event);
    return modelSettings.getView({ allowBackendFallback: true });
  });
  const gameModelOptions = async () =>
    listGameModelOptions(
      await modelSettings.getView(),
      await backend.start().then(() => listModelServices()),
    );
  const listModelServices = () =>
    backend.request<ModelServiceVendor[]>({ type: 'list-model-services' });
  ipcMain.handle(DESKTOP_IPC.modelListServices, async (event) => {
    assertMainFrame(event);
    await backend.start();
    assertMainFrame(event);
    return listModelServices();
  });
  function notifyTeamModelChange<T>(result: T): T {
    void backend.request({ type: 'team-model-available' }).catch(() => {});
    return result;
  }
  function validateModelSelection(
    latest: ModelSettingsView,
    catalog: ModelServiceVendor[],
    profileId: string,
    offeringId?: string,
  ) {
    const profile = latest.profiles.find((candidate) => candidate.profileId === profileId.trim());
    if (!profile) throw new Error('模型配置不存在');
    const channel = catalog
      .flatMap((vendor) => vendor.channels)
      .find((candidate) => candidate.providerId === profile.providerId);
    if (!canCallModelProfile(profile, channel, offeringId?.trim() ?? profile.defaultOfferingId))
      throw new Error('模型已不可用或所选协议缺少接口地址');
  }
  // 档案校验在主进程等待文件读取。后到的设置读取也要等已接收的保存，避免切页读回旧档案。
  let pendingModelAssistanceSave = Promise.resolve();
  ipcMain.handle(DESKTOP_IPC.getModelAssistanceSettings, async (event) => {
    assertMainFrame(event);
    await pendingModelAssistanceSave;
    assertMainFrame(event);
    return backend.request({ type: 'get-model-assistance-settings' });
  });
  ipcMain.handle(DESKTOP_IPC.saveModelAssistanceSettings, (event, raw: unknown) => {
    assertMainFrame(event);
    const input = modelAssistanceSettingsPatchSchema.parse(raw);
    const save = pendingModelAssistanceSave.then(async () => {
      if (input.selection) {
        const { profileId, offeringId } = input.selection;
        const [latest, catalog] = await Promise.all([modelSettings.getView(), listModelServices()]);
        validateModelSelection(latest, catalog, profileId, offeringId);
      }
      assertMainFrame(event);
      return backend.request({ type: 'save-model-assistance-settings', input });
    });
    pendingModelAssistanceSave = save.then(
      () => undefined,
      () => undefined,
    );
    return save;
  });
  ipcMain.handle(DESKTOP_IPC.nextMessageSuggestion, (event, raw: unknown) => {
    assertMainFrame(event);
    return backend.request({
      type: 'next-message-suggestion',
      input: nextMessageSuggestionRequestSchema.parse(raw),
    });
  });
  async function editModelProfile<T>(profileId: string | undefined, edit: () => Promise<T>) {
    if (typeof profileId !== 'string' || !profileId.trim()) return edit();
    const id = profileId.trim();
    const editId = randomUUID();
    // 档案在主进程写入。后台在编辑期间暂停使用该档案，并取消使用旧连接的辅助请求。
    await backend
      .request({ type: 'begin-model-assistance-profile-edit', profileId: id, editId })
      .catch(() => {});
    try {
      return await edit();
    } finally {
      await backend
        .request({ type: 'end-model-assistance-profile-edit', profileId: id, editId })
        .catch(() => {});
    }
  }
  ipcMain.handle(DESKTOP_IPC.teamReplyModel, (event, raw: unknown) => {
    assertMainFrame(event);
    const input = teamReplyModelRequestSchema.parse(raw);
    if (input.op === 'get') return modelSettings.getTeamReplyModel(input.characterId);
    return modelSettings
      .setTeamReplyModel(input.characterId, input.selection, async (latest, selection) => {
        const catalog = await listModelServices();
        validateModelSelection(latest, catalog, selection.profileId, selection.offeringId);
      })
      .then(notifyTeamModelChange);
  });
  ipcMain.handle(
    DESKTOP_IPC.chatSaveModelSettings,
    async (event, input: SaveModelSettingsInput) => {
      assertMainFrame(event);
      const catalog = await listModelServices();
      const channel = catalog
        .flatMap((vendor) => vendor.channels)
        .find((candidate) => candidate.providerId === input?.providerId);
      if (!channel) throw new Error('当前服务商不在模型目录中');
      if (channel.source === 'plugin') throw new Error('插件托管模型档案不支持手动编辑');
      const protocol = input.protocol === undefined ? 'chat-completions' : input.protocol;
      const runnable =
        channel.runnableProtocols.includes(protocol) &&
        Boolean(getModelEndpoint({ ...input, protocol }, channel));
      const current = await modelSettings.getView();
      const makeActive = input.makeActive ?? (runnable && !current.activeProfileId);
      return editModelProfile(input.profileId, () => {
        assertMainFrame(event);
        return modelSettings.save(
          { ...input, protocol, name: input.name ?? channel.name, makeActive },
          (latest) => {
            const previous = latest.profiles.find(
              (profile) => profile.profileId === input.profileId?.trim(),
            );
            if (
              !Array.isArray(input.models) ||
              input.models.some(
                (selected) =>
                  !channel.models.some((model) => model.offeringId === selected.offeringId),
              )
            ) {
              throw new Error('模型必须属于当前服务商的模型目录');
            }
            if (
              input.models.some((selected) => {
                const model = channel.models.find(
                  (candidate) => candidate.offeringId === selected.offeringId,
                );
                return (
                  selected.settings.maxOutputTokens !== undefined &&
                  model?.maxOutputTokens != null &&
                  selected.settings.maxOutputTokens > model.maxOutputTokens
                );
              })
            ) {
              throw new Error('模型输出预算超过当前渠道的目录上限');
            }
            const deactivatingProtocolChange =
              !makeActive &&
              previous?.profileId === latest.activeProfileId &&
              previous?.protocol !== protocol;
            if (
              (makeActive || previous?.profileId === latest.activeProfileId) &&
              !runnable &&
              !deactivatingProtocolChange
            ) {
              throw new Error('所选协议缺少接口地址，请填写后再设为当前');
            }
            if (previous && !input.apiKey?.trim() && previous.providerId !== channel.providerId) {
              throw new Error('切换模型渠道需要填写对应的密钥');
            }
          },
        );
      }).then(notifyTeamModelChange);
    },
  );
  ipcMain.handle(
    DESKTOP_IPC.modelSelectProfile,
    async (event, profileId: string, offeringId?: string) => {
      assertMainFrame(event);
      const catalog = await listModelServices();
      return modelSettings
        .selectProfile(profileId, offeringId, (latest) =>
          validateModelSelection(latest, catalog, profileId, offeringId),
        )
        .then(notifyTeamModelChange);
    },
  );
  ipcMain.handle(DESKTOP_IPC.modelRefreshPluginProvider, async (event, providerId: string) => {
    assertMainFrame(event);
    return modelSettings.refreshPluginProvider(providerId).then(notifyTeamModelChange);
  });
  ipcMain.handle(
    DESKTOP_IPC.modelSetPluginDefaultModel,
    async (event, profileId: string, offeringId: string) => {
      assertMainFrame(event);
      return modelSettings.setPluginDefaultModel(profileId, offeringId).then(notifyTeamModelChange);
    },
  );
  ipcMain.handle(DESKTOP_IPC.modelRemoveProfile, (event, profileId: string) => {
    assertMainFrame(event);
    return editModelProfile(profileId, () => {
      assertMainFrame(event);
      return modelSettings.removeProfile(profileId);
    }).then(notifyTeamModelChange);
  });
  ipcMain.handle(DESKTOP_IPC.getUserProfile, (event) => {
    assertFirstLaunchFrame(event);
    return userProfile.get();
  });
  ipcMain.handle(DESKTOP_IPC.saveUserProfile, (event, input: unknown) => {
    assertMainFrame(event);
    return userProfile.save(input);
  });
  ipcMain.handle(DESKTOP_IPC.getUserAvatar, async (event) => {
    assertFirstLaunchFrame(event);
    const avatar = await userProfile.readAvatar();
    return avatar ? toAvatarDataUrl(avatar) : null;
  });
  ipcMain.handle(DESKTOP_IPC.chooseUserAvatar, async (event): Promise<ChooseAvatarResult> => {
    const isCurrent = ownRequest(event);
    const result = await chooseAvatarImage(windows.getMainWindow()!, () => {
      assertMainFrame(event);
      return isCurrent();
    });
    if (!isCurrent()) return { status: 'canceled' };
    if (result.status !== 'selected') return result;
    await userProfile.writeAvatar(result.png);
    return { status: 'selected', avatarUrl: result.avatarUrl };
  });
  ipcMain.handle(DESKTOP_IPC.clearUserAvatar, (event) => {
    assertMainFrame(event);
    return userProfile.removeAvatar();
  });
  ipcMain.handle(DESKTOP_IPC.getUserCover, async (event) => {
    assertMainFrame(event);
    const cover = await userProfile.readCover();
    return cover ? toCoverDataUrl(cover) : null;
  });
  ipcMain.handle(DESKTOP_IPC.chooseUserCover, async (event): Promise<ChooseCoverResult> => {
    const isCurrent = ownRequest(event);
    const result = await chooseCoverImage(windows.getMainWindow()!, () => {
      assertMainFrame(event);
      return isCurrent();
    });
    if (!isCurrent()) return { status: 'canceled' };
    if (result.status !== 'selected') return result;
    await userProfile.writeCover(result.webp);
    return { status: 'selected', coverUrl: result.coverUrl };
  });
  ipcMain.handle(DESKTOP_IPC.clearUserCover, (event) => {
    assertMainFrame(event);
    return userProfile.removeCover();
  });
  ipcMain.handle(DESKTOP_IPC.getAppearanceSettings, (event) => {
    assertShellFrame(event);
    return appearanceSettings.get();
  });
  ipcMain.handle(DESKTOP_IPC.saveAppearanceSettings, async (event, input: unknown) => {
    assertMainFrame(event);
    const settings = await appearanceSettings.save(input);
    const window = windows.getMainWindow();
    if (window && !window.isDestroyed())
      window.setBackgroundColor(resolveThemeColors(settings).shellCanvasColor);
    return settings;
  });
  const siteIcons = createSiteIconLoader({
    // net.fetch 在这个 Electron 版本不返回 response.url，校验会拒绝；回退到 Node fetch。
    fetch: async (url, init) => {
      try {
        const response = await net.fetch(url, init);
        if (response.ok && response.url && response.headers.get('content-type')) return response;
        await response.body?.cancel().catch(() => {});
      } catch {
        /* 网络栈异常时走 Node fetch。 */
      }
      // 第一个请求超时后 init.signal 已被中止，回退必须换一个新的超时信号。
      const fallbackInit =
        init && init.signal?.aborted ? { ...init, signal: AbortSignal.timeout(5_000) } : init;
      return fetch(url, fallbackInit);
    },
  });
  ipcMain.handle(DESKTOP_IPC.getSiteIcon, async (event, url: unknown) => {
    assertMainFrame(event);
    if (typeof url !== 'string' || url.length > 2048) return null;
    const icon = await siteIcons.get(url);
    if (!icon && !app.isPackaged) console.warn('[site-icon] unavailable:', url);
    return icon;
  });
  ipcMain.handle(
    DESKTOP_IPC.chatStartRun,
    async (event, input: StartChatRunInput, gesture?: unknown) => {
      const mainWindow = assertMainFrame(event);
      const directUserSend = gesture === true && mainWindow.isVisible() && mainWindow.isFocused();
      const computerEpoch = computer.sendEpoch();
      const attachmentOwnerKey = input?.attachmentIds?.length
        ? attachmentIpc.ownerKey(event)
        : undefined;
      // Electron 丢弃抛出错误上的自定义属性；沿用受限入口的编码回执，保留可翻译的失败原因。
      try {
        if (input?.sessionId) {
          const sessionId = z.string().min(1).max(128).parse(input.sessionId);
          const route = await backend.request<{
            external: boolean;
            receipt: StartChatRunResult | null;
          }>({
            type: 'get-external-work-receipt',
            source: 'work',
            input,
          });
          if (route.receipt) {
            assertMainFrame(event);
            return { ok: true, value: route.receipt };
          }
          if (route.external) {
            if (input.computerTicket) throw Error('外部执行器不可使用电脑控制');
            if (input.permissionMode && input.permissionMode !== 'full')
              throw Object.assign(new Error('external-work-permission-required'), {
                code: 'external-work-permission-required',
              });
            const parent = windows.getMainWindow();
            if (!parent) throw new Error('External work parent is missing');
            const isCurrent = ownRequest(event);
            const launch = await backend.request<ExternalWorkLaunchConfirmation | null>({
              type: 'get-external-work-launch',
              sessionId,
            });
            if (!launch || !isCurrent())
              throw Object.assign(new Error('external-work-binding'), {
                code: 'external-work-binding',
              });
            assertMainFrame(event);
            const authorizationId = await confirmExternalWork(parent, {
              target: sessionId,
              key: z.string().uuid().parse(input.requestKey),
              content: z.string().max(1048576).parse(input.content),
              launch,
            });
            if (!isCurrent()) throw new Error('External work requester changed');
            assertMainFrame(event);
            return {
              ok: true,
              value: await backend.request<StartChatRunResult>({
                type: 'start-external-work-run',
                input,
                authorizationId,
              }),
            };
          }
        }
        const [connection, profile] = await Promise.all([
          modelSettings.getConnection(),
          userProfile.get(),
        ]);
        computer.arm(input, directUserSend, connection, computerEpoch);
        return {
          ok: true,
          value: await backend.request<StartChatRunResult>({
            type: 'start-run',
            ...(directUserSend ? { directUserSend: true as const } : {}),
            input,
            connection,
            userProfile: profile,
            ...(attachmentOwnerKey ? { attachmentOwnerKey } : {}),
          }),
        };
      } catch (error) {
        const code =
          error instanceof Error && 'code' in error && typeof error.code === 'string'
            ? error.code
            : 'chat-request-failed';
        return { ok: false, code };
      }
    },
  );
  ipcMain.handle(DESKTOP_IPC.chatCancelRun, (event, runId: string) => {
    assertMainFrame(event);
    computer.cancel(runId);
    return backend.request<void>({ type: 'cancel-run', runId });
  });
  const unsubscribe = startup.onChanged((state) => {
    for (const window of [windows.getMainWindow(), firstLaunch.window.getWindow()]) {
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
        window.webContents.send(DESKTOP_IPC.startupStateChanged, state);
    }
  });
  function sendWindowState(window: BrowserWindow | undefined, state: WindowState) {
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send(DESKTOP_IPC.windowStateChanged, state);
    }
  }
  const unsubscribeWindowState = windows.onWindowStateChanged((state) =>
    sendWindowState(windows.getMainWindow(), state),
  );
  const unsubscribeFirstLaunchWindowState = firstLaunch.window.onWindowStateChanged((state) =>
    sendWindowState(firstLaunch.window.getWindow(), state),
  );
  const unsubscribeGameCenterWindowState = gameCenter.onWindowStateChanged((state) =>
    sendWindowState(gameCenter.getWindow(), state),
  );

  return async () => {
    disposeProjectEditor();
    disposeFirstLaunch();
    await disposeFiles();
    disposeConnections();
    disposeKnowledge();
    disposeMcp();
    disposeMemory();
    disposeExternalAgents();
    ipcMain.removeHandler(DESKTOP_IPC.momentsRequest);
    disposeConversationCommands();
    disposeSpeech();
    disposeCharacters();
    ipcMain.removeHandler(DESKTOP_IPC.getAppUpdateState);
    ipcMain.removeHandler(DESKTOP_IPC.requestAppUpdate);
    ipcMain.removeHandler(DESKTOP_IPC.getAnnouncementState);
    ipcMain.removeHandler(DESKTOP_IPC.refreshAnnouncements);
    ipcMain.removeHandler(DESKTOP_IPC.acknowledgeAnnouncements);
    disposePluginMarket();
    await Promise.all([...owners.values()].map((owner) => owner.dispose()));
    owners.clear();
    unsubscribe();
    unsubscribeWindowState();
    unsubscribeFirstLaunchWindowState();
    unsubscribeGameCenterWindowState();
    ipcMain.removeHandler(DESKTOP_IPC.chatChooseWorkspace);
    for (const name of [
      DESKTOP_IPC.getSkills,
      DESKTOP_IPC.setSkillEnabled,
      DESKTOP_IPC.importSkill,
      DESKTOP_IPC.removeSkill,
      DESKTOP_IPC.rescanSkills,
      DESKTOP_IPC.openSkillsFolder,
      DESKTOP_IPC.getImageGenerationSettings,
      DESKTOP_IPC.testImageGenerationModel,
      DESKTOP_IPC.saveImageGenerationSettings,
      DESKTOP_IPC.getGeneratedImage,
      DESKTOP_IPC.retryGeneratedImageOutput,
      DESKTOP_IPC.getSearchSettings,
      DESKTOP_IPC.getPluginSettings,
      DESKTOP_IPC.selectSearchProvider,
      DESKTOP_IPC.saveSearchSource,
      DESKTOP_IPC.testSearchProvider,
      DESKTOP_IPC.importPlugin,
      DESKTOP_IPC.setPluginEnabled,
      DESKTOP_IPC.setPluginTeamDirectEnabled,
      DESKTOP_IPC.setPluginViewMode,
      DESKTOP_IPC.removePlugin,
      DESKTOP_IPC.pluginCommand,
      DESKTOP_IPC.getTownEventSettings,
      DESKTOP_IPC.updateTownEventSettings,
      DESKTOP_IPC.getCommandSettings,
      DESKTOP_IPC.saveCommandSettings,
      DESKTOP_IPC.saveDefaultPermission,
      DESKTOP_IPC.listCommands,
      DESKTOP_IPC.listSessionTodos,
      DESKTOP_IPC.subagentRequest,
      DESKTOP_IPC.listAutomations,
      DESKTOP_IPC.createAutomation,
      DESKTOP_IPC.updateAutomation,
      DESKTOP_IPC.runAutomationNow,
      DESKTOP_IPC.restartAutomation,
      DESKTOP_IPC.deleteAutomation,
      DESKTOP_IPC.listAutomationRuns,
      DESKTOP_IPC.deleteAutomationRun,
      DESKTOP_IPC.controlCommand,
    ])
      ipcMain.removeHandler(name);
    ipcMain.removeHandler(DESKTOP_IPC.listQuestions);
    ipcMain.removeHandler(DESKTOP_IPC.answerQuestion);
    ipcMain.removeHandler(DESKTOP_IPC.continuePopQuiz);
    ipcMain.removeHandler(DESKTOP_IPC.getAskSettings);
    ipcMain.removeHandler(DESKTOP_IPC.saveAskSettings);
    ipcMain.removeHandler(DESKTOP_IPC.getModelPreferences);
    ipcMain.removeHandler(DESKTOP_IPC.saveModelPreferences);
    ipcMain.removeHandler(DESKTOP_IPC.getModelAssistanceSettings);
    ipcMain.removeHandler(DESKTOP_IPC.saveModelAssistanceSettings);
    ipcMain.removeHandler(DESKTOP_IPC.nextMessageSuggestion);
    ipcMain.removeHandler(DESKTOP_IPC.listApprovals);
    ipcMain.removeHandler(DESKTOP_IPC.listModelAttempts);
    ipcMain.removeHandler(DESKTOP_IPC.getModelAttempt);
    ipcMain.removeHandler(DESKTOP_IPC.getSessionCacheUsage);
    ipcMain.removeHandler(DESKTOP_IPC.sessionInput);
    approvalCards.dispose();
    ipcMain.removeHandler(DESKTOP_IPC.mountApprovalCard);
    ipcMain.removeHandler(DESKTOP_IPC.decideApproval);
    ipcMain.removeHandler(DESKTOP_IPC.getWorkspaces);
    ipcMain.removeHandler(DESKTOP_IPC.selectWorkspace);
    ipcMain.removeHandler(DESKTOP_IPC.removeWorkspace);
    ipcMain.removeHandler(DESKTOP_IPC.setWorkspaceArchived);
    ipcMain.removeHandler(DESKTOP_IPC.setWorkspaceOrder);
    ipcMain.removeHandler(DESKTOP_IPC.setPermission);
    ipcMain.removeHandler(DESKTOP_IPC.setReasoningLevel);
    ipcMain.removeHandler(DESKTOP_IPC.getSandboxState);
    ipcMain.removeHandler(DESKTOP_IPC.retrySandboxSetup);
    ipcMain.removeHandler(DESKTOP_IPC.chatGetToolResult);
    ipcMain.removeHandler(DESKTOP_IPC.messageImage);
    ipcMain.removeHandler(DESKTOP_IPC.imageAnnotationGet);
    ipcMain.removeHandler(DESKTOP_IPC.imageAnnotationSave);
    ipcMain.removeHandler(DESKTOP_IPC.imageAnnotationPlan);
    ipcMain.removeHandler(DESKTOP_IPC.getAppInfo);
    ipcMain.removeHandler(DESKTOP_IPC.getSystemLanguage);
    ipcMain.removeHandler(DESKTOP_IPC.getStartupState);
    ipcMain.removeHandler(DESKTOP_IPC.windowGetState);
    ipcMain.removeHandler(DESKTOP_IPC.windowMinimize);
    ipcMain.removeHandler(DESKTOP_IPC.windowToggleMaximize);
    ipcMain.removeHandler(DESKTOP_IPC.windowClose);
    ipcMain.removeHandler(DESKTOP_IPC.openGameCenter);
    ipcMain.removeHandler(DESKTOP_IPC.gameCenterRequest);
    await gamePacks.dispose();
    ipcMain.removeHandler(DESKTOP_IPC.appQuit);
    ipcMain.removeHandler(DESKTOP_IPC.chatListSessions);
    ipcMain.removeHandler(DESKTOP_IPC.chatListWorkSessionAttention);
    ipcMain.removeHandler(DESKTOP_IPC.chatUpdateSessionSidebar);
    ipcMain.removeHandler(DESKTOP_IPC.chatBranchConversation);
    ipcMain.removeHandler(DESKTOP_IPC.chatGetConversationBranch);
    ipcMain.removeHandler(DESKTOP_IPC.chatGetSideChat);
    ipcMain.removeHandler(DESKTOP_IPC.teamRoster);
    ipcMain.removeHandler(DESKTOP_IPC.teamGroup);
    ipcMain.removeHandler(DESKTOP_IPC.teamOfficeSnapshot);
    ipcMain.removeHandler(DESKTOP_IPC.teamGithubSkillPreview);
    ipcMain.removeHandler(DESKTOP_IPC.teamGithubSkillConfirm);
    ipcMain.removeHandler(DESKTOP_IPC.teamSkillList);
    ipcMain.removeHandler(DESKTOP_IPC.teamSkillRemove);
    ipcMain.removeHandler(DESKTOP_IPC.teamWorkTasks);
    ipcMain.removeHandler(DESKTOP_IPC.teamReadSettingsGet);
    ipcMain.removeHandler(DESKTOP_IPC.teamReadSettingsChange);
    ipcMain.removeHandler(DESKTOP_IPC.teamWorkProjectGet);
    ipcMain.removeHandler(DESKTOP_IPC.teamWorkProjectSet);
    ipcMain.removeHandler(DESKTOP_IPC.teamLetters);
    ipcMain.removeHandler(DESKTOP_IPC.teamDirectList);
    ipcMain.removeHandler(DESKTOP_IPC.teamReplyModel);
    ipcMain.removeHandler(DESKTOP_IPC.teamDirectStart);
    ipcMain.removeHandler(DESKTOP_IPC.chatStartSideChatRun);
    ipcMain.removeHandler(DESKTOP_IPC.chatListMessages);
    ipcMain.removeHandler(DESKTOP_IPC.chatOpenConversation);
    ipcMain.removeHandler(DESKTOP_IPC.chatCloseConversation);
    ipcMain.removeHandler(DESKTOP_IPC.chatListModels);
    ipcMain.removeHandler(DESKTOP_IPC.modelListServices);
    ipcMain.removeHandler(DESKTOP_IPC.modelRefreshPluginProvider);
    ipcMain.removeHandler(DESKTOP_IPC.modelSetPluginDefaultModel);
    ipcMain.removeHandler(DESKTOP_IPC.modelSelectProfile);
    ipcMain.removeHandler(DESKTOP_IPC.modelRemoveProfile);
    ipcMain.removeHandler(DESKTOP_IPC.chatGetModelSettings);
    ipcMain.removeHandler(DESKTOP_IPC.chatSaveModelSettings);
    ipcMain.removeHandler(DESKTOP_IPC.getUserProfile);
    ipcMain.removeHandler(DESKTOP_IPC.saveUserProfile);
    ipcMain.removeHandler(DESKTOP_IPC.getUserAvatar);
    ipcMain.removeHandler(DESKTOP_IPC.chooseUserAvatar);
    ipcMain.removeHandler(DESKTOP_IPC.clearUserAvatar);
    ipcMain.removeHandler(DESKTOP_IPC.getUserCover);
    ipcMain.removeHandler(DESKTOP_IPC.chooseUserCover);
    ipcMain.removeHandler(DESKTOP_IPC.clearUserCover);
    disposeTerminalIpc();
    attachmentIpc.dispose();
    ipcMain.removeHandler(DESKTOP_IPC.computerRequest);
    disposeBrowserIpc();
    ipcMain.removeHandler(DESKTOP_IPC.getAppearanceSettings);
    ipcMain.removeHandler(DESKTOP_IPC.saveAppearanceSettings);
    ipcMain.removeHandler(DESKTOP_IPC.getSiteIcon);
    ipcMain.removeHandler(DESKTOP_IPC.chatStartRun);
    ipcMain.removeHandler(DESKTOP_IPC.chatCancelRun);
  };
}
