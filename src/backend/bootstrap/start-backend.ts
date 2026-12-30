import { ConnectionError, type ConnectionHostReply } from '../../shared/contracts/connections';
import { GameCenterError } from '../../application/games/draw-guess/match-service.ts';
import { performCommandUserAction } from '../../application/commands/command-user-action.ts';
import { BrowserError } from '../../shared/contracts/browser';
import { createBrowserHostPort } from './browser-host-port.ts';
import { AskError, askSettingsSchema, type AskSettings } from '../../shared/contracts/tools/ask';
import { FileReadError } from '../../harness/ports/file-reader';
import { CommandError } from '../../shared/contracts/commands';
import { SkillError } from '../../shared/contracts/skills';
import { isAbsolute } from 'node:path';
import {
  fileExternalOpenTargetSchema,
  type BackendCommand,
  type BackendEvent,
  type BackendModelContext,
  type BackendOperation,
} from '../../shared/protocol/backend';
import type {
  PluginDialogRequest,
  PluginDialogResult,
} from '../../shared/contracts/plugin-management.ts';
import { serializeFailure } from '../../infrastructure/database/errors';
import { StorageError } from '../../infrastructure/database/errors';
import { readAppearanceSettings } from '../../infrastructure/filesystem/appearance-settings.ts';
import { DEFAULT_APPEARANCE_SETTINGS } from '../../shared/contracts/appearance.ts';
import { ChatServiceError } from '../../application/conversations/chat-service';
import { MemoryConnectionError } from '../../application/memory/memory-service.ts';
import { isTeamGroupSessionId } from '../../shared/contracts/team-group-session.ts';
import { AutomationServiceError } from '../../application/automations/automation-service';
import { HarnessError } from '../../harness';
import { composeServices } from './compose-services';
import { CharacterMarketError } from './character-market-http.ts';
import { randomUUID } from 'node:crypto';
import { FileBrowserError, fileResultSchemas } from '../../shared/contracts/files';

function serializeOperationFailure(error: unknown) {
  if (error instanceof StorageError) return error.detail;
  if (
    error instanceof ConnectionError ||
    error instanceof BrowserError ||
    error instanceof AskError ||
    error instanceof FileReadError ||
    error instanceof FileBrowserError ||
    error instanceof CommandError ||
    error instanceof SkillError ||
    error instanceof ChatServiceError ||
    error instanceof MemoryConnectionError ||
    error instanceof AutomationServiceError ||
    error instanceof HarnessError ||
    error instanceof GameCenterError ||
    error instanceof CharacterMarketError ||
    (error instanceof Error && error.name === 'ModelConfigurationError' && 'code' in error) ||
    (error instanceof Error && error.name === 'SpeechFailure' && 'code' in error)
  ) {
    const codedError = error as Error & { code: string };
    return { code: codedError.code, message: codedError.message };
  }
  return { code: 'backend-request-failed', message: '聊天后台操作失败' };
}

export function startBackend(modelFetch: typeof fetch): void {
  const epoch = randomUUID();
  const port = process.parentPort;
  const dataDirectory = process.argv[2];
  const appearanceSettingsPath = process.argv
    .find((arg) => arg.startsWith('--appearance-settings='))
    ?.slice('--appearance-settings='.length);
  if (!port || !dataDirectory || !isAbsolute(dataDirectory))
    throw new Error('后台需要父进程通信和绝对数据目录');
  const send = (message: BackendEvent): void => {
    port.postMessage(message);
  };
  let fatalSent = false;
  let readySent = false;
  let stopped = false;
  let disposal: Promise<void> | undefined;
  const notifyFailure = (error: unknown): void => {
    if (fatalSent || disposal) return;
    fatalSent = true;
    send({ type: 'fatal', error: serializeFailure(error) });
  };
  let askSettingsId = 0;
  const askSettingsRequests = new Map<number, (value: AskSettings | null) => void>();
  let mcpId = 0;
  const mcpRequests = new Map<
    number,
    (value: import('../../shared/contracts/mcp.ts').McpHostReply) => void
  >();
  let connectionId = 0;
  const connectionRequests = new Map<number, (value: ConnectionHostReply) => void>();
  let keyId = 0;
  const keyRequests = new Map<number, (value: string | null) => void>();
  let dialogId = 0;
  const dialogRequests = new Map<number, (value: PluginDialogResult) => void>();
  let modelConnectionId = 0;
  const modelConnectionRequests = new Map<number, (value: BackendModelContext | null) => void>();
  let computerId = 0;
  let computerClosing = false;
  const desktop = new Map<
    number,
    (value?: import('../../shared/contracts/computer-use.ts').ComputerReply) => void
  >();
  const browserHost = createBrowserHostPort(send);
  const services = composeServices({
    modelFetch,
    ...(appearanceSettingsPath && isAbsolute(appearanceSettingsPath)
      ? {
          readProcessDensity: async () =>
            (
              await readAppearanceSettings(appearanceSettingsPath).catch(
                () => DEFAULT_APPEARANCE_SETTINGS,
              )
            ).processDensity,
        }
      : {}),
    browserHost,
    computerHost(request) {
      // Shutdown rejects outstanding requests. A finally block (e.g. bind -> end)
      // must not enqueue another request after the main process has stopped replying.
      if (computerClosing) return Promise.reject(Error('电脑控制已关闭'));
      return new Promise((resolve, reject) => {
        const id = ++computerId;
        // A paused gate is released by resume, end, host revocation or IPC shutdown.
        // Keep timeouts for individual operations, never for a human takeover.
        const timer =
          request.kind === 'gate' || request.kind === 'prompt'
            ? undefined
            : setTimeout(() => desktop.get(id)?.(), 320000);
        desktop.set(id, (value) => {
          clearTimeout(timer);
          desktop.delete(id);
          if (value) resolve(value);
          else reject(Error('电脑授权已失效'));
        });
        send({ type: 'computer-request', id, request });
      });
    },
    mcpHost(request) {
      return new Promise((resolve) => {
        const id = ++mcpId;
        const timer = setTimeout(() => {
          mcpRequests.delete(id);
          resolve({ ok: false, code: 'mcp-vault-unavailable' });
        }, 5000);
        mcpRequests.set(id, (value) => {
          clearTimeout(timer);
          resolve(value);
        });
        send({ type: 'mcp-host-request', id, request });
      });
    },
    connectionHost(request) {
      return new Promise((resolve) => {
        const id = ++connectionId;
        const timer = setTimeout(() => {
          connectionRequests.delete(id);
          resolve({ ok: false, code: 'connection-vault-unavailable' });
        }, 5000);
        connectionRequests.set(id, (value) => {
          clearTimeout(timer);
          resolve(value);
        });
        send({ type: 'connection-host-request', id, request });
      });
    },
    backendEpoch: epoch,
    readAskSettings(signal) {
      return new Promise((resolve, reject) => {
        if (signal.aborted) {
          reject(new AskError('ask-cancelled'));
          return;
        }
        const id = ++askSettingsId;
        const clear = () => {
          clearTimeout(timer);
          askSettingsRequests.delete(id);
          signal.removeEventListener('abort', abort);
        };
        const abort = () => {
          clear();
          reject(new AskError('ask-cancelled'));
        };
        const timer = setTimeout(() => {
          clear();
          reject(new AskError('ask-io-failed'));
        }, 5000);
        signal.addEventListener('abort', abort, { once: true });
        askSettingsRequests.set(id, (value) => {
          clear();
          const parsed = askSettingsSchema.safeParse(value);
          if (parsed.success) resolve(parsed.data);
          else reject(new AskError('ask-io-failed'));
        });
        send({ type: 'ask-settings-request', id });
      });
    },
    onFileEvent: (value) => send({ type: 'file-event', value }),
    resolveSpeechCredential(request) {
      return new Promise((resolve) => {
        const id = ++keyId;
        const timer = setTimeout(() => {
          keyRequests.delete(id);
          resolve(null);
        }, 5000);
        keyRequests.set(id, (value) => {
          clearTimeout(timer);
          resolve(value);
        });
        send({ type: 'speech-credential-request', id, request });
      });
    },
    onSpeechEvent: (value) => send({ type: 'speech-event', value }),
    resolveSearchCredential(request) {
      return new Promise((resolve) => {
        const id = ++keyId;
        const timer = setTimeout(() => {
          keyRequests.delete(id);
          resolve(null);
        }, 5000);
        keyRequests.set(id, (value) => {
          clearTimeout(timer);
          resolve(value);
        });
        send({ type: 'search-credential-request', id, request });
      });
    },
    // 对话框属于用户交互，不设短超时；请求方（插件命令）自带 120 秒上限。
    pluginDialog: (request: PluginDialogRequest) =>
      new Promise<PluginDialogResult>((resolve) => {
        const id = ++dialogId;
        dialogRequests.set(id, resolve);
        send({ type: 'plugin-dialog-request', id, request });
      }),
    // 定时任务派发前向主进程实时解析当前模型连接；超时按无连接处理走退避。
    resolveModelConnection: (selection, teamCharacterId) =>
      new Promise<BackendModelContext | null>((resolve) => {
        const id = ++modelConnectionId;
        const timer = setTimeout(() => {
          modelConnectionRequests.delete(id);
          resolve(null);
        }, 10_000);
        modelConnectionRequests.set(id, (value) => {
          clearTimeout(timer);
          resolve(value);
        });
        send({
          type: 'model-connection-request',
          id,
          ...(selection ? { selection } : {}),
          ...(teamCharacterId ? { teamCharacterId } : {}),
        });
      }),
    dataDirectory,
    appVersion:
      process.argv
        .find((arg) => arg.startsWith('--app-version='))
        ?.slice('--app-version='.length) ?? '0.1.0',
    entryDirectory: __dirname,
    packaged: process.argv.includes('--packaged'),
    onProgress: (value) => send({ type: 'database-progress', value }),
    onFailure: notifyFailure,
    onChatEvent: (value) => send({ type: 'chat-event', value }),
    onTeamDesktopReminder: (value) => send({ type: 'team-desktop-reminder', value }),
    onTeamGroupChanged: (value) => send({ type: 'team-group-changed', value }),
    onGameCenterEvent: (value) => send({ type: 'game-center-event', value }),
    onWindowInvalidation: (change) => send({ type: 'plugin-window-invalidated', change }),
    // 启动阶段插件注册提供方会早于 ready；推迟到就绪后再广播变更，避免渲染层在未就绪前重复拉取模型。
    onModelProvidersChanged: () => {
      if (readySent && !disposal) send({ type: 'plugin-model-providers-changed' });
    },
    skipSandboxSetup: process.argv.includes('--skip-sandbox-setup'),
    modelHttpDebug: process.argv.includes('--model-http-debug'),
  });
  void services.ready
    .then(() => {
      if (disposal) return;
      readySent = true;
      send({ type: 'ready', epoch });
    })
    .catch(notifyFailure);
  const handleOperation = async (operation: BackendOperation): Promise<unknown> => {
    for (const target of [operation, 'input' in operation ? operation.input : null]) {
      if (!target || typeof target !== 'object') continue;
      for (const key of ['sessionId', 'sourceSessionId', 'parentSessionId']) {
        const sessionId: unknown = Reflect.get(target, key);
        if (typeof sessionId === 'string' && isTeamGroupSessionId(sessionId))
          throw new ChatServiceError('session-missing', '群回复只能从团队群聊入口访问');
      }
    }
    const assertLocalWork = async (sessionId: string) => {
      if (await services.externalWork.store.getExternalWorkBinding(sessionId))
        throw Object.assign(new Error('external-work-text-only'), {
          code: 'external-work-text-only',
        });
    };
    switch (operation.type) {
      case 'mcp':
        return services.mcp.request(operation.input);
      case 'game-center':
        return services.gameCenter.request(operation.input);
      case 'game-center-window-closed':
        return services.gameCenter.pauseAll();
      case 'moments':
        return services.moments.request(operation.input);
      case 'memory':
        return (await import('../../application/memory/memory-api.ts')).requestMemory(
          services.memory,
          operation.input,
        );
      case 'user-terminal':
        return services.userTerminals.request(operation.input);
      case 'computer-pending':
        return services.computerPending();
      case 'computer-resolve':
        return services.computerResolve(operation.id, operation.effective);
      case 'browser':
        return services.browsers.request(operation.input);
      case 'browser-popup':
        return services.browsers.popup(operation.input);
      case 'subagents':
        return services.agents.request(operation.input);
      case 'get-model-preferences':
        return services.modelPreferences.get();
      case 'save-model-preferences':
        return services.modelPreferences.save(operation.input);
      case 'get-model-assistance-settings':
        return services.modelAssistance.get();
      case 'save-model-assistance-settings':
        return services.modelAssistance.save(operation.input);
      case 'next-message-suggestion':
        return services.nextMessageSuggestions.request(operation.input);
      case 'begin-model-assistance-profile-edit':
        return services.modelAssistance.beginSelectionEdit(operation.profileId, operation.editId);
      case 'end-model-assistance-profile-edit':
        return services.modelAssistance.endSelectionEdit(operation.profileId, operation.editId);
      case 'choose-character-image':
        return services.characterLibrary.chooseImage(operation.input, operation.paths);
      case 'character-library':
        return services.characterLibrary.request(operation.input);
      case 'plugin-market-list':
        return services.pluginMarket.list();
      case 'plugin-market-icon':
        return services.pluginMarket.icon(operation.input);
      case 'plugin-market-install':
        return services.pluginMarket.install(operation.input);
      case 'position-template-list':
        return services.characterMarket.positions.list();
      case 'position-template-read':
        return services.characterMarket.positions.read(operation.input);
      case 'character-market-list':
        return services.characterMarket.list();
      case 'get-character-market-preferences':
        return services.characterMarketPreferences.get();
      case 'save-character-market-preferences':
        return services.characterMarketPreferences.save(operation.input);
      case 'character-work-icon':
        return services.characterWorks.icon(operation.input);
      case 'character-market-likes':
        return services.characterMarket.likes(operation.input);
      case 'character-market-comments':
        return services.characterMarket.comments(operation.input);
      case 'character-market-detail':
        return services.characterMarket.detail(operation.input);
      case 'character-market-cover':
        return services.characterMarket.cover(operation.input);
      case 'character-market-install':
        return services.characterMarket.install(operation.input);
      case 'import-character-card':
        return services.characterLibrary.importFile(operation.path);
      case 'export-character-card':
        return services.characterLibrary.exportFile(operation.characterId, operation.path);
      case 'message-image':
        return services.messageImages.get(operation.input);
      case 'get-image-annotation':
        return services.imageAnnotations.get(operation.input);
      case 'save-image-annotation':
        return services.imageAnnotations.save(operation.input);
      case 'plan-image-annotation-insert':
        return services.imageAnnotations.plan(operation.input);
      case 'file-browser': {
        const result = await services.files.request(operation.input, operation.epoch);
        if (operation.input.type === 'openExternally')
          return fileExternalOpenTargetSchema.parse(result);
        return fileResultSchemas[operation.input.type].parse(result);
      }
      case 'get-character-settings':
        return services.characters.settings();
      case 'save-character-settings':
        return services.characters.save(operation.input);
      case 'save-speech-preferences':
        return services.speech.savePreferences(operation.input);
      case 'get-speech-channels':
        return services.speech.channels();
      case 'speech-profile-command':
        return services.speech.profileCommand(operation.input);
      case 'prepare-speech-channel':
        return services.speech.prepareChannel(operation.input);
      case 'save-speech-channel':
        return services.speech.saveChannel(operation.input, operation.credentials);
      case 'speech-channel-action':
        return services.speech.action(operation.input);
      case 'choose-speech-file':
        return services.speech.chooseFile(operation.path, operation.selection);
      case 'prepare-mimo-reference':
        return services.speech.prepareMimoReference(operation.input);
      case 'stage-mimo-reference':
        return services.speech.stageMimoReference(operation.input, operation.path);
      case 'resolve-plugin-window':
        return services.plugins.resolveWindow(operation.target);
      case 'plugin-window-command':
        return services.plugins.windowCommand(operation.target, operation.input);
      case 'get-plugin-resources':
        return services.plugins.resources({ includeInactiveIcons: true });
      case 'plugin-command':
        return services.plugins.command(operation.input);
      case 'get-town-event-settings':
        return services.townEvents.getSettings();
      case 'update-town-event-settings':
        return services.townEvents.updateSettings(operation.input);
      case 'get-speech-voices':
        return services.speech.getVoices();
      case 'refresh-speech-voices':
        return services.speech.refreshVoices(operation.requestId);
      case 'get-speech-settings':
        return services.speech.settings();
      case 'save-speech-settings':
        return services.speech.save(operation.input);
      case 'start-speech':
        return services.speech.start(operation.input, operation.textPreferences);
      case 'cancel-speech':
        return services.speech.cancel(operation.requestId);
      case 'get-speech-audio':
        return services.speech.audio(operation.cacheKey);
      case 'upload-speech-audio':
        return services.speech.upload(operation.path, operation.selection);
      case 'clone-speech-voice':
        return services.speech.clone(operation.input);
      case 'get-plugin-settings':
        return services.plugins.settings();
      case 'get-image-generation-settings':
        return services.generation.settings();
      case 'test-image-generation-model':
        return services.generation.testModel(operation.expectedRevision);
      case 'save-image-generation-settings':
        return services.generation.save(operation.input, operation.credential);
      case 'get-generated-image':
        return services.generation.preview(operation.input);
      case 'retry-generated-image-output':
        return services.generation.retryOutput(operation.input);
      case 'get-search-settings':
        return services.search.settings();
      case 'select-search-provider':
        return services.search.select(operation.providerId);
      case 'save-search-source':
        return services.search.saveSource(operation.input);
      case 'test-search-provider':
        return services.search.test(operation.providerId);
      case 'import-plugin':
        return services.plugins.import(operation.directory, operation.updatePluginId);
      case 'set-plugin-enabled':
        return services.plugins.enable(operation.pluginId, operation.enabled);
      case 'set-plugin-team-direct-enabled': {
        const input = operation.input;
        return services.plugins.setTeamDirectEnabled(
          input.pluginId,
          input.enabled,
          input.enabled ? input.expected : undefined,
        );
      }
      case 'set-plugin-view-mode':
        return services.plugins.setViewMode(operation.viewMode);
      case 'remove-plugin':
        return services.plugins.remove(operation.pluginId);
      case 'get-command-settings':
        return services.commands.settings(operation.refresh);
      case 'save-command-settings':
        return services.commands.select(operation.selected);
      case 'save-default-permission':
        return services.chat.saveDefaultPermission(operation.mode);
      case 'list-commands':
        return services.commands.list(operation.sessionId);
      case 'list-session-todos':
        return services.conversations.listSessionTodos(operation.sessionId);
      case 'connections':
        return services.connections.requestForPlugin(operation.input);
      case 'knowledge':
        return services.knowledge.request(operation.input);
      case 'list-automations':
        return services.automations.list();
      case 'create-automation':
        return services.automations.create(operation.input);
      case 'update-automation':
        return services.automations.update(operation.automationId, operation.input);
      case 'run-automation-now':
        return services.automations.runNow(operation.automationId);
      case 'restart-automation':
        return services.automations.restart(operation.automationId);
      case 'delete-automation':
        return services.automations.delete(operation.automationId);
      case 'list-automation-runs':
        return services.automations.listRuns(operation.input);
      case 'delete-automation-run':
        return services.automations.deleteRun(operation.runId);
      case 'command-runtime': {
        return performCommandUserAction(
          services.conversations,
          (runId) => services.chat.cancelRun(runId),
          operation.input,
        );
      }
      case 'control-command':
        return services.commands.control(operation.input, new AbortController().signal);
      case 'list-model-attempts':
        return services.conversations.listModelAttempts(operation.input);
      case 'get-model-attempt':
        return services.conversations.getModelAttempt(operation.input);
      case 'get-session-cache-usage':
        return services.conversations.getSessionCacheUsage(operation.input);
      case 'session-input':
        if (operation.input.action !== 'snapshot') await assertLocalWork(operation.input.sessionId);
        return services.sessionInputs.action(
          operation.input,
          operation.modelSelection,
          operation.attachmentOwnerKey,
        );
      case 'attachment': {
        const caller = { ownerKey: operation.ownerKey };
        const service = services.attachments;
        switch (operation.action) {
          case 'create-draft':
            return service.createDraft(caller, operation.input);
          case 'stage-bytes':
            return service.stageBytes(caller, operation.input);
          case 'cancel':
            return service.cancel(caller, operation.input);
          case 'discard-draft':
            return service.discardDraft(caller, operation.input);
          case 'list-draft':
            return service.listDraft(caller, operation.input);
          case 'preview':
            return service.preview(caller, operation.input);
          case 'revoke-owner':
            return service.revokeOwner(operation.ownerKey);
        }
        return undefined;
      }
      case 'list-questions':
        return services.questions.listQuestions(operation.sessionId);
      case 'answer-question':
        return services.questions.answerQuestion(operation.input);
      case 'continue-pop-quiz':
        return services.questions.continuePopQuiz(operation.input);
      case 'list-approvals':
        return services.conversations.listApprovals(operation.sessionId);
      case 'get-pending-approval':
        return services.permissions.getPendingApproval(operation.approvalId, operation.group);
      case 'decide-approval':
        return services.permissions.decide(operation.input);
      case 'get-sandbox-state':
        return services.sandbox.getState();
      case 'retry-sandbox-setup':
        return services.sandbox.prepare(true);
      case 'register-workspace':
        return services.chat.registerWorkspace(operation.path, operation.conversationMode);
      case 'get-project':
        return services.chat.getProject(operation.projectId);
      case 'find-project-by-primary':
        return services.chat.findProjectByPrimary(operation.root);
      case 'save-project':
        return services.chat.saveProject(operation.input, operation.conversationMode);
      case 'get-workspaces':
        return services.chat.getWorkspaces(operation.conversationMode);
      case 'get-workspace-roots':
        return services.chat.listWorkspaceRoots();
      case 'get-bound-workspace':
        return services.chat.getBoundWorkspace(operation.sessionId);
      case 'select-workspace':
        return services.chat.selectWorkspace(operation.workspaceId, operation.conversationMode);
      case 'remove-workspace':
        return services.chat.removeWorkspace(operation.workspaceId, operation.conversationMode);
      case 'set-workspace-archived':
        return services.chat.setWorkspaceArchived(operation.input, operation.conversationMode);
      case 'set-workspace-order':
        return services.chat.setWorkspaceOrder(operation.workspaceIds, operation.conversationMode);
      case 'set-permission':
        return services.chat.setPermission(operation.input);
      case 'set-reasoning-level':
        return services.chat.setReasoningLevel(operation.input);
      case 'get-tool-result':
        return services.chat.getToolResult(operation.input);
      case 'open-conversation':
        return services.chat.openConversation(operation.input);
      case 'close-conversation':
        return services.chat.closeConversation(operation.subscriptionId);
      case 'list-sessions':
        return services.chat.listSessions(operation.input);
      case 'list-work-session-attention':
        return services.listWorkSessionAttention();
      case 'update-session-sidebar':
        return services.chat.updateSessionSidebar(operation.input);
      case 'branch-conversation':
        await assertLocalWork(operation.input.sessionId);
        return services.chat.branchConversation(operation.input);
      case 'get-conversation-branch':
        return services.chat.getConversationBranch(operation.sessionId);
      case 'submit-conversation-command':
        await assertLocalWork(operation.input.sourceSessionId);
        return services.conversationCommands.submit(
          operation.input,
          operation.connection,
          operation.userProfile,
        );
      case 'get-conversation-command':
        return services.conversationCommands.get(operation.input);
      case 'list-conversation-commands':
        return services.conversationCommands.list(operation.input);
      case 'cancel-conversation-command':
        return services.conversationCommands.cancel(operation.input);
      case 'retry-conversation-command':
        return services.conversationCommands.retry(
          operation.input,
          operation.connection,
          operation.userProfile,
        );
      case 'get-side-chat':
        return services.sideChat.getSideChat(operation.parentSessionId);
      case 'team-model-available':
        return services.teamMessaging.modelAvailable();
      case 'team-roster':
        return services.teamMessaging.teamRoster(operation.input);
      case 'team-group':
        return operation.input.op === 'pluginTools' || operation.input.op === 'setPluginTool'
          ? services.teamGroupPluginTools.settings(operation.input)
          : services.teamGroup.request(operation.input);
      case 'get-team-office-snapshot':
        return services.teamMessaging.getTeamOfficeSnapshot();
      case 'list-team-letters':
        return services.teamMessaging.listTeamLetters(operation.characterId);
      case 'list-team-direct-chats':
        return services.chat.listTeamDirectChats();
      case 'preview-team-github-skill':
        return services.teamGithubSkills.preview(operation.input, operation.windowId);
      case 'confirm-team-github-skill':
        return services.teamGithubSkills.confirm(operation.input, operation.windowId);
      case 'list-team-skills':
        return services.teamSkills.list(operation.input);
      case 'remove-team-skill':
        return services.teamSkills.remove(operation.input);
      case 'list-team-work-tasks':
        return services.teamMessaging.listTeamWorkTasks(operation.characterId);
      case 'get-team-read-settings':
        return services.teamRead.get(operation.characterId);
      case 'change-team-read-settings':
        return services.teamRead.change(operation.input);
      case 'external-agent-settings': {
        const settings = services.externalAgentSettings;
        if (operation.action === 'list') return settings.list();
        if (operation.action === 'select')
          return settings.update(operation.engine, operation.executable);
        if (operation.action === 'clear') return settings.update(operation.engine);
        return settings.refresh(operation.engine);
      }
      case 'get-team-work-agent':
        return (
          (await services.externalWorkStore.getTeamWorkExternalDefault(operation.characterId))
            ?.agentId ?? null
        );
      case 'set-team-work-agent':
        return (
          (
            await services.externalWorkStore.setTeamWorkExternalDefault(
              operation.characterId,
              operation.agentId
                ? { agentId: operation.agentId, profileId: operation.agentId }
                : null,
            )
          )?.agentId ?? null
        );
      case 'get-team-work-launch': {
        const config = await services.externalWorkStore.getTeamWorkExternalDefault(
          operation.characterId,
        );
        if (!config) return null;
        const workspace = await services.externalWorkStore.getWorkspace(operation.workspaceId);
        if (
          !workspace ||
          workspace.kind !== 'project' ||
          !workspace.visible ||
          workspace.revision == null
        )
          throw new Error('external-agent-invalid-project');
        const selected = await services.externalAgentSettings.resolve(config.agentId);
        return {
          selection: { ...config, profileRevision: selected.revision },
          root: workspace.root,
          revision: workspace.revision,
          executable: [selected.launch.executable, ...selected.launch.prefix].join(' '),
        };
      }
      case 'get-external-work-receipt': {
        if (operation.source === 'work')
          return services.chat.getExternalWorkReceipt(operation.input);
        const runId = await services.externalWorkStore.findExternalTeamWorkRun(operation.input);
        return runId ? services.chat.acceptedRunResult(runId) : null;
      }
      case 'get-external-work-launch': {
        const binding = await services.externalWork.store.getExternalWorkBinding(
          operation.sessionId,
        );
        if (!binding) return null;
        const selected = await services.externalAgentSettings.resolve(
          binding.selection.agentId,
          binding.selection.profileRevision,
        );
        return {
          selection: binding.selection,
          root: binding.workspaceRoot,
          revision: binding.projectRevision,
          executable: [selected.launch.executable, ...selected.launch.prefix].join(' '),
        };
      }
      case 'get-external-work-state': {
        const binding = await services.externalWork.store.getExternalWorkBinding(
          operation.sessionId,
        );
        if (!binding) return null;
        const [approvals, activities] = await Promise.all([
          services.externalWork.store.listExternalApprovals(operation.sessionId),
          services.externalWork.store.listExternalActivities(operation.sessionId),
        ]);
        return {
          agentId: binding.selection.agentId,
          activities,
          canResume:
            (!binding.nativeSessionId || !!binding.accountId) &&
            (await services.externalAgentSettings.hasRevision(
              binding.selection.agentId,
              binding.selection.profileRevision,
            )),
          approvals: approvals
            .filter(({ state, expiresAt }) => state === 'pending' && expiresAt > Date.now())
            .map(({ approvalId, summary, kind }) => ({ id: approvalId, summary, kind })),
        };
      }
      case 'get-external-work-approval':
        return services.externalWork.store.getExternalApproval(operation.approvalId);
      case 'decide-external-work-approval':
        await services.externalWork.store.decideExternalApproval({
          approvalId: operation.approvalId,
          generation: operation.generation,
          digest: operation.digest,
          decision: operation.decision,
        });
        return;
      case 'start-external-work-run':
        return services.chat.startExternalWorkRun(operation.input, operation.authorizationId);
      case 'get-team-work-project':
        return services.teamMessaging.getTeamWorkProject(operation.characterId);
      case 'set-team-work-project':
        return services.teamMessaging.setTeamWorkProject(operation.input);
      case 'start-team-direct-run':
        return services.chat.startTeamDirectRun(
          operation.input,
          operation.connection,
          operation.userProfile,
          operation.attachmentOwnerKey,
          operation.authorizationId,
        );
      case 'start-side-chat-run':
        await assertLocalWork(operation.input.parentSessionId);
        return services.sideChat.startRun(
          operation.input,
          operation.connection,
          operation.userProfile,
        );
      case 'list-messages':
        return services.chat.listMessages(operation.input);
      case 'list-chat-models': {
        const staticModels = services.chat.listChatModels();
        const pluginModels = services.modelProviders.listSnapshots().flatMap((snapshot) =>
          snapshot.models.map((model) => ({
            offeringId: model.offeringId,
            providerId: snapshot.providerId,
            providerName: snapshot.name,
            modelId: model.apiModelId,
            modelName: model.displayName,
            modelFamily: model.ownedBy ?? null,
            apiModelId: model.apiModelId,
            defaultBaseURL: snapshot.connection.baseURL,
            maxOutputTokens: model.maxOutputTokens,
            contextWindow: model.contextWindow,
            supportsVision: model.imageInput,
            supportsToolCalling: true,
            inputModalities: model.imageInput ? (['text', 'image'] as const) : (['text'] as const),
            nativeWebSearch: 'unsupported' as const,
            structuredOutput: 'unsupported' as const,
            reasoningSupport: model.reasoning.supported
              ? ('supported' as const)
              : ('unsupported' as const),
            reasoningEfforts: [...model.reasoning.efforts],
            reasoningForms: model.reasoning.efforts.length > 0 ? (['effort'] as const) : [],
            reasoningCanDisable:
              model.reasoning.canDisable === true
                ? ('yes' as const)
                : model.reasoning.canDisable === false
                  ? ('no' as const)
                  : ('unknown' as const),
            reasoningToggles: {},
            temperatureSupport: 'unknown' as const,
          })),
        );
        return [...staticModels, ...pluginModels];
      }
      case 'list-model-services': {
        const staticVendors = services.chat.listModelServices();
        const pluginVendors = services.modelProviders.listSnapshots().map((snapshot) => {
          const models = snapshot.models.map((model) => ({
            offeringId: model.offeringId,
            providerId: snapshot.providerId,
            providerName: snapshot.name,
            modelId: model.apiModelId,
            modelName: model.displayName,
            modelFamily: model.ownedBy ?? null,
            apiModelId: model.apiModelId,
            defaultBaseURL: snapshot.connection.baseURL,
            maxOutputTokens: model.maxOutputTokens,
            contextWindow: model.contextWindow,
            supportsVision: model.imageInput,
            supportsToolCalling: true,
            inputModalities: model.imageInput ? (['text', 'image'] as const) : (['text'] as const),
            nativeWebSearch: 'unsupported' as const,
            structuredOutput: 'unsupported' as const,
            reasoningSupport: model.reasoning.supported
              ? ('supported' as const)
              : ('unsupported' as const),
            reasoningEfforts: [...model.reasoning.efforts],
            reasoningForms: model.reasoning.efforts.length > 0 ? (['effort'] as const) : [],
            reasoningCanDisable:
              model.reasoning.canDisable === true
                ? ('yes' as const)
                : model.reasoning.canDisable === false
                  ? ('no' as const)
                  : ('unknown' as const),
            reasoningToggles: {},
            temperatureSupport: 'unknown' as const,
          }));
          return {
            vendorId: snapshot.providerId,
            name: snapshot.name,
            source: 'plugin' as const,
            ...(snapshot.iconUrl ? { iconUrl: snapshot.iconUrl } : {}),
            channels: [
              {
                providerId: snapshot.providerId,
                name: snapshot.name,
                runnable: snapshot.connection.status === 'ready' && models.length > 0,
                defaultOfferingId: models[0]?.offeringId ?? null,
                defaultProtocol: snapshot.connection.protocol,
                runnableProtocols: [...snapshot.connection.supportedProtocols],
                protocolBaseURLs: snapshot.connection.baseURL
                  ? Object.fromEntries(
                      snapshot.connection.supportedProtocols.map((p) => [
                        p,
                        snapshot.connection.baseURL!,
                      ]),
                    )
                  : {},
                models,
                source: 'plugin' as const,
                pluginId: snapshot.pluginId,
                ...(snapshot.iconUrl ? { iconUrl: snapshot.iconUrl } : {}),
                connectionStatus: snapshot.connection.status,
                ...(snapshot.connection.reason
                  ? { connectionReason: snapshot.connection.reason }
                  : {}),
              },
            ],
          };
        });
        return [...staticVendors, ...pluginVendors];
      }
      case 'list-plugin-model-providers':
        return services.modelProviders.listSnapshots();
      case 'refresh-plugin-model-provider':
        return services.modelProviders.refresh(operation.providerId);
      case 'resolve-plugin-model-connection':
        return services.modelProviders.resolveConnection(operation.offeringId);
      case 'get-usage-stats':
        return services.usage.appUsage(operation.input);
      case 'get-file-changes':
        return services.conversations.queryFileChangeCard(operation.input);
      case 'get-latest-file-changes':
        return services.conversations.queryLatestFileChangeCard(operation.input);
      case 'get-file-change-diff':
        return services.conversations.queryFileChangeDiff(operation.input);
      case 'preview-file-changes-rewind':
        await assertLocalWork(operation.input.sessionId);
        return services.fileChanges.preview(operation.input);
      case 'rewind-file-changes':
        await assertLocalWork(operation.input.sessionId);
        return services.fileChanges.apply(operation.input);
      case 'start-run':
        return services.chat.startRun(
          operation.input,
          operation.connection,
          operation.userProfile,
          undefined,
          operation.attachmentOwnerKey,
          operation.directUserSend,
        );
      case 'cancel-run':
        return services.chat.cancelRun(operation.runId);
      case 'get-skills':
        return services.skills.view();
      case 'set-skill-enabled':
        return services.skills.setEnabled(operation.input);
      case 'import-skill':
        if (!isAbsolute(operation.directory))
          throw new SkillError('skill-invalid', '技能目录必须是绝对路径');
        return services.skills.import(operation.directory);
      case 'remove-skill':
        return services.skills.remove(operation.input.name);
      case 'rescan-skills':
        return services.skills.view();
    }
  };
  port.on('message', ({ data }: { data: BackendCommand }) => {
    if (data.type === 'computer-response') {
      desktop.get(data.id)?.(data.value);
      return;
    }
    if (data.type === 'computer-invalidate') {
      services.computer.invalidate(data.runId);
      if (data.cancel) void services.chat.cancelRun(data.runId).catch(() => {});
      return;
    }
    if (data.type === 'browser-response') {
      browserHost.receive(data.id, data.value, data.error);
      return;
    }
    if (data.type === 'browser-changed') {
      void services.ready.then(() => services.browsers.changed(data.page)).catch(notifyFailure);
      return;
    }
    if (data.type === 'ask-settings-response') {
      askSettingsRequests.get(data.id)?.(data.value);
      return;
    }
    if (data.type === 'search-credential-response' || data.type === 'speech-credential-response') {
      const reply = keyRequests.get(data.id);
      keyRequests.delete(data.id);
      reply?.(data.value);
      return;
    }
    if (data.type === 'model-connection-response') {
      const reply = modelConnectionRequests.get(data.id);
      modelConnectionRequests.delete(data.id);
      reply?.(data.value ?? null);
      return;
    }
    if (data.type === 'mcp-host-response') {
      const resolve = mcpRequests.get(data.id);
      mcpRequests.delete(data.id);
      resolve?.(data.value);
      return;
    }
    if (data.type === 'connection-host-response') {
      const resolve = connectionRequests.get(data.id);
      connectionRequests.delete(data.id);
      resolve?.(data.value);
      return;
    }
    if (data.type === 'plugin-dialog-response') {
      const reply = dialogRequests.get(data.id);
      dialogRequests.delete(data.id);
      reply?.(data.value);
      return;
    }
    if (data.type === 'finish') {
      if (stopped) process.exit(process.exitCode ?? 0);
      return;
    }
    if (data.type === 'request') {
      void services.ready
        .then(async () => {
          try {
            send({ type: 'reply', id: data.id, value: await handleOperation(data.operation) });
          } catch (error) {
            send({ type: 'reply', id: data.id, error: serializeOperationFailure(error) });
          }
        })
        .catch((error: unknown) =>
          send({ type: 'reply', id: data.id, error: serializeOperationFailure(error) }),
        );
      return;
    }
    if (data.type !== 'shutdown' || disposal) return;
    computerClosing = true;
    for (const finish of desktop.values()) finish();
    browserHost.close();
    for (const resolve of askSettingsRequests.values()) resolve(null);
    askSettingsRequests.clear();
    for (const resolve of keyRequests.values()) resolve(null);
    keyRequests.clear();
    for (const resolve of modelConnectionRequests.values()) resolve(null);
    modelConnectionRequests.clear();
    // 未决的对话框请求按取消收尾，避免插件命令挂到进程退出。
    for (const resolve of dialogRequests.values()) resolve({ status: 'canceled' });
    dialogRequests.clear();
    disposal = services
      .dispose()
      .then(() => {
        stopped = true;
        send({ type: 'closed' });
      })
      .catch((error: unknown) => {
        stopped = true;
        process.exitCode = 1;
        send({ type: 'closed', error: serializeFailure(error) });
      });
  });
}
