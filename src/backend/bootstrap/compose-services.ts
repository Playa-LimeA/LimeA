import { computerService } from '../../application/computer-use/service.ts';
import { createTeamNoticeWake, onboardingContext } from './team-onboarding.ts';
import {
  teamMessageTool,
  listTeamMembersTool,
  teamMessageContext,
} from '../../application/conversations/team-messaging.ts';
import { deviceTimeNotice } from '../../application/conversations/command-authorization.ts';
import { teamDirectSessionId } from '../../application/conversations/team-direct-session.ts';
import { createTeamGroupService } from '../../application/conversations/team-group-service.ts';
import { createTeamWorkService } from '../../application/conversations/team-work-service.ts';
import type { TeamDesktopReminder } from '../../shared/contracts/team-desktop-reminder.ts';
import { publishTeamDesktopReminder } from './team-desktop-reminder.ts';
import {
  createTeamWorkAnswerTool,
  createTeamWorkAskTool,
} from '../../harness/tools/builtin/ask.ts';
import {
  isTeamSkillTool,
  isTeamUserRun,
  isTeamLocalReadTool,
  isTeamWebTool,
  isTeamWorkTool,
  teamCanCall,
  isTeamOnboardingInput,
  teamCanCallAfterRead,
} from '../../shared/contracts/team-notice.ts';
import { createTeamPluginToolGate } from './team-plugin-tools.ts';
import { createTeamGroupPluginTools, type DeclaredGroupPlugin } from './team-group-plugin-tools.ts';
import { pluginToolName } from '../../harness/ports/plugin-tool-name.ts';
import { isTeamWorkQuestion } from '../../shared/contracts/team-work.ts';
import { isTeamDirectSession } from '../../shared/contracts/team-direct.ts';
import { isTeamGroupSessionId } from '../../shared/contracts/team-group-session.ts';
import type {
  TeamGroupClaim,
  TeamGroupContextTool,
  TeamGroupToolFact,
} from '../../application/ports/team-group-store.ts';
import type { TeamGroupChange } from '../../shared/contracts/team-group.ts';
import { routeTeamGroup } from './team-group-routing.ts';
import { createMcpService } from '../../application/mcp/mcp-service.ts';
import { createFileBrowserSystem } from '../../infrastructure/filesystem/file-browser-system.ts';
import { createMcpClient } from '../../integrations/mcp/client.ts';
import { isMcpToolName } from '../../shared/contracts/mcp.ts';
import { createGithubDeviceProvider } from '../../application/connections/github-device.ts';
import { createWorkspacePaths } from '../../infrastructure/filesystem/workspace-paths.ts';
import { loadProjectInstructions } from '../../infrastructure/filesystem/project-instructions.ts';
import { createMemoryService } from '../../application/memory/memory-service.ts';
import { createMomentsService } from '../../application/moments/moments-service.ts';
import { createMemoryWriteTools } from '../../application/memory/memory-tools.ts';
import { isMemoryWriteTool } from '../../shared/contracts/tools/memory.ts';
import { createMemoryContext } from '../../application/memory/memory-context.ts';
import { isConnectionWriteTool } from '../../application/connections/providers/connection-operations.ts';
import { applyConnectionToolPolicy } from './connection-tool-policy.ts';
import { createConnectionService } from '../../application/connections/connection-service.ts';
import { createGatewayClient } from '../../application/connections/gateway-client.ts';
import { createCredentialRequester } from '../../application/connections/credential-request.ts';
import { createCredentialWriter } from '../../application/connections/credential-write.ts';
import {
  ConnectionError,
  NOTION_PLUGIN_ID,
  GMAIL_PLUGIN_ID,
  GITHUB_PLUGIN_ID,
  TODOIST_PLUGIN_ID,
  DIDA365_PLUGIN_ID,
  BAIDU_NETDISK_PLUGIN_ID,
  type Registration,
  type ConnectionRequest,
} from '../../shared/contracts/connections.ts';
import { createAbilityPluginHost } from '../../plugins/backend/plugin-host.ts';
import {
  supportsTownEvents,
  supportsTownResidents,
  TOWN_PLUGIN_ID,
  type TownToolActor,
} from '../../plugins/backend/tool-registry.ts';
import { createPluginService } from '../../application/plugins/plugin-service.ts';
import { createTownEventService } from '../../application/town/town-event-service.ts';
import { abortable } from '../../shared/abortable.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import {
  isConnectorPluginManifest,
  pluginPermissions,
} from '../../shared/contracts/plugin-manifest.ts';
import { createTownRunAccess } from './town-run-access.ts';
import {
  assertFileRewindAllowed,
  assertWorkspaceWriteAllowed,
  coordinateCommands,
} from '../../application/commands/command-coordination.ts';
import { createUserTerminalService } from '../../application/commands/user-terminal-service.ts';
import { spawnUserTerminal } from '../../infrastructure/commands/user-terminal-process.ts';
import { discoverShells } from '../../infrastructure/commands/shell-discovery.ts';
import { createBrowserService } from '../../application/browser/browser-service.ts';
import { modeAllowsTool } from '../../shared/conversation-modes.ts';
import {
  getDefaultReasoningLevel,
  getModelReasoningControls,
} from '../../shared/models/model-reasoning.ts';
import { createAgentService } from '../../application/agents/agent-service.ts';
import { createAgentWriteGate } from '../../application/agents/write-gate.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import { isAgentTool } from '../../shared/contracts/subagents.ts';
import { isPluginToolName } from '../../shared/contracts/tools/plugin.ts';
import { createQuestionService } from '../../application/conversations/question-service';
import { createConversationCommandService } from '../../application/conversations/conversation-command-service.ts';
import type { AskSettings } from '../../shared/contracts/tools/ask';
import { createSearchService } from '../../application/search/search-service';
import { createSpeechService } from '../../application/speech/speech-service';
import { createUsageStatsService } from '../../application/usage-stats/usage-stats-service';
import { createMiniMaxProvider } from '../../integrations/speech/minimax';
import {
  MINIMAX_ENDPOINT,
  MINIMAX_PROVIDER_ID,
  type SpeechEvent,
} from '../../shared/contracts/speech';
import { createCommandService } from '../../application/commands/command-service';
import { createCommandLogs } from '../../infrastructure/commands/logs';
import { createShellCatalog } from '../../infrastructure/commands/shells';
import {
  commandEnvironment,
  createCommandProcessDriver,
} from '../../infrastructure/commands/process-driver';
import { linuxBwrapPath } from '../../infrastructure/commands/bwrap-process';
import { linuxSocatPath } from '../../infrastructure/commands/linux-proxy';
import { createRipgrepResolver } from '../../infrastructure/filesystem/ripgrep-runtime';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createDatabaseClient } from '../../infrastructure/database/client';
import { createChatService, sameConnection } from '../../application/conversations/chat-service';
import { createAutoSessionTitleService } from '../../application/conversations/auto-session-title.ts';
import { createNextMessageSuggestions } from '../../application/conversations/next-message-suggestions.ts';
import { createSearchHttp } from '../../infrastructure/web/search-http.ts';
import {
  createSideChatService,
  rejectSideChatTools,
} from '../../application/conversations/side-chat.ts';
import { createKnowledgeService } from '../../application/knowledge/knowledge-service.ts';
import { createKnowledgeImporter } from '../../application/knowledge/knowledge-import.ts';
import { createKnowledgeSources } from '../../infrastructure/knowledge/knowledge-sources.ts';
import { createKnowledgeManagement } from '../../application/knowledge/knowledge-management.ts';
import { createKnowledgeContext } from '../../application/knowledge/knowledge-context.ts';
import { createKnowledgeTools } from '../../harness/tools/builtin/knowledge.ts';
import { createContextArchiveService } from '../../application/conversations/context-archive-service.ts';
import { createContextArchiveTool } from '../../harness/tools/builtin/context-archive.ts';
import { createRunController } from '../../harness';
import { createModelDriver, resolveCallCapabilities } from './model-driver';
import { createGameCenter } from './game-center';
import { createScriptLibrary } from './script-library';
import type { GameCenterEvent, GameCenterRequest } from '../../shared/contracts/game-center.ts';
import { createConversationStream } from '../../application/conversations/conversation-stream';
import type { DatabaseProgress } from '../../shared/contracts/database';
import type { ChatEvent, WorkSessionAttention } from '../../shared/contracts/chat';
import type { BackendModelContext } from '../../shared/protocol/backend';

import { createBuiltinTools } from './builtin-tools';
import { canonicalWorkspace } from '../../infrastructure/filesystem/workspace-path';
import { createWorkspaceService } from '../../application/projects/workspaces';
import { createSandboxSetup } from '../../application/projects/sandbox-setup';
import { createSandboxSetupDriver } from '../../infrastructure/sandbox/setup-driver';
import { createPackagedWindowsSandboxHelper } from '../../infrastructure/sandbox/packaged-windows-helper';
import { createToolPermissions } from '../../application/conversations/tool-permissions';
import { createTeamReadService } from '../../application/conversations/team-read.ts';
import { createWindowsTeamReadFiles } from '../../infrastructure/filesystem/team-read-windows.ts';
import { randomUUID } from 'node:crypto';
import { finishToolServices } from './finish-tool-services.ts';
import { createModelDiagnosticLogger } from './model-diagnostics';
import { createModelAttemptCleanup } from '../../application/conversations/model-attempt-cleanup';
import { createGenerationService } from '../../application/images/generation-service.ts';
import {
  generateServiceImage,
  imageReferenceLimit,
  lookupImageModel,
} from '../../integrations/models/image-generation.ts';
import { createImageService } from '../../application/images/image-service';
import { createAttachmentService } from '../../application/attachments/attachment-service';
import { createMessageImageService } from '../../application/images/message-image-service.ts';
import { createImageAnnotationService } from '../../application/images/image-annotation-service.ts';
import { createImageFiles } from '../../infrastructure/filesystem/image-files';
import { readMimoReferenceAudio } from '../../infrastructure/filesystem/mimo-reference-audio';
import { createImageOutputFiles } from '../../infrastructure/filesystem/image-output-files';
import { createImageOutputService } from '../../application/images/image-output-service';
import { createDeepSeekImageFiles } from '../../integrations/models/deepseek-image-files';
import { createTeamGithubSkills } from './team-github-skills';
import { createSkillService } from '../../application/skills/skill-service';
import { createTeamSkillService } from '../../application/skills/team-skill-service.ts';
import { projectTeamSkillResults } from '../../application/skills/team-skill-history.ts';
import { createSkillResources } from '../../application/skills/skill-resources.ts';
import {
  prepareExplicitSkills,
  type PreparedSkillPreload,
} from '../../application/skills/skill-preload.ts';
import { createTeamSkillTool } from '../../harness/tools/builtin/skill.ts';
import { loadDefaultCharacterPrompts } from '../../infrastructure/filesystem/character-prompts';
import {
  loadSystemPrompts,
  type SystemPromptTexts,
} from '../../infrastructure/filesystem/system-prompts';
import { createCharacterService } from '../../application/characters/character-service';
import { createCharacterLibraryService } from './character-library-service';
import { createPluginMarketService } from './plugin-market-service';
import { createCharacterMarketService } from './character-market-service';
import { createCharacterWorkService } from './character-work-service';
import { createFileBrowserService } from '../../application/files/file-browser-service';
import { createFileChangeRecorder } from '../../infrastructure/filesystem/file-change-recorder';
import { createFileMutationStore } from '../../infrastructure/filesystem/file-mutation-store';
import { createFileChangeRewindService } from '../../application/files/file-change-rewind';
import { createAutomationService } from '../../application/automations/automation-service';
import {
  createAutomationTool,
  createGroupScheduleTool,
} from '../../harness/tools/builtin/automation-tool';
import { createModelPreferencesStore } from '../models/model-preferences-store';
import { createModelAssistanceStore } from '../models/model-assistance-store.ts';
import {
  createNextMessageSuggestionAttemptStore,
  createNextMessageSuggestionModel,
} from '../models/next-message-suggestion-runtime.ts';
import { createCharacterMarketPreferencesStore } from './character-market-preferences-store';
import { coordinateSessionInputs } from '../../application/conversations/session-input-coordination';
import {
  createSessionInputService,
  type SessionInputService,
} from '../../application/conversations/session-input-service';

import { createExternalAgentSettings } from '../../integrations/external-agents/settings.ts';
import { createExternalWorkRuntime } from '../../integrations/external-agents/runtime.ts';
import { createExternalAgentProbe } from '../../integrations/external-agents/probe.ts';

declare const __LIMEA_SRT_DEPLOYER_IDENTITY__: string;

export function composeServices(options: {
  modelFetch: typeof fetch;
  readProcessDensity?: () => Promise<import('../../shared/contracts/appearance.ts').ProcessDensity>;
  mcpHost?: (
    request: import('../../shared/contracts/mcp.ts').McpHostRequest,
  ) => Promise<import('../../shared/contracts/mcp.ts').McpHostReply>;
  connectionHost?: (
    request: import('../../shared/contracts/connections.ts').ConnectionHostRequest,
  ) => Promise<import('../../shared/contracts/connections.ts').ConnectionHostReply>;
  readAskSettings(signal: AbortSignal): Promise<AskSettings>;
  backendEpoch: string;
  onFileEvent: (event: import('../../shared/contracts/files').FileEvent) => void;
  computerHost?: import('../../shared/contracts/computer-use.ts').ComputerHostPort;
  browserHost?: import('../../shared/contracts/browser').BrowserHostPort;
  dataDirectory: string;
  appVersion?: string;
  entryDirectory: string;
  packaged?: boolean;
  onProgress: (value: DatabaseProgress) => void;
  onFailure: (error: Error) => void;
  onChatEvent: (event: ChatEvent) => void;
  onTeamDesktopReminder?: (value: TeamDesktopReminder) => void;
  onTeamGroupChanged?: (event: TeamGroupChange) => void;
  onGameCenterEvent?: (event: GameCenterEvent) => void;
  onSpeechEvent?: (value: SpeechEvent) => void;
  onWindowInvalidation?: (
    change: import('../../shared/contracts/plugin-windows').PluginWindowInvalidation,
  ) => void;
  onModelProvidersChanged?: () => void;
  resolveSpeechCredential?: (request: {
    providerId: string;
    endpoint: string;
    ciphertext: string;
    configurationId?: string;
    slot?: string;
  }) => Promise<string | null>;
  resolveSearchCredential?: (
    request: import('../../shared/contracts/web-search').SearchCredentialRequest,
  ) => Promise<string | null>;
  pluginDialog?: (
    request: import('../../shared/contracts/plugin-management.ts').PluginDialogRequest,
  ) => Promise<import('../../shared/contracts/plugin-management.ts').PluginDialogResult>;
  /** 定时任务派发前解析模型连接；缺省按无连接退避（测试环境）。 */
  resolveModelConnection?: (
    selection?: {
      profileId: string;
      offeringId: string;
    },
    teamCharacterId?: string,
  ) => Promise<BackendModelContext | null>;
  skipSandboxSetup?: boolean;
  modelHttpDebug?: boolean;
}) {
  const diagnose = options.modelHttpDebug ? createModelDiagnosticLogger() : undefined;
  diagnose?.('backend.ready-for-diagnostics', { pid: process.pid, bodyLogLimitBytes: 65536 });
  const workSessionAttentionChanged = () => {
    try {
      options.onChatEvent({ type: 'work-session-attention-changed' });
    } catch {
      // 侧栏恢复时会重读，广播失败不影响运行和数据库写入。
    }
  };
  const database = createDatabaseClient({
    databasePath: join(options.dataDirectory, 'limea.sqlite'),
    migrationsDirectory: join(options.entryDirectory, 'database-migrations'),
    workerPath: join(options.entryDirectory, 'database-worker.cjs'),
    onProgress: options.onProgress,
    onFailure: options.onFailure,
    onWorkSessionAttentionChanged: workSessionAttentionChanged,
  });
  let terminalShells: ReturnType<typeof discoverShells> | undefined;
  const userTerminals = createUserTerminalService({
    store: database.store,
    async workspace(sessionId) {
      const session = await database.store.getSession(sessionId);
      if (session?.projectRevision == null) return session?.workspaceRoot ?? null;
      return (await database.store.getBoundWorkspace(sessionId))?.root ?? null;
    },
    shells: async () => {
      terminalShells ??= discoverShells().catch((error) => {
        terminalShells = undefined;
        throw error;
      });
      return (await terminalShells).entries.map((entry) => entry.shell);
    },
    spawn: spawnUserTerminal,
    onFailure: options.onFailure,
  });
  const questions = createQuestionService({
    hold: (runId, question) =>
      computer.hold(
        runId,
        question && {
          questions: question.questions,
          submit: (answers) =>
            questions.answerQuestion({ questionId: question.questionId, answers }),
        },
      ),
    store: database.store,
    readAskSettings: options.readAskSettings,
    onTeamQuestionPending(sessionId) {
      inputsChanged(sessionId);
      void reconcileTeamWork().catch(reportTeamWorkError);
    },
  });
  const stream = createConversationStream({ store: database.store, emit: options.onChatEvent });
  const characters = createCharacterService({
    store: database.store,
    loadLegacy: () => loadDefaultCharacterPrompts(options.dataDirectory),
  });
  const characterLibrary = createCharacterLibraryService({
    store: database.store,
    legacy: () => characters.settings(),
    onDeleted: (characterId) => {
      pluginHost.notifyTownCharacterDeleted();
      void townEvents.onCharacterDeleted(characterId).catch(() => {});
      void reconcileTeamWork().catch(reportTeamWorkError);
    },
    onChanged: (characterId) =>
      void teamGroup.onCharacterChanged(characterId).catch(reportTeamGroupError),
  });
  const characterMarketPreferences = createCharacterMarketPreferencesStore(
    join(options.dataDirectory, 'character-market-preferences.json'),
  );
  const marketSource = async () => (await characterMarketPreferences.get()).source;
  const characterWorks = createCharacterWorkService({
    cacheDirectory: join(options.dataDirectory, 'cache/character-works'),
    source: marketSource,
  });
  const characterMarket = createCharacterMarketService({
    library: characterLibrary,
    works: characterWorks,
    cacheDirectory: join(options.dataDirectory, 'cache/character-market'),
    source: marketSource,
  });
  const imageFiles = createDeepSeekImageFiles(database.store);
  const snapshotFiles = createImageFiles(join(options.dataDirectory, 'image-snapshots'));
  const imageOutputFiles = createImageOutputFiles(
    join(options.dataDirectory, 'pending-image-outputs'),
  );
  const imageOutput = createImageOutputService(
    database.store,
    imageOutputFiles,
    async (sessionId) => (await database.store.getBoundWorkspace(sessionId))?.root ?? null,
  );
  const generation = createGenerationService(database.store, snapshotFiles, {
    imageOutput,
    characterReferences: {
      forRun: characterLibrary.getGenerationReference,
      load: characterLibrary.loadGenerationReferences,
    },
    generate: generateServiceImage,
    lookupModel: lookupImageModel,
    ...(diagnose ? { diagnose } : {}),
    referenceLimit: imageReferenceLimit,
    fetch: options.modelFetch,
    resolveCredential: options.resolveSearchCredential ?? (async () => null),
  });
  const images = createImageService(database.store, snapshotFiles);
  const attachments = createAttachmentService({
    store: database.store,
    images: snapshotFiles,
    createId: randomUUID,
  });
  const browsers = createBrowserService({
    store: database.store,
    host: options.browserHost ?? {
      request: async () => {
        throw new Error('browser-unavailable');
      },
    },
    screenshot: images.captureBrowserScreenshot,
    assist: questions.browserAssist,
  });
  const knowledge = createKnowledgeService({
    store: database.store,
    importer: createKnowledgeImporter({
      store: database.store,
      sources: createKnowledgeSources({
        workerPath: join(
          options.entryDirectory.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked'),
          'knowledge-pdf-worker.mjs',
        ),
        resourcesPath: join(options.entryDirectory, 'pdf-resources'),
      }),
    }),
  });
  const knowledgeContext = createKnowledgeContext(database.store);
  const contextArchive = createContextArchiveService({ store: database.store });
  const knowledgeManagement = createKnowledgeManagement({
    store: database.store,
    cancelRun: async (runId) => runs.cancel(runId),
    getSession: (sessionId) => database.store.getSession(sessionId),
  });
  const primarySkillRuns = new Set<string>();
  const runtimeSkills = new Map<
    string,
    { roots: readonly string[]; prepared: Map<string, PreparedSkillPreload> }
  >();
  const skillResources = createSkillResources({
    directory: join(options.dataDirectory, 'skill-runtime-resources'),
    hasUnsettledCommands: async (originRunId) =>
      (await database.store.listCommands({ originRunId, active: true })).length > 0,
  });
  const permissions = createToolPermissions(
    database.store,
    createWorkspacePaths(),
    (mode, needs) => commands.assertAvailable(mode, needs),
    (mode) => commands.snapshot(mode),
    images.resolvePath,
    browsers.permissionTarget,
    knowledge,
    imageOutputFiles,
    skillResources,
    (mode) =>
      mode !== 'full' && sandboxDriver.getWindowsBackend() === 'windows-acl'
        ? 'Restricted Windows ACL mode isolates writes and deletes to the workspace and approved write directories; reads and network access are not restricted, so do not request access.domains.'
        : null,
    // 审批卡需要用户操作主窗，电脑任务在每次等待期间挂起。
    (runId) => computer.hold(runId),
  );
  const teamRead = createTeamReadService(
    database.store,
    process.platform === 'win32' && process.arch === 'x64'
      ? createWindowsTeamReadFiles()
      : undefined,
    permissions.approve,
    snapshotFiles,
    skillResources,
  );
  const workspaces = createWorkspaceService(
    database.store,
    options.dataDirectory,
    canonicalWorkspace,
  );
  const fileSystem = createFileBrowserSystem({
    highlightWorkerPath: join(
      options.entryDirectory.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked'),
      'highlight-worker.cjs',
    ),
    searchResourcesDirectory: join(options.entryDirectory, 'search-resources'),
  });
  const files = createFileBrowserService({
    system: fileSystem,
    epoch: options.backendEpoch,
    async resolveWorkspace(id, sessionId) {
      if (!sessionId) return workspaces.resolve(id);
      const session = await database.store.getSession(sessionId);
      if (!session || session.workspaceBoundAt == null) return workspaces.resolve(id);
      const binding = await database.store.getBoundWorkspace(sessionId);
      if (!binding || binding.workspaceId !== id) throw new FileReadError('workspace-invalid');
      return binding;
    },
    emit: options.onFileEvent,
  });
  const sandboxResources = join(
    options.entryDirectory.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked'),
    'sandbox-resources',
  );
  const bundledSrt = join(sandboxResources, 'srt-win', process.arch, 'srt-win.exe');
  const packagedHelper =
    options.packaged && process.platform === 'win32' && process.arch === 'x64'
      ? createPackagedWindowsSandboxHelper(
          join(sandboxResources, 'srt-deploy.exe'),
          typeof __LIMEA_SRT_DEPLOYER_IDENTITY__ === 'undefined'
            ? ''
            : __LIMEA_SRT_DEPLOYER_IDENTITY__,
        )
      : undefined;
  const sandboxDriver = createSandboxSetupDriver(
    options.skipSandboxSetup,
    process.platform === 'win32' ? bundledSrt : undefined,
    join(options.entryDirectory, 'sandbox-resources', 'mxc'),
    (action) => commands.maintain(action),
    packagedHelper,
  );
  const sandbox = createSandboxSetup(database.store, sandboxDriver);
  const cleanup = createModelAttemptCleanup(database.store, () =>
    console.error('[LimeA] 模型响应正文清理失败，下次维护时继续核对'),
  );
  const externalAgentResources = {
    controlDirectory: join(options.dataDirectory, 'external-agent-control'),
    nativeResources: join(options.entryDirectory, 'sandbox-resources', 'command-native'),
  };
  const probeExternalAgent = createExternalAgentProbe(externalAgentResources);
  const externalAgentSettings = createExternalAgentSettings(options.dataDirectory, {
    probe: probeExternalAgent,
  });
  const externalWork = createExternalWorkRuntime({
    store: database.store,
    settings: externalAgentSettings,
    probe: probeExternalAgent,
    ...externalAgentResources,
  });
  void externalWork.recover().catch(() => console.warn('[LimeA] 外部进程退场待核对'));

  const controlDirectory = join(options.dataDirectory, 'command-control');
  const commands = createCommandService({
    store: database.store,
    controlDirectory,
    environment: commandEnvironment,
    onCleanupReconciled: skillResources.cleanup,
    logs: createCommandLogs(join(options.dataDirectory, 'command-logs')),
    shells: createShellCatalog(database.store),
    driver: createCommandProcessDriver({
      controlDirectory,
      nativeResources: join(options.entryDirectory, 'sandbox-resources', 'command-native'),
      mxc: {
        resources: join(options.entryDirectory, 'sandbox-resources', 'mxc'),
        hostPath: join(options.entryDirectory, 'mxc-command-host.cjs'),
        srtHelper: packagedHelper?.requirePath ?? bundledSrt,
        ready: () => sandbox.getState().status === 'ready',
      },
      windowsAcl: {
        hostPath: join(options.entryDirectory, 'windows-acl-command-host.cjs'),
        ready: () => sandbox.getState().status === 'ready',
      },
      windowsBackend: () => sandboxDriver.getWindowsBackend(),
      linux: {
        bwrap: linuxBwrapPath(),
        ready: () => sandbox.getState().status === 'ready',
        network: {
          socat: () => linuxSocatPath(undefined, existsSync),
          ripgrep: createRipgrepResolver(join(options.entryDirectory, 'search-resources')),
          hostScript: join(options.entryDirectory, 'linux-proxy-host.cjs'),
        },
      },
    }),
  });
  // 共用一个宿主；各业务先注册内置能力，再加载外部插件。
  const connectors = new Map<string, ReturnType<typeof createConnectionService>>();
  const connectorFor = (pluginId: string) => {
    const connector = connectors.get(pluginId);
    if (!connector) throw new ConnectionError('connection-access-denied');
    return connector;
  };
  const pluginHost = createAbilityPluginHost(options.appVersion, undefined, {
    connections: (record, scope) => {
      if (!record.installationId) throw new ConnectionError('connection-access-denied');
      return connectorFor(record.manifest.id).capability(
        {
          installationId: record.installationId,
          digest: record.digest,
          active: true,
          name: record.manifest.name,
          ...(isConnectorPluginManifest(record.manifest) && record.manifest.connections[0]
            ? { permissionSet: record.manifest.connections[0].permissionSet }
            : {}),
        },
        scope,
      );
    },
    databaseWorkerPath: join(options.entryDirectory, 'plugin-database-worker.cjs'),
    isSessionRunning: async (sessionId) => Boolean(await database.store.getActiveRun(sessionId)),
    async listTownCharacters(characterIds) {
      const requested = new Set(characterIds);
      requested.delete(BLANK_CHARACTER_ID);
      if (!requested.size) return [];
      const characters = await database.store.listCharacters();
      return characters.flatMap(({ characterId, name }) =>
        requested.has(characterId) ? [{ characterId, name }] : [],
      );
    },
    resolveTownActor: (context): Promise<TownToolActor | null> => townAccess.actor(context),
    townEvents: {
      polish: (pluginDigest, input, signal) => townEvents.polish(pluginDigest, input, signal),
      getSettings: () => townEvents.getPluginSettings(),
    },
    dataRoot: options.dataDirectory,
    ...(options.pluginDialog ? { dialog: options.pluginDialog } : {}),
    ...(options.onModelProvidersChanged
      ? { onModelProvidersChanged: options.onModelProvidersChanged }
      : {}),
  });
  const plugins = createPluginService({
    ...(options.onWindowInvalidation ? { onWindowInvalidation: options.onWindowInvalidation } : {}),
    host: pluginHost,
    store: database.store,
    dataDirectory: options.dataDirectory,
    ...(options.appVersion ? { hostVersion: options.appVersion } : {}),
    currentTeamDirectGrant: (pluginId) => connectors.get(pluginId)?.currentGrantIdentity(),
  });
  const teamPluginTools = createTeamPluginToolGate({
    tools: plugins.tools,
    teamDirectGrant: plugins.teamDirectGrant,
    hasTeamReadResult: (runId) => database.store.hasTeamReadResult(runId),
    permissions,
  });
  function townInstallation() {
    const town = plugins.resources().find(({ manifest }) => manifest.id === TOWN_PLUGIN_ID);
    if (!town || !pluginPermissions(town.manifest).includes('character:town-state')) return;
    return {
      key: `${town.installationId ?? ''}:${town.digest}`,
      instance: town,
      residency: supportsTownResidents(town.manifest),
      events: supportsTownEvents(town.manifest),
    };
  }
  const scriptLibrary = createScriptLibrary({
    root: join(options.dataDirectory, 'scripts'),
    store: database.store,
    source: marketSource,
  });
  const gameCenter = createGameCenter({
    scriptLibrary,
    store: database.store,
    resolveModelConnection: async (selection) =>
      (await options.resolveModelConnection?.(selection)) ?? null,
    modelFetch: options.modelFetch,
    emit: (event) => options.onGameCenterEvent?.(event),
    speech: () =>
      speech && {
        async library() {
          const view = await speech.channels();
          return {
            enabled: view.enabled,
            profiles: view.profiles,
            characterBindings: view.characterBindings,
          };
        },
        start: (input) => speech.start(input),
        cancel: (requestId) => speech.cancel(requestId),
        audio: (cacheKey) => speech.audio(cacheKey),
      },
  });
  const local = process.env['LOCALAPPDATA'];
  const companionDir =
    process.env['LIMEA_AI_WARS_DIR'] ??
    (local && !process.env['LIMEA_USER_DATA_DIR'] ? join(local, 'LimeA', 'AIWars') : undefined);
  const companion =
    process.platform === 'win32' && process.parentPort && companionDir
      ? gameCenter.startCompanion(companionDir)
      : undefined;
  const townEvents = createTownEventService({
    store: database.store,
    async getModel() {
      const current = await options.resolveModelConnection?.();
      if (!current) return null;
      return createModelDriver({ ...current.connection, nativeWebSearch: false }, undefined, {
        fetch: options.modelFetch,
      });
    },
    async getReplyLanguage() {
      const current = await options.resolveModelConnection?.();
      return current?.userProfile.replyLanguage ?? 'auto';
    },
    async verifyResident(characterId, residentGeneration) {
      const installation = townInstallation();
      if (!installation?.events) return false;
      const response = await abortable(
        plugins.command({
          pluginId: TOWN_PLUGIN_ID,
          method: 'read-town-state',
          payload: { characterId },
        }),
        AbortSignal.timeout(300),
      ).catch(() => null);
      if (
        !response?.result ||
        typeof response.result !== 'object' ||
        Array.isArray(response.result)
      ) {
        return false;
      }
      const actual = (response.result as Record<string, unknown>).residentGeneration;
      return (
        typeof actual === 'number' &&
        Number.isSafeInteger(actual) &&
        actual >= 1 &&
        actual === residentGeneration &&
        townInstallation()?.key === installation.key
      );
    },
  });
  pluginHost.onDisable((pluginId) => {
    if (pluginId === TOWN_PLUGIN_ID) {
      void townEvents.onPluginDisabled().catch(() => {});
    }
  });
  const townAccess = createTownRunAccess({
    installation: townInstallation,
    eventsEnabled: async () => (await townEvents.getSettings()).enabled,
    async role({ runId, sessionId }) {
      const run = await database.store.getRun(runId);
      if (
        run?.status !== 'running' ||
        run.sessionId !== sessionId ||
        run.conversationMode !== 'chat' ||
        (await isInternalSession(sessionId))
      ) {
        return null;
      }
      const [snapshot, binding] = await Promise.all([
        database.store.getRunCharacter(runId),
        database.store.getConversationCharacter(sessionId),
      ]);
      return snapshot.characterId !== BLANK_CHARACTER_ID &&
        binding.character.characterId === snapshot.characterId
        ? snapshot.characterId
        : null;
    },
    async read(characterId) {
      const { result } = await plugins.command({
        pluginId: TOWN_PLUGIN_ID,
        method: 'read-town-state',
        payload: { characterId },
      });
      return result;
    },
    async readClock() {
      const { result } = await plugins.command({
        pluginId: TOWN_PLUGIN_ID,
        method: 'read-town-clock',
      });
      return result;
    },
  });
  const testConnectionOrigin = options.skipSandboxSetup
    ? process.env['LIMEA_TEST_CONNECTION_ORIGIN']
    : undefined;
  const connectionFetch: typeof fetch = testConnectionOrigin
    ? (input, init) => {
        const url =
          input instanceof URL
            ? new URL(input.href)
            : typeof input === 'string'
              ? new URL(input)
              : new URL(input.url);
        const target = new URL(testConnectionOrigin);
        url.protocol = target.protocol;
        url.host = target.host;
        return fetch(url.href, init);
      }
    : fetch;
  function registerConnector(pluginId: string, registration: Registration) {
    connectors.set(
      pluginId,
      createConnectionService({
        registration,
        store: database.store,
        gateway:
          registration === 'github'
            ? {
                post: async () => {
                  throw new ConnectionError('connection-gateway-path');
                },
              }
            : createGatewayClient(fetch, registration),
        ...(registration === 'github' ? { github: createGithubDeviceProvider() } : {}),
        read: createCredentialRequester(connectionFetch),
        write: createCredentialWriter(connectionFetch, registration),
        host:
          options.connectionHost ??
          (async () => ({ ok: false, code: 'connection-vault-unavailable' })),
        plugin: () => {
          const p = pluginHost.installations.get(pluginId);
          return p?.installationId &&
            isConnectorPluginManifest(p.manifest) &&
            p.manifest.connections.some((c) => c.provider === registration)
            ? {
                installationId: p.installationId,
                digest: p.digest,
                active: Boolean(
                  p.enabled &&
                  !p.pendingUpdate &&
                  pluginHost.records.get(pluginId)?.digest === p.digest,
                ),
                name: p.manifest.name,
                permissionSet: p.manifest.connections[0]!.permissionSet,
              }
            : null;
        },
        isRunActive: async (id, sessionId) => {
          const run = await database.store.getRun(id);
          return run?.sessionId === sessionId && run.status === 'running';
        },
      }),
    );
  }
  registerConnector(NOTION_PLUGIN_ID, 'notion');
  registerConnector(GMAIL_PLUGIN_ID, 'google');
  registerConnector(GITHUB_PLUGIN_ID, 'github');
  registerConnector(TODOIST_PLUGIN_ID, 'todoist');
  registerConnector(DIDA365_PLUGIN_ID, 'dida365');
  registerConnector(BAIDU_NETDISK_PLUGIN_ID, 'baidu-netdisk');
  const allConnectors = [...connectors.values()];
  const teamGroupPluginTools = createTeamGroupPluginTools({
    store: database.store,
    tools: plugins.tools,
    permissions,
    listPlugins(): DeclaredGroupPlugin[] {
      const statuses = new Map(plugins.settings().plugins.map((item) => [item.id, item]));
      const result: DeclaredGroupPlugin[] = [];
      for (const installation of pluginHost.installations.values()) {
        const manifest = installation.manifest;
        if (manifest.apiVersion < 19 || !('tools' in manifest)) continue;
        const declared = manifest.tools.filter(
          (tool) => tool.modes.includes('group') && !tool.panelId,
        );
        if (!declared.length) continue;
        const isConnector = isConnectorPluginManifest(manifest);
        const state = statuses.get(manifest.id);
        let status: DeclaredGroupPlugin['status'] = 'available';
        let identity: DeclaredGroupPlugin['identity'];
        if (!state || state.status === 'disabled') {
          status = 'not-installed-or-disabled';
        } else if (state.status === 'pending-restart') {
          status = 'pending-restart';
        } else if (state.status === 'failed') {
          status = 'load-failed';
        } else if (isConnector) {
          const connector = connectors.get(manifest.id);
          const view = connector?.view();
          if (!connector || !view) {
            status = 'load-failed';
          } else if (view.connection?.status === 'reauthorization_required') {
            status = 'reauthorization-required';
          } else if (!view.connection || view.connection.status !== 'connected') {
            status = 'not-connected';
          } else {
            const grantIdentity = connector.currentGrantIdentity();
            if (!view.plugin.allowed || !grantIdentity) status = 'ordinary-grant-required';
            else identity = grantIdentity;
          }
        } else if (
          installation.installationId &&
          pluginHost.records.get(manifest.id)?.digest === installation.digest
        ) {
          identity = {
            installationId: installation.installationId,
            digest: installation.digest,
            connectionId: null,
            generation: null,
            grantVersion: null,
          };
        } else {
          status = 'load-failed';
        }
        result.push({
          pluginId: manifest.id,
          pluginName: manifest.name,
          isConnector,
          status,
          ...(identity ? { identity } : {}),
          tools: declared.map((tool) => ({
            id: tool.id,
            toolName: pluginToolName(manifest.id, tool.id),
            title: tool.name,
            ...('groupNote' in tool && typeof tool.groupNote === 'string' && tool.groupNote
              ? { groupNote: tool.groupNote }
              : {}),
          })),
        });
      }
      return result;
    },
    bindConnectionRun: (pluginId, runId, sessionId) =>
      connectorFor(pluginId).bindRun(runId, sessionId),
    changed: (roomId) => options.onTeamGroupChanged?.({ roomId, pluginTools: true }),
  });
  const connections = {
    requestForPlugin: (input: ConnectionRequest) =>
      connectorFor(input.pluginId).requestForPlugin(input),
    initialize: () => Promise.all(allConnectors.map((connector) => connector.initialize())),
    dispose: () => Promise.all(allConnectors.map((connector) => connector.dispose())),
    bindRun: (id: string, sessionId: string) =>
      Promise.all(allConnectors.map((connector) => connector.bindRun(id, sessionId))),
    finishRun: (id: string) =>
      Promise.all(allConnectors.map((connector) => connector.finishRun(id))),
  };
  pluginHost.onDisable((id) => {
    void connectors
      .get(id)
      ?.revokePlugin()
      .catch(() => {});
  });
  const search = createSearchService({
    host: pluginHost,
    store: database.store,
    resolveCredential: options.resolveSearchCredential ?? (async () => null),
    http: createSearchHttp,
  });
  const pluginMarket = createPluginMarketService({
    plugins,
    hostVersion: options.appVersion ?? '0.1.0',
    source: marketSource,
  });
  const skills = createSkillService({
    plugins: () => plugins.resources(),
    store: database.store,
    officialDirectory: join(options.entryDirectory, 'skill-resources'),
    userDirectory: join(options.dataDirectory, 'skills'),
    resources: skillResources,
    resourceWorkspaceRoots: (runId) => runtimeSkills.get(runId)?.roots,
  });
  const teamSkills = createTeamSkillService({ skills, store: database.store });
  const teamSkillTool = createTeamSkillTool(teamSkills.reader);
  const teamGithubSkills = createTeamGithubSkills({
    skills,
    store: database.store,
    dataDirectory: options.dataDirectory,
    changed: (characterId) =>
      options.onChatEvent({
        type: 'team-skills-changed',
        sessionId: teamDirectSessionId(characterId),
        characterId,
      }),
  });
  const speech = createSpeechService({
    characterForSession: async (sessionId) =>
      (await database.store.getConversationCharacter(sessionId)).character.characterId,
    characterExists: async (characterId) =>
      Boolean(await database.store.getCharacterRevision({ characterId })),
    store: database.store,
    dataDirectory: options.dataDirectory,
    provider: createMiniMaxProvider(),
    readMimoReference: readMimoReferenceAudio,
    host: pluginHost,
    // 游戏中心发起的朗读由游戏中心认领，其余照旧发给主窗口。
    emit: (event) => {
      if (companion?.routeSpeechEvent(event) || gameCenter.routeSpeechEvent(event)) return;
      options.onSpeechEvent?.(event);
    },
    resolveCredential: (ciphertext, binding) =>
      options.resolveSpeechCredential?.({
        providerId: MINIMAX_PROVIDER_ID,
        endpoint: MINIMAX_ENDPOINT,
        ciphertext,
        ...binding,
      }) ?? Promise.resolve(null),
  });
  const usage = createUsageStatsService({
    store: database.store,
    installedPlugins: () =>
      plugins.settings().plugins.map(({ id, name, iconUrl, tools }) => ({
        id,
        name,
        iconUrl: iconUrl ?? tools?.[0]?.iconUrl,
      })),
  });
  const fileChanges = createFileChangeRecorder(database.store);
  const fileMutations = createFileMutationStore();
  const fileChangeRewinds = createFileChangeRewindService({
    paths: createWorkspacePaths(),
    store: database.store,
    files: fileMutations,
    recorder: fileChanges,
  });
  const ready = database.ready
    .then(() => browsers.initialize())
    .then(() => userTerminals.initialize())
    .then(() => characterLibrary.initialize())
    .then(() => database.store.maintainFileChanges())
    .then(() => fileChanges.reconcile())
    .then(() => workspaces.initialize())
    .then(() => images.initialize())
    .then(() => imageOutput.initialize())
    .then(() => attachments.initialize())
    .then(() => database.store.recoverImageUploads())
    .then(() => cleanup.start())
    .then(() => commands.initialize())
    .then(() => skillResources.cleanup().catch(() => {}))
    .then(() => townEvents.recover())
    // 先核对剧本库（清理中断的安装、标出损坏的包），再恢复对局。
    .then(() => scriptLibrary.reconcile().catch(() => console.warn('[LimeA] 剧本库核对失败')))
    .then(() => gameCenter.recover().catch(() => console.warn('[LimeA] 游戏对局恢复失败')))
    .then(() => plugins.initialize())
    .then(() => connections.initialize())
    .then(() => search.initialize())
    .then(() => speech.initialize())
    .then(() => skills.initialize())
    .then(() => automations.initialize())
    .then(() => database.store.recoverKnowledge({ now: Date.now() }))
    .then(() => memory.start())
    .then(() => moments.start());
  void ready.then(() => sandbox.prepare()).catch(() => {});
  // 定时任务服务要在 runs 之前创建：内置工具表需要立即拿到它的依赖面。
  // 派发用的 startRun 闭包引用后面才定义的 chat，调用发生在初始化之后。
  const automations = createAutomationService({
    store: database.store,
    wakeTeam: (id) => sessionInputsRef.current!.wake(teamDirectSessionId(id)),
    wakeGroup: (roomId) => teamGroup.wakeScheduled(roomId),
    onGroupScheduleChanged: (roomId) => teamGroup.onScheduleChanged(roomId),
    startRun: (input, connection, profile, projectBinding) =>
      chat.startRun(input, connection, profile, {
        origin: 'automation',
        ...(projectBinding ? { projectBinding } : {}),
      }),
    resolveModelConnection: options.resolveModelConnection ?? (async () => null),
    onError: (error) => console.error('[LimeA] 定时任务调度失败', error),
  });
  const automationTool = createAutomationTool({
    automations,
    teamActor: (id) => database.store.teamAutomationActor(id),
    resolveSession: async (sessionId) => {
      const session = await database.store.getSession(sessionId);
      return session
        ? {
            workspaceId: session.workspaceId ?? null,
            permissionMode: session.permissionMode ?? null,
            ...(session.workspaceRoot && session.projectRevision != null
              ? {
                  projectBinding: {
                    root: session.workspaceRoot,
                    revision: session.projectRevision,
                  },
                }
              : {}),
          }
        : null;
    },
  });
  const modelPreferences = createModelPreferencesStore(
    join(options.dataDirectory, 'model-preferences.json'),
  );
  const modelAssistance = createModelAssistanceStore(
    join(options.dataDirectory, 'model-assistance.json'),
  );
  const autoSessionTitle = createAutoSessionTitleService({
    snapshot: modelAssistance.snapshot,
    commitIfCurrent: modelAssistance.commitIfCurrent,
    async resolveModel(selection) {
      const selected = await options.resolveModelConnection?.(selection);
      if (!selected) return null;
      return createModelDriver({ ...selected.connection, nativeWebSearch: false }, 'off', {
        fetch: options.modelFetch,
      });
    },
    store: database.store,
    changed: (sessionId, conversationMode) =>
      options.onChatEvent({ type: 'session-title-changed', sessionId, conversationMode }),
  });
  const nextMessageSuggestions = createNextMessageSuggestions({
    store: database.store,
    readMemory: database.store.getMemorySnapshot,
    snapshot: modelAssistance.snapshot,
    async resolveModel(selection) {
      const selected = await options.resolveModelConnection?.(selection);
      return selected
        ? createNextMessageSuggestionModel(selected.connection, options.modelFetch)
        : null;
    },
    saveAttempt: createNextMessageSuggestionAttemptStore(options.dataDirectory),
    invalidate: (request) =>
      options.onChatEvent({ type: 'next-message-suggestion-invalidated', ...request }),
  });
  const messageImages = createMessageImageService(database.store, {
    previews: fileSystem,
    paths: createWorkspacePaths(),
  });
  const memory = createMemoryService({
    store: database.store,
    resolveConnection: async (selection) =>
      (await options.resolveModelConnection?.(selection))?.connection ?? null,
    createModel: (connection) =>
      createModelDriver({ ...connection, nativeWebSearch: false }, undefined, {
        fetch: options.modelFetch,
      }),
    onError: (code) => console.warn('[LimeA] 记忆整理状态', code),
  });
  const moments = createMomentsService({
    store: database.store,
    currentModel: async () => {
      const current = await options.resolveModelConnection?.();
      if (!current) return null;
      const model = await createModelDriver(
        { ...current.connection, nativeWebSearch: false },
        undefined,
        {
          fetch: options.modelFetch,
        },
      );
      return {
        model,
        replyLanguage: current.userProfile.replyLanguage,
        nickname: current.userProfile.nickname,
      };
    },
    onError: () => console.warn('[LimeA] 朋友圈调度暂不可用'),
  });
  const memoryWrite = createMemoryWriteTools(database.store);
  const prepareMemoryContext = createMemoryContext({
    store: database.store,
    plugins: pluginHost.memory,
    onReceipt: (receipt) => memory.noteProjection(receipt.omitted),
  });
  const imageAnnotations = createImageAnnotationService(database.store, {
    getMessage: (messageId) => database.store.getMessage(messageId),
    getSession: (sessionId) => database.store.getSession(sessionId),
    getSavedMessageImage: (input) => database.store.getSavedMessageImage(input),
    readCurrent: (input) => messageImages.get(input),
    resolveModel: async () => {
      // 未配置模型 / 主进程无应答时只影响「能不能写路径」，不能挡住插入清单；
      // 宿主回调最长会等 10 秒，这里给插入单独设上限，避免点一次卡住整个面板。
      let timer: ReturnType<typeof setTimeout> | undefined;
      const context = await Promise.race([
        options.resolveModelConnection?.().catch(() => null) ?? Promise.resolve(null),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 3000);
        }),
      ]);
      clearTimeout(timer);
      if (!context) return null;
      try {
        return await resolveCallCapabilities(context.connection);
      } catch (error) {
        console.warn('[LimeA] 插入核对无法解析模型能力，按不可读图处理', error);
        return null;
      }
    },
  });
  const mcp = createMcpService({
    store: database.store,
    client: createMcpClient,
    host: options.mcpHost ?? (async () => ({ ok: false, code: 'mcp-vault-unavailable' })),
    approve: permissions.authorizeMcp,
  });
  const agents = createAgentService({
    store: database.store,
    cancelRun: (id) => runs.cancel(id),
    onFailure: options.onFailure,
  });
  const writeGate = createAgentWriteGate();
  // 运行终态与引导投递都会改变队列；界面收到通知后重读快照，不依赖定时器。
  const inputsChanged = (sessionId: string) =>
    options.onChatEvent({ type: 'session-inputs-changed', sessionId });
  // 运行内核先于队列服务创建；完成事件经引用转交，避免循环依赖。
  const sessionInputsRef: { current?: SessionInputService } = {};
  const teamWork = createTeamWorkService({
    store: database.store,
    resolveModel: options.resolveModelConnection ?? (async () => null),
    startExternalWork: (task) => chat.startExternalTeamWorkRun(task),
    startWork: (taskId, input, model, projectBinding) =>
      chat.startRun(input, model.connection, model.userProfile, {
        teamWorkTaskId: taskId,
        ...(projectBinding ? { projectBinding } : {}),
      }),
    changed: inputsChanged,
    wake: (sessionId) => void sessionInputsRef.current?.wake(sessionId),
  });
  function reportTeamWorkError(error: unknown) {
    console.warn('[LimeA] 团队交办待核对', error);
  }
  async function reconcileTeamWork() {
    const runIds = await database.store.invalidTeamWorkWaits();
    for (const runId of runIds) runs.cancel(runId);
    await teamWork.deliverNotices();
  }
  function notifyTeamDelivery(letter: { senderId: string; recipientId: string }) {
    void sessionInputsRef.current?.wake(teamDirectSessionId(letter.recipientId));
    options.onChatEvent({
      type: 'team-letter-delivered',
      sessionId: teamDirectSessionId(letter.senderId),
      senderId: letter.senderId,
      recipientId: letter.recipientId,
    });
  }
  async function deliverTeamReplies(sessionId?: string) {
    const receipts = await database.store.queueTeamReplies(sessionId);
    for (const receipt of receipts) notifyTeamDelivery(receipt);
  }
  function reportTeamGroupError(error: unknown) {
    console.warn('[LimeA] 部门群聊待核对', error);
  }
  function stripPluginToolPrefix(tool: string) {
    return tool.replace(/^plugin_[a-f0-9]+_/i, '');
  }
  function groupToolDisplayMap() {
    const map = new Map<string, { title: string; shortTitle: string }>();
    for (const { manifest } of plugins.resources()) {
      if (!('tools' in manifest)) continue;
      for (const tool of manifest.tools) {
        map.set(pluginToolName(manifest.id, tool.id), {
          title: `${manifest.name} · ${tool.name}`,
          shortTitle: tool.name,
        });
      }
    }
    return map;
  }
  function formatGroupTool(
    map: Map<string, { title: string; shortTitle: string }>,
    item: { tool?: string; title?: string },
  ): { title: string; shortTitle?: string } {
    const resolved = item.tool ? map.get(item.tool) : undefined;
    if (resolved) return resolved;
    const stripped = item.tool ? stripPluginToolPrefix(item.tool) : '';
    return {
      title: item.title?.trim() || stripped,
      ...(stripped ? { shortTitle: stripped } : {}),
    };
  }
  function projectTeamGroupClaim(claim: TeamGroupClaim): TeamGroupClaim {
    const map = groupToolDisplayMap();
    const projectFact = (fact: TeamGroupToolFact): TeamGroupToolFact => {
      const { title, shortTitle } = formatGroupTool(map, fact);
      return {
        memberId: fact.memberId,
        speaker: fact.speaker,
        tool: shortTitle ?? title,
        title,
        ...(shortTitle ? { shortTitle } : {}),
        status: fact.status,
        count: fact.count,
      };
    };
    const projectContextTool = (item: TeamGroupContextTool): TeamGroupContextTool => {
      const { title, shortTitle } = formatGroupTool(map, item);
      return {
        tool: shortTitle ?? title,
        title,
        ...(shortTitle ? { shortTitle } : {}),
        status: item.status,
        count: item.count,
      };
    };
    return {
      ...claim,
      ...(claim.earlierTools
        ? {
            earlierTools: {
              omitted: claim.earlierTools.omitted,
              facts: claim.earlierTools.facts.map(projectFact),
            },
          }
        : {}),
      ...(claim.previousAttemptTools
        ? {
            previousAttemptTools: {
              omitted: claim.previousAttemptTools.omitted,
              facts: claim.previousAttemptTools.facts.map(projectFact),
            },
          }
        : {}),
      context: claim.context.map((line) =>
        line.tools ? { ...line, tools: line.tools.map(projectContextTool) } : line,
      ),
      ...(claim.reference?.tools
        ? {
            reference: {
              ...claim.reference,
              tools: claim.reference.tools.map(projectContextTool),
            },
          }
        : {}),
    };
  }
  const teamGroup = createTeamGroupService({
    store: database.store,
    ready,
    route: (input, signal) =>
      routeTeamGroup(input, signal, async () => {
        const current = await options.resolveModelConnection?.();
        signal.throwIfAborted();
        if (!current) return null;
        return createModelDriver({ ...current.connection, nativeWebSearch: false }, 'off', {
          fetch: options.modelFetch,
        });
      }),
    resolveModel: async (characterId) =>
      (await options.resolveModelConnection?.(undefined, characterId)) ?? null,
    start: (claim, model) =>
      chat.startTeamGroupRun(projectTeamGroupClaim(claim), model.connection, model.userProfile),
    cancel: (runId) => {
      runs.cancel(runId);
    },
    changed: (change) => options.onTeamGroupChanged?.(change),
    onError: reportTeamGroupError,
    createToolTitleFormatter: () => {
      const map = groupToolDisplayMap();
      return (item) => formatGroupTool(map, item).title;
    },
  });
  const groupScheduleTool = createGroupScheduleTool(automations.createGroupSchedule);
  const computer = computerService(
    options.computerHost ??
      (async () => {
        throw Error('电脑控制不可用');
      }),
    database.store,
    async (sessionId) => (await database.store.getSession(sessionId))?.permissionMode ?? null,
  );
  const authorizeTool: NonNullable<
    NonNullable<Parameters<typeof createRunController>[0]['tools']>['authorize']
  > = async (run, record, signal, pending, definition) => {
    const offer = computer.offer(run.runId);
    if (offer && definition === offer.definition && record.name === 'ComputerControl')
      return { workspaceRoot: '', signal };
    if (computer.definitions(run.runId)?.some((d) => d === definition && d.name === record.name))
      return { workspaceRoot: '', signal };
    plugins.tools.assertRunAccess(record.name, {
      runId: run.runId,
      sessionId: run.sessionId,
      mode: run.conversationMode ?? 'work',
    });
    if (isTeamOnboardingInput(run.inputMessageId)) {
      if (!teamCanCall(run.requestKey, run.inputMessageId, record.name))
        throw new FileReadError('team-tools-unavailable');
      return { workspaceRoot: '', signal };
    }
    if (isTeamGroupSessionId(run.sessionId)) {
      if (record.name === 'GroupSchedule') return { workspaceRoot: '', signal };
      return teamGroupPluginTools.authorize(run, record, signal, pending, definition);
    }
    if (record.name === 'GroupSchedule') throw new FileReadError('team-group-tools-unavailable');
    const teamDirect = isTeamDirectSession(run.sessionId);
    if (
      teamDirect &&
      !teamCanCallAfterRead(record.name) &&
      (await database.store.hasTeamReadResult(run.runId))
    )
      throw new FileReadError('team-tools-unavailable');
    if (isMemoryWriteTool(record.name)) {
      if ((await database.store.getMemoryWriteTool(run.runId)) !== record.name)
        throw new FileReadError('memory-write-not-authorized');
      return { workspaceRoot: '', signal };
    }
    if (teamDirect) {
      if (isPluginToolName(record.name))
        return teamPluginTools.authorize(run, record, signal, pending, definition);
      if (
        teamCanCall(run.requestKey, run.inputMessageId, record.name) &&
        (!isTeamSkillTool(record.name) || (await database.store.getTeamSkillRun(run.runId))) &&
        (!isTeamWorkQuestion(run.inputMessageId) ||
          (await database.store.getTeamWorkNotice(run.inputMessageId, run.sessionId)))
      ) {
        if (isTeamLocalReadTool(record.name))
          return teamRead.authorization(run, record, signal, pending);
        if (isTeamWebTool(record.name))
          return permissions.authorize(run, record, signal, pending, definition);
        return { workspaceRoot: '', signal };
      }
      throw new FileReadError('team-tools-unavailable');
    }
    if (
      record.name === 'ListTeamMembers' ||
      record.name === 'ListSkills' ||
      record.name === 'InstallSkill' ||
      record.name === 'TeamMessage' ||
      isTeamWorkTool(record.name)
    )
      throw new FileReadError('team-tools-unavailable');
    await rejectSideChatTools(database.store, run.sessionId);
    await agents.checkPermission(run);
    if (isMcpToolName(record.name)) return mcp.authorize(run, record, signal, pending, definition);
    if (isConnectionWriteTool(record.name))
      return permissions.authorizeConnectionWrite(run, record, signal, pending);
    if (plugins.tools.requiresWriteApproval(record.name)) {
      plugins.tools.validateInput(record.name, record.input);
      return permissions.authorizePluginWrite(run, record, signal, pending);
    }
    if (isPluginToolName(record.name)) {
      // 只读与本地存储写入也要留策略快照，但不阻断执行；写工具在上面的分支已强制授权。
      await permissions.capturePluginPolicy(run, record);
      return { workspaceRoot: run.workspaceRoot ?? '', signal };
    }
    if (isAgentTool(record.name)) return { workspaceRoot: run.workspaceRoot ?? '', signal };
    if (record.name === 'GenerateImage') {
      const config = await generation.settings();
      if (!config.enabled || config.revision !== definition.generationAuthorization?.revision)
        throw new FileReadError('image-config-changed');
      return permissions.authorize(run, record, signal, pending, definition);
    }
    return permissions.authorize(run, record, signal, pending);
  };
  const runs = createRunController({
    prepareModelContext: prepareMemoryContext,
    onModelContextPrepared: (run, stepId, receipt) =>
      memoryWrite.acceptContext(run.runId, stepId, receipt),
    coordination: coordinateSessionInputs(
      database.store,
      coordinateCommands(database.store, commands, agents.coordination),
      inputsChanged,
    ),
    store: {
      ...database.store,
      async saveOutput(input) {
        const saved = await database.store.saveOutput(input);
        if (!isTeamGroupSessionId(saved.sessionId)) messageImages.schedule(saved.messageId);
        return saved;
      },
      async finishRun(input) {
        const run = await database.store.finishRun(input);
        if (!isTeamGroupSessionId(run.sessionId)) {
          memory.wake();
          messageImages.schedule(run.outputMessageId);
        }
        return run;
      },
    },
    attempts: database.store,
    readModelPreferences: modelPreferences.get,
    ...(diagnose ? { onDiagnostic: diagnose } : {}),
    emit: (event) => {
      if (event.type === 'run-unconfirmed') teamGroup.pause();
      if (event.type === 'run-finished' || event.type === 'run-unconfirmed')
        nextMessageSuggestions.finish(
          event.runId,
          event.type === 'run-finished' && event.status === 'completed',
        );
      if (isTeamGroupSessionId(event.sessionId)) {
        teamGroup.onRunEvent(event);
        if (event.type === 'run-finished') cleanup.schedule();
        return;
      }
      stream.apply(event);
      if (event.type === 'run-unconfirmed') workSessionAttentionChanged();
      if (event.type === 'run-unconfirmed' && isTeamDirectSession(event.sessionId)) {
        const { type, sessionId, runId, messageId, errorCode } = event;
        options.onChatEvent({ type, sessionId, runId, messageId, errorCode });
      }
      if (event.type === 'run-finished') {
        // 即使成员私聊没有打开，侧栏也需要从数据库更新最后一条回复。
        if (isTeamDirectSession(event.sessionId)) {
          options.onChatEvent({
            type: 'run-finished',
            sessionId: event.sessionId,
            runId: event.runId,
            messageId: event.messageId,
            status: event.status,
          });
        }
        automations.onRunFinished(event);
        sessionInputsRef.current?.onRunFinished(event);
        void reconcileTeamWork().catch(reportTeamWorkError);
        if (options.onTeamDesktopReminder)
          void publishTeamDesktopReminder(event, database.store, options.onTeamDesktopReminder);
      }
      if (
        event.type === 'run-finished' ||
        (event.type === 'model-request-updated' && event.state.category !== null)
      )
        cleanup.schedule();
    },
    groupScheduleTool,
    groupPluginDefinitions: teamGroupPluginTools.project,
    finishGroupPlugins: async (run) => {
      await finishToolServices([
        async () => {
          await connections.finishRun(run.runId);
        },
        () =>
          plugins.tools.finished({
            runId: run.runId,
            sessionId: run.sessionId,
            mode: 'group',
          }),
      ]);
    },
    tools: {
      memoryWriteTool: (run) => database.store.getMemoryWriteTool(run.runId),
      definitions: [
        ...memoryWrite.definitions,
        listTeamMembersTool(database.store),
        teamSkills.listTool,
        teamSkills.installTool,
        teamMessageTool(database.store, notifyTeamDelivery),
        ...teamWork.tools,
        createTeamWorkAnswerTool(questions),
        ...createBuiltinTools({
          commands: {
            ...commands,
            async shell(input, scope) {
              const child = scope.runId
                ? await database.store.getAgentTask({ childRunId: scope.runId })
                : null;
              if (child) {
                const value = input as import('../../shared/contracts/commands.ts').ShellInput;
                if (value.run_in_background || value.completion_policy === 'detached')
                  throw new FileReadError('subagent-background-not-allowed');
                return commands.shell(
                  { ...value, run_in_background: false, foreground_wait_ms: 0 },
                  scope,
                );
              }
              return commands.shell(input, scope);
            },
          },
          searchResources: join(options.entryDirectory, 'search-resources'),
          webSearch: search,
          images: images.reader,
          skills,
          questions,
          fileChanges,
          fileMutations,
          todos: database.store,
          automationTool,
        }),
        ...agents.tools,
        ...createKnowledgeTools(knowledge),
        createContextArchiveTool(database.store),
        ...browsers.tools,
      ],
      teamWorkAskDefinition: createTeamWorkAskTool(questions),
      teamSkillDefinition: async (run) =>
        (await teamSkills.snapshot(run.runId)).length ? teamSkillTool : undefined,
      teamReadDefinitions: teamRead.definitions,
      teamReadResult: (run) => database.store.hasTeamReadResult(run.runId),
      async prepareSkillContext(run, input) {
        if (!primarySkillRuns.has(run.runId) || !run.workspaceRoot) return undefined;
        const scope = runtimeSkills.get(run.runId) ?? {
          roots: [run.workspaceRoot, ...(run.projectRoots ?? [])],
          prepared: new Map<string, PreparedSkillPreload>(),
        };
        runtimeSkills.set(run.runId, scope);
        return prepareExplicitSkills(skills, skillResources, run.runId, scope.prepared, input);
      },
      async skillToolCommitted(run, result, signal) {
        if (primarySkillRuns.has(run.runId) && result.directory)
          await skillResources.activate(run.runId, result.directory, signal);
      },
      store: database.store,
      readConnectionWriteStatus: (executionId) =>
        database.store.getConnectionWriteStatus(executionId),
      imageGenerationDefinition: generation.definition,
      computerDefinitions: computer.definitions,
      computerOffer: computer.offer,
      readToolEffectStatus: (executionId, source) =>
        source === 'computer-use'
          ? database.store.computerActionStatus(executionId)
          : source === 'team-message'
            ? database.store.teamLetterStatus(executionId)
            : source === 'team-work-dispatch'
              ? database.store.teamWorkEffectStatus(executionId)
              : source === 'image-generation'
                ? database.store.getImageDispatchStatus(executionId)
                : database.store.getMcpCallStatus(executionId),
      dynamicDefinitions: async (run) => {
        if (isTeamDirectSession(run.sessionId)) return teamPluginTools.project(run);
        const context = {
          runId: run.runId,
          sessionId: run.sessionId,
          mode: run.conversationMode ?? 'work',
        } as const;
        const actor = await townAccess.actor(context);
        return [
          ...mcp.definitions(run),
          ...applyConnectionToolPolicy(plugins.tools.definitions(context, actor)),
        ];
      },
      interactionPolicy: async (run) =>
        isTeamDirectSession(run.sessionId)
          ? null
          : plugins.tools.policy({
              runId: run.runId,
              sessionId: run.sessionId,
              mode: run.conversationMode ?? 'work',
            }),
      finished: (run) =>
        finishToolServices([
          () => computer.finish(run.runId),
          () => townAccess.finished(run.runId),
          async () => memoryWrite.finished(run.runId),
          () => {
            primarySkillRuns.delete(run.runId);
            runtimeSkills.delete(run.runId);
            skills.release(run.runId);
            return skillResources.release(run.runId);
          },
          () => teamSkills.release(run.runId),
          () => teamRead.release(run.runId),
          () => knowledge.finished(run),
          () => mcp.finished(run.runId),
          () => connections.finishRun(run.runId),
          () =>
            plugins.tools.finished({
              runId: run.runId,
              sessionId: run.sessionId,
              mode: run.conversationMode ?? 'work',
            }),
          () => browsers.finished(run),
          () => agents.finished(run),
        ]),
      acquireWrite: async (run, tool, signal) => {
        if (!['Write', 'Edit', 'shell'].includes(tool.name)) {
          await agents.checkPermission(run);
          return () => {};
        }
        await database.store.setAgentWriteWaiting({ runId: run.runId, waiting: true });
        let release: (() => void) | undefined;
        try {
          release = await writeGate.acquire(signal);
          await database.store.setAgentWriteWaiting({ runId: run.runId, waiting: false });
        } catch (error) {
          release?.();
          await database.store.setAgentWriteWaiting({ runId: run.runId, waiting: false });
          throw error;
        }
        try {
          await assertWorkspaceWriteAllowed({
            store: database.store,
            commands,
            toolName: tool.name,
            workspaceId: run.workspaceId,
            signal,
          });
          await agents.checkPermission(run);
          return release;
        } catch (error) {
          release();
          throw error;
        }
      },
      authorize: authorizeTool,
      modelContext: async (run, definitions) =>
        isTeamDirectSession(run.sessionId)
          ? !isTeamUserRun(run.requestKey)
            ? isTeamOnboardingInput(run.inputMessageId)
              ? [
                  deviceTimeNotice(),
                  onboardingContext(await database.store.listTeamMembers(run.sessionId)),
                ]
              : []
            : [
                deviceTimeNotice(),
                ...(await teamRead.context(run.runId, definitions)),
                ...(await teamMessageContext(
                  database.store,
                  run.sessionId,
                  !definitions.some((tool) => tool.name === 'ListTeamMembers'),
                )),
              ]
          : (await database.store.getSideChatParent(run.sessionId))
            ? []
            : [
                ...(await permissions.modelContext(run)),
                ...(modeAllowsTool(run.conversationMode ?? 'work', 'KnowledgeBase')
                  ? await knowledge.modelContext(run)
                  : []),
                ...(run.workspaceRoot &&
                modeAllowsTool(run.conversationMode ?? 'work', 'BrowserControl') &&
                agents.coordination.permits(run, 'BrowserControl')
                  ? await browsers.modelContext({ sessionId: run.sessionId, runId: run.runId })
                  : []),
              ],
      prepareModelMessages: images.prepareModelMessages,
      projectMessages: async (run, messages) =>
        isTeamDirectSession(run.sessionId)
          ? teamRead.project(
              run.runId,
              await projectTeamSkillResults(messages, (name) =>
                teamSkills.canReplay(run.runId, name),
              ),
            )
          : knowledgeContext.project(run.runId, messages),
      modelAttempt: (run, attemptId, messages) =>
        knowledgeContext.delivered(run.runId, attemptId, messages),
      release: permissions.release,
    },
  });
  let systemPromptsPromise: Promise<SystemPromptTexts> | undefined;
  const getSystemPrompts = (): Promise<SystemPromptTexts> =>
    (systemPromptsPromise ??= loadSystemPrompts(options.entryDirectory));
  // 子代理会话由主代理调度，侧聊会话只经侧聊服务运行；两者都不接受直接运行或分支。
  const isInternalSession = async (id: string) =>
    isTeamDirectSession(id) ||
    isTeamGroupSessionId(id) ||
    Boolean(
      (await database.store.getAgentTask({ childSessionId: id })) ??
      (await database.store.getSideChatParent(id)),
    );
  const chat = createChatService({
    externalWork,
    prepareAutoTitle: autoSessionTitle.prepare,
    onSuggestionRunAdmitted: nextMessageSuggestions.admit,
    loadProjectInstructions: (root, signal) =>
      loadProjectInstructions(root, signal, (reason) =>
        diagnose?.('run.project-instructions-skipped', { reason }),
      ),
    checkAttachmentImages: images.checkAttachmentImages,
    previewRetainedAttachmentImages: images.previewRetainedAttachmentImages,
    measureHistory: database.store.measureContextArchiveHistory,
    contextArchive: {
      ...contextArchive,
      getHead: database.store.getContextArchiveHead,
    },
    contextCompactionProgress: database.store,
    projectToolHistory: knowledgeContext.project,
    conversations: database.store,
    isInternalSession,
    canStartTeamGroupReply: database.store.canStartTeamGroupReply,
    // 分支运行的观察仍记在最初来源运行上，按来源运行读取，分支历史与分叉时一致。
    runtimeHistory: async (branchRunId) => {
      const runId = (await database.store.getBranchSourceRun(branchRunId)) ?? branchRunId;
      return [
        ...(await agents.history(runId)),
        ...(await database.store.commandResultHistory(runId)).map((o) => ({
          beforePartOrdinal: o.beforePartOrdinal,
          message: { role: 'user' as const, content: o.text },
        })),
        // 同一位置与轮内投递顺序一致：子代理、命令观察在前，用户引导在后。
        ...(await database.store.sessionSteerHistory(runId)).map((o) => ({
          beforePartOrdinal: o.beforePartOrdinal,
          message: { role: 'user' as const, content: o.content },
        })),
      ];
    },
    computerState: (id) =>
      computer.has(id) ? 'active' : computer.offer(id)?.denied() ? 'denied' : undefined,
    offerComputer: (run, content, route, vision) => {
      if (
        process.platform === 'win32' &&
        process.arch === 'x64' &&
        options.computerHost &&
        !isTeamDirectSession(run.sessionId) &&
        !isTeamGroupSessionId(run.sessionId)
      ) {
        computer.admit(run, content, route, vision);
        return !!computer.offer(run.runId);
      }
      return false;
    },
    onRunAdmitted: async (run, connection, profile, internal, directUserSend, desktop) => {
      if (desktop) {
        if (
          !directUserSend ||
          internal ||
          isTeamDirectSession(run.sessionId) ||
          isTeamGroupSessionId(run.sessionId)
        )
          throw Error('无效电脑任务');
        if (!desktop.route) throw Error('电脑控制未绑定模型');
        // 绑定后继续普通准入。后续任一步失败时，运行收尾会结束电脑授权。
        await computer.bind(run, desktop.ticket, desktop.route, desktop.vision, desktop.signal);
      }
      const admitUserTools = () => {
        if (directUserSend && !internal && !isTeamDirectSession(run.sessionId))
          plugins.tools.admitUserRun({
            runId: run.runId,
            sessionId: run.sessionId,
            mode: run.conversationMode ?? 'work',
          });
      };
      if (isTeamGroupSessionId(run.sessionId)) return;
      await connections.bindRun(run.runId, run.sessionId);
      if (internal?.teamDirect && !isTeamUserRun(run.requestKey)) {
        options.onChatEvent({
          type: 'team-notice-started',
          sessionId: run.sessionId,
          runId: run.runId,
        });
      } else if (internal?.teamDirect || internal?.teamWorkTaskId) {
        // Office status also changes when that member's chat is not subscribed.
        options.onChatEvent({
          type: 'team-office-activity-changed',
          sessionId: run.sessionId,
        });
      }
      if (internal?.agentTask) {
        await agents.bind(internal.agentTask, run);
        return;
      }
      if (internal?.origin || internal?.sideChat || run.conversationMode !== 'work')
        return admitUserTools();
      await mcp.prepare(run);
      const childConnections = new Map<string, typeof connection>();
      agents.registerParent(
        run,
        async (task) => {
          const selected = childConnections.get(task.taskId);
          childConnections.delete(task.taskId);
          if (!selected) throw new Error('subagent-model-unavailable');
          const root = await database.store.getSession(task.rootSessionId);
          if (!root) throw new FileReadError('subagent-parent-inactive');
          const rank = { request: 0, auto: 1, full: 2 };
          const ceiling = run.permissionMode ?? 'request';
          const current = root.permissionMode ?? 'request';
          const permissionMode = rank[current] < rank[ceiling] ? current : ceiling;
          // A reused child session must not retain the preceding task's permission setting.
          await database.store.setPermission({
            sessionId: task.childSessionId,
            mode: permissionMode,
          });
          const result = await chat.startRun(
            {
              sessionId: task.childSessionId,
              requestKey: task.taskId,
              conversationMode: 'work',
              ...(run.workspaceId ? { workspaceId: run.workspaceId } : {}),
              permissionMode,
              ...(task.preset.reasoningLevel ? { reasoningLevel: task.preset.reasoningLevel } : {}),
              content: `[Delegated task; no further delegation. Stay within the assigned scope. Shell is foreground-only. Investigate with available tools and complete work that does not depend on missing information. Do not ask the user questions or manage shared todos; the parent agent owns user communication and the shared plan. If essential information or a decision is missing, report completed work and blockers to the parent in your final response; do not invent requirements or wait for a direct user reply. Report conclusions, evidence, changed files, verification and unresolved issues. Parent task instructions are not new permission grants.]\n${task.preset.instructions}\n\n${task.task}`,
            },
            {
              ...selected,
              nativeWebSearch:
                task.preset.tools.includes('WebSearch') && Boolean(selected.nativeWebSearch),
            },
            profile,
            {
              agentTask: task,
              ...(root.workspaceRoot && root.projectRevision != null
                ? { projectBinding: { root: root.workspaceRoot, revision: root.projectRevision } }
                : {}),
            },
          );
          return result.run;
        },
        async (task) => {
          const context = task.preset.modelId
            ? await options.resolveModelConnection?.(JSON.parse(task.preset.modelId))
            : { connection, userProfile: profile };
          if (!context) throw new FileReadError('subagent-model-unavailable');
          const { resolveEffectiveModelInfo } =
            await import('../../integrations/models/effective-model.ts');
          const effective = resolveEffectiveModelInfo(context.connection);
          const controls = getModelReasoningControls(
            effective.catalogReasoning,
            context.connection.protocol ?? 'chat-completions',
            context.connection.reasoningOverride,
            context.connection.baseURL,
          );
          const level = task.preset.reasoningLevel ?? getDefaultReasoningLevel(controls) ?? null;
          if (level && !controls.levels.includes(level))
            throw new FileReadError('subagent-reasoning-unavailable');
          childConnections.set(task.taskId, structuredClone(context.connection));
          return {
            ...task,
            modelId: context.connection.offeringId,
            preset: { ...task.preset, reasoningLevel: level },
          };
        },
        (task) => {
          childConnections.delete(task.taskId);
        },
      );
      admitUserTools();
    },
    runs,
    commands,
    characterSnapshots: true,
    // 轮中切换在 step 边界生效：现读主进程模型连接与会话思考档位，无变化则复用 Driver。
    ...(options.resolveModelConnection
      ? {
          resolveStepModel: async (sessionId: string) => {
            // 步边界解析超时即回退上一步 Driver（连接不变语义），不阻塞模型调用：
            // 复用的宿主通道超时是自动化量级（10 秒），聊天步骤等不了那么久。
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
              const context = await Promise.race([
                options.resolveModelConnection!(),
                new Promise<null>((resolve) => {
                  timer = setTimeout(() => resolve(null), 3000);
                }),
              ]);
              if (!context) return null;
              const session = await database.store.getSession(sessionId);
              return {
                connection: context.connection,
                ...(session?.reasoningLevel ? { reasoningLevel: session.reasoningLevel } : {}),
              };
            } finally {
              clearTimeout(timer);
            }
          },
        }
      : {}),
    createModelDriver: async (
      connection,
      reasoningLevel,
      userProfile,
      shellSnapshot,
      runId,
      admittedSearchPlan,
      conversationMode,
      variant,
      groupScheduleContext,
      groupPluginTools,
      groupTextOnlyRetry,
    ) => {
      const teamReply = variant === 'team-direct';
      const skillSnapshotForRun = async () => {
        if (teamReply) return runId ? teamSkills.snapshot(runId) : [];
        if (variant && variant !== 'team-dispatched-work' && variant !== 'computer') return [];
        if (!modeAllowsTool(conversationMode ?? 'work', 'Skill')) return [];
        const child = runId ? await database.store.getAgentTask({ childRunId: runId }) : null;
        if (child && !child.preset.tools.includes('Skill')) return [];
        const snapshot = await skills.snapshot(runId, {
          excludeUiOnly: Boolean(child || variant === 'team-dispatched-work'),
        });
        if (runId && !child && (!variant || variant === 'computer')) primarySkillRuns.add(runId);
        return snapshot;
      };
      const [skillSnapshot, systemPrompts, character] = await Promise.all([
        skillSnapshotForRun(),
        getSystemPrompts(),
        runId ? database.store.getRunCharacter(runId) : undefined,
      ]);
      const teamAssistant =
        teamReply &&
        !!character &&
        (character.characterId === BLANK_CHARACTER_ID ||
          character.characterId === (await database.store.getTeamAssistantMemberId()));
      const characterId = character?.characterId;
      const townContext =
        runId &&
        conversationMode === 'chat' &&
        !variant &&
        characterId &&
        characterId !== BLANK_CHARACTER_ID &&
        townInstallation()
          ? async () => {
              const run = await database.store.getRun(runId).catch(() => null);
              if (!run || run.status !== 'running') return undefined;
              return townAccess.prompt(
                { runId, sessionId: run.sessionId, mode: 'chat' },
                characterId,
              );
            }
          : undefined;
      const driver = await createModelDriver(
        connection,
        reasoningLevel,
        {
          fetch: options.modelFetch,
          imageFiles,
          systemPrompts,
          teamAssistant,
          ...(townContext ? { townContext } : {}),
          ...(groupScheduleContext ? { groupScheduleContext, groupScheduleTool } : {}),
          ...(groupPluginTools?.length ? { groupPluginTools } : {}),
          ...(groupTextOnlyRetry ? { groupTextOnlyRetry } : {}),
          ...(options.readProcessDensity ? { readProcessDensity: options.readProcessDensity } : {}),
          readModelPreferences: modelPreferences.get,
          ...(teamReply && runId
            ? {
                projectTeamHistory: async (messages) =>
                  teamRead.project(
                    runId,
                    await projectTeamSkillResults(messages, (name) =>
                      teamSkills.canReplay(runId, name),
                    ),
                  ),
              }
            : {}),
          ...(diagnose && variant !== 'computer'
            ? {
                onDiagnostic: createModelDiagnosticLogger([connection.apiKey], {
                  driverId: randomUUID(),
                  ...(runId ? { runId } : {}),
                  model: connection.offeringId,
                  protocol: connection.protocol,
                }),
              }
            : {}),
        },
        userProfile,
        shellSnapshot,
        variant === 'team-group' ? undefined : (admittedSearchPlan ?? search.externalPlan()),
        character,
        skillSnapshot,
        conversationMode,
        variant,
      );
      const offer = runId && !variant ? computer.offer(runId) : undefined;
      if (offer) return offer.wrap(driver);
      return variant === 'computer' && runId
        ? computer.wrap(runId, driver, async () => {
            const context = await options.resolveModelConnection?.();
            if (!context || !sameConnection(context.connection, connection))
              throw Error('模型已变更，请重新授权');
          })
        : driver;
    },
    workspaces,
    stream,
  });
  const sideChat = createSideChatService({
    conversations: database.store,
    isInternalSession,
    startRun: chat.startRun,
  });
  const sessionInputs = (sessionInputsRef.current = createSessionInputService({
    store: {
      ...database.store,
      async nextSessionInput(input) {
        const candidate = await database.store.nextSessionInput(input);
        // 包括刚清理失效来信、收件轮已结束、以及原发件人队列腾出空间。
        if (isTeamDirectSession(input.sessionId)) {
          await deliverTeamReplies(input.sessionId);
          await teamWork.deliverNotices();
        }
        return candidate;
      },
    },
    isInternalSession,
    startQueuedRun: chat.startQueuedRun,
    cancelRun: chat.cancelRun,
    resolveModelConnection: async (selection, teamCharacterId) =>
      (await options.resolveModelConnection?.(selection, teamCharacterId)) ?? null,
    changed: inputsChanged,
  }));
  const wakeTeamNotices = createTeamNoticeWake(sessionInputs.wake);
  async function resumeTeamNotices(reason: 'startup' | 'model-available') {
    if (reason === 'model-available') sessionInputs.onModelChange();
    await deliverTeamReplies();
    await reconcileTeamWork();
    await teamWork.recover();
    const sessions = await database.store.resumeTeamNoticeQueues(reason);
    await wakeTeamNotices(sessions);
  }
  void ready
    .then(() => resumeTeamNotices('startup'))
    .catch(() => console.warn('[LimeA] 成员留言待恢复'));
  void teamGroup.recover().catch(reportTeamGroupError);
  const conversationCommands = createConversationCommandService({
    conversations: database.store,
    chat,
  });
  return {
    computer,
    computerPending: database.store.pendingComputerAction,
    computerResolve: database.store.resolveComputerAction,
    async listWorkSessionAttention(): Promise<WorkSessionAttention[]> {
      const records = await database.store.listWorkSessionAttention();
      const sessions = new Map<string, WorkSessionAttention>();
      for (const { sessionId, runId, kind } of records) {
        if (stream.isRunUnconfirmed(sessionId, runId)) continue;
        const existing = sessions.get(sessionId);
        if (existing) existing.kinds.push(kind);
        else sessions.set(sessionId, { sessionId, kinds: [kind] });
      }
      return [...sessions.values()];
    },
    connections,
    teamGroup,
    teamGroupPluginTools: {
      async settings(input: Parameters<typeof teamGroupPluginTools.settings>[0]) {
        await ready;
        return teamGroupPluginTools.settings(input);
      },
    },
    externalAgentSettings,
    externalWork,
    externalWorkStore: database.store,
    memory: memory.api,
    moments: moments.api,
    gameCenter: {
      request: (input: GameCenterRequest) => gameCenter.request(input),
      pauseAll: () => gameCenter.pauseAll(),
    },
    townEvents: {
      getSettings: () => townEvents.getSettings(),
      updateSettings: (input: Parameters<typeof townEvents.updateSettings>[0]) =>
        townEvents.updateSettings(input),
    },
    teamMessaging: {
      modelAvailable: () => resumeTeamNotices('model-available'),
      async teamRoster(input: Parameters<typeof database.store.teamRoster>[0]) {
        const roster = await database.store.teamRoster(input);
        await reconcileTeamWork();
        if (input.op === 'invite')
          void wakeTeamNotices([...new Set(input.memberIds)].map(teamDirectSessionId)).catch(() =>
            console.warn('[LimeA] 入驻询问待恢复'),
          );
        return roster;
      },
      listTeamLetters: database.store.listTeamLetters,
      getTeamOfficeSnapshot: database.store.getTeamOfficeSnapshot,
      listTeamWorkTasks: (characterId: string) =>
        database.store.listTeamWorkTasks(teamDirectSessionId(characterId)),
      getTeamWorkProject: database.store.getTeamWorkProject,
      async setTeamWorkProject(input: Parameters<typeof database.store.setTeamWorkProject>[0]) {
        if (!input.readProject || !input.workspaceId)
          return database.store.setTeamWorkProject(input);
        const { root, revision } = input.readProject;
        const workspace = await database.store.getWorkspace(input.workspaceId);
        const verified =
          workspace?.kind === 'project' &&
          workspace.root === root &&
          (workspace.revision ?? 0) === revision
            ? await teamRead.captureDirectory(root)
            : null;
        return database.store.setTeamWorkProject(input, verified);
      },
    },
    teamSkills,
    teamRead,
    teamGithubSkills,
    mcp: mcp.api,
    knowledge: knowledgeManagement,
    agents,
    modelPreferences,
    modelAssistance,
    nextMessageSuggestions,
    generation,
    messageImages,
    imageAnnotations,
    files,
    ready,
    characters,
    characterLibrary,
    characterMarket,
    characterMarketPreferences,
    characterWorks,
    pluginMarket,
    plugins,
    modelProviders: pluginHost.modelProviders,
    search,
    speech,
    usage,
    sandbox,
    permissions,
    browsers,
    userTerminals,
    commands,
    skills,
    automations,
    conversations: database.store,
    questions,
    chat,
    sideChat,
    sessionInputs,
    attachments,
    conversationCommands,
    fileChanges: {
      preview: fileChangeRewinds.preview,
      async apply(input: Parameters<typeof fileChangeRewinds.apply>[0]) {
        const release = await writeGate.acquire(new AbortController().signal);
        try {
          await assertFileRewindAllowed({ store: database.store, commands });
          return await fileChangeRewinds.apply(input);
        } finally {
          release();
        }
      },
    },
    async dispose() {
      companion?.close();
      gameCenter.close();
      memory.stop();
      let failure: unknown;
      await autoSessionTitle.dispose();
      await nextMessageSuggestions.dispose();
      try {
        await moments.dispose();
      } catch (error) {
        failure = error;
      }
      try {
        await files.dispose();
        await automations.dispose();
        await teamGroup.dispose();
        await teamWork.dispose();
        await sessionInputs.dispose();
        await chat.dispose();
        await agents.dispose();
        await modelPreferences.dispose();
        await modelAssistance.dispose();
        await characterMarketPreferences.dispose();
      } catch (error) {
        failure ??= error;
      }
      try {
        await memory.dispose();
      } catch (error) {
        failure ??= error;
      }
      try {
        await questions.dispose();
        await speech.dispose();
        await search.dispose();
        await mcp.dispose();
        await connections.dispose();
        await plugins.dispose();
        await commands.dispose();
        await cleanup.dispose();
        await sandbox.dispose();
      } catch (error) {
        failure ??= error;
      }
      try {
        await messageImages.dispose();
      } catch (error) {
        failure ??= error;
      }
      try {
        await userTerminals.dispose();
      } catch (error) {
        failure ??= error;
      }
      try {
        await database.close();
      } catch (error) {
        failure ??= error;
      }
      if (failure) throw failure;
    },
  };
}
