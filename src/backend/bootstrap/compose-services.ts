import { isPluginToolName } from '../../shared/contracts/tools/plugin.ts';
import { readFile } from 'node:fs/promises';
import { createQuestionService } from '../../application/conversations/question-service';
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
import { createCommandProcessDriver } from '../../infrastructure/commands/process-driver';
import { join } from 'node:path';
import { createDatabaseClient } from '../../infrastructure/database/client';
import { createChatService } from '../../application/conversations/chat-service';
import { createRunController } from '../../harness';
import { createModelDriver } from './model-driver';
import { createConversationStream } from '../../application/conversations/conversation-stream';
import type { DatabaseProgress } from '../../shared/contracts/database';
import type { ChatEvent } from '../../shared/contracts/chat';
import type { BackendModelContext } from '../../shared/protocol/backend';

import { createBuiltinTools } from './builtin-tools';
import { canonicalWorkspace } from '../../infrastructure/filesystem/workspace-path';
import { createWorkspaceService } from '../../application/projects/workspaces';
import { createSandboxSetup } from '../../application/projects/sandbox-setup';
import { createSandboxSetupDriver } from '../../infrastructure/sandbox/setup-driver';
import { createToolPermissions } from '../../application/conversations/tool-permissions';
import { randomUUID } from 'node:crypto';
import { createModelDiagnosticLogger } from './model-diagnostics';
import { createModelAttemptCleanup } from '../../application/conversations/model-attempt-cleanup';
import { createImageService } from '../../application/images/image-service';
import { createMessageImageService } from '../../application/images/message-image-service.ts';
import { createImageFiles } from '../../infrastructure/filesystem/image-files';
import { createDeepSeekImageFiles } from '../../integrations/models/deepseek-image-files';
import { createSkillService } from '../../application/skills/skill-service';
import {
  loadDefaultCharacterPrompts,
  loadBuiltinCharacterPrompts,
} from '../../infrastructure/filesystem/character-prompts';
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
import { createAutomationTool } from '../../harness/tools/builtin/automation-tool';
import { createModelPreferencesStore } from '../models/model-preferences-store';

export function composeServices(options: {
  readAskSettings(signal: AbortSignal): Promise<AskSettings>;
  backendEpoch: string;
  onFileEvent: (event: import('../../shared/contracts/files').FileEvent) => void;
  dataDirectory: string;
  appVersion?: string;
  entryDirectory: string;
  onProgress: (value: DatabaseProgress) => void;
  onFailure: (error: Error) => void;
  onChatEvent: (event: ChatEvent) => void;
  onSpeechEvent?: (value: SpeechEvent) => void;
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
    request: import('../../shared/contracts/web-search').PluginDialogRequest,
  ) => Promise<import('../../shared/contracts/web-search').PluginDialogResult>;
  /** 定时任务派发前解析模型连接；缺省按无连接退避（测试环境）。 */
  resolveModelConnection?: () => Promise<BackendModelContext | null>;
  skipSandboxSetup?: boolean;
  modelHttpDebug?: boolean;
}) {
  const diagnose = options.modelHttpDebug ? createModelDiagnosticLogger() : undefined;
  diagnose?.('backend.ready-for-diagnostics', { pid: process.pid, bodyLogLimitBytes: 65536 });
  const database = createDatabaseClient({
    databasePath: join(options.dataDirectory, 'limea.sqlite'),
    migrationsDirectory: join(options.entryDirectory, 'database-migrations'),
    workerPath: join(options.entryDirectory, 'database-worker.cjs'),
    onProgress: options.onProgress,
    onFailure: options.onFailure,
  });
  const questions = createQuestionService({
    store: database.store,
    readAskSettings: options.readAskSettings,
  });
  const stream = createConversationStream({ store: database.store, emit: options.onChatEvent });
  const characters = createCharacterService({
    store: database.store,
    loadLegacy: () => loadDefaultCharacterPrompts(options.dataDirectory),
    loadBuiltin: () => loadBuiltinCharacterPrompts(options.entryDirectory),
  });
  const characterLibrary = createCharacterLibraryService({
    store: database.store,
    legacy: () => characters.settings(),
    builtinAvatar: () =>
      readFile(join(options.entryDirectory, 'character-prompts/default/avatar.png')),
  });
  const characterWorks = createCharacterWorkService({
    cacheDirectory: join(options.dataDirectory, 'cache/character-works'),
  });
  const characterMarket = createCharacterMarketService({
    library: characterLibrary,
    works: characterWorks,
  });
  const imageFiles = createDeepSeekImageFiles(database.store);
  const images = createImageService(
    database.store,
    createImageFiles(join(options.dataDirectory, 'image-snapshots')),
  );
  const permissions = createToolPermissions(
    database.store,
    (mode) => commands.assertAvailable(mode),
    (mode) => commands.snapshot(mode),
    images.resolvePath,
  );
  const workspaces = createWorkspaceService(
    database.store,
    options.dataDirectory,
    canonicalWorkspace,
  );
  const files = createFileBrowserService({
    epoch: options.backendEpoch,
    resolveWorkspace: (id) => workspaces.resolve(id),
    emit: options.onFileEvent,
    highlightWorkerPath: join(
      options.entryDirectory.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked'),
      'highlight-worker.cjs',
    ),
    searchResourcesDirectory: join(options.entryDirectory, 'search-resources'),
  });
  const sandbox = createSandboxSetup(
    database.store,
    createSandboxSetupDriver(
      options.skipSandboxSetup,
      process.platform === 'win32'
        ? join(
            options.entryDirectory.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked'),
            'sandbox-resources',
            'srt-win',
            process.arch,
            'srt-win.exe',
          )
        : undefined,
      join(options.entryDirectory, 'sandbox-resources', 'mxc'),
      (action) => commands.maintain(action),
    ),
  );
  const cleanup = createModelAttemptCleanup(database.store, () =>
    console.error('[LimeA] 模型响应正文清理失败，下次维护时继续核对'),
  );
  const controlDirectory = join(options.dataDirectory, 'command-control');
  const commands = createCommandService({
    store: database.store,
    controlDirectory,
    logs: createCommandLogs(join(options.dataDirectory, 'command-logs')),
    shells: createShellCatalog(database.store),
    driver: createCommandProcessDriver({
      controlDirectory,
      nativeResources: join(options.entryDirectory, 'sandbox-resources', 'command-native'),
      mxc: {
        resources: join(options.entryDirectory, 'sandbox-resources', 'mxc'),
        hostPath: join(options.entryDirectory, 'mxc-command-host.cjs'),
        srtHelper: join(
          options.entryDirectory.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked'),
          'sandbox-resources',
          'srt-win',
          process.arch,
          'srt-win.exe',
        ),
        ready: () => sandbox.getState().status === 'ready',
      },
    }),
    completed: (sessionId) => chat.notifyCommands(sessionId),
  });
  const search = createSearchService({
    pluginDatabaseWorkerPath: join(options.entryDirectory, 'plugin-database-worker.cjs'),
    isSessionRunning: async (sessionId) => Boolean(await database.store.getActiveRun(sessionId)),
    store: database.store,
    dataDirectory: options.dataDirectory,
    ...(options.appVersion ? { hostVersion: options.appVersion } : {}),
    resolveCredential: options.resolveSearchCredential ?? (async () => null),
    ...(options.pluginDialog ? { pluginDialog: options.pluginDialog } : {}),
  });
  const pluginMarket = createPluginMarketService({
    plugins: search,
    hostVersion: options.appVersion ?? '0.1.0',
  });
  const skills = createSkillService({
    store: database.store,
    officialDirectory: join(options.entryDirectory, 'skill-resources'),
    userDirectory: join(options.dataDirectory, 'skills'),
  });
  const speech = createSpeechService({
    characterForSession: async (sessionId) =>
      (await database.store.getConversationCharacter(sessionId)).character.characterId,
    characterExists: async (characterId) =>
      Boolean(await database.store.getCharacterRevision({ characterId })),
    store: database.store,
    dataDirectory: options.dataDirectory,
    provider: createMiniMaxProvider(),
    host: search.host,
    emit: options.onSpeechEvent ?? (() => {}),
    resolveCredential: (ciphertext, binding) =>
      options.resolveSpeechCredential?.({
        providerId: MINIMAX_PROVIDER_ID,
        endpoint: MINIMAX_ENDPOINT,
        ciphertext,
        ...binding,
      }) ?? Promise.resolve(null),
  });
  const usage = createUsageStatsService({ store: database.store });
  const fileChanges = createFileChangeRecorder(database.store);
  const fileMutations = createFileMutationStore();
  const fileChangeRewinds = createFileChangeRewindService({
    store: database.store,
    files: fileMutations,
    recorder: fileChanges,
  });
  const ready = database.ready
    .then(() => characterLibrary.initialize())
    .then(() => database.store.maintainFileChanges())
    .then(() => fileChanges.reconcile())
    .then(() => workspaces.initialize())
    .then(() => images.initialize())
    .then(() => database.store.recoverImageUploads())
    .then(() => cleanup.start())
    .then(() => commands.initialize())
    .then(() => search.initialize())
    .then(() => speech.initialize())
    .then(() => skills.initialize())
    .then(() => automations.initialize());
  void ready.then(() => sandbox.prepare()).catch(() => {});
  // 定时任务服务要在 runs 之前创建：内置工具表需要立即拿到它的依赖面。
  // 派发用的 startRun 闭包引用后面才定义的 chat，调用发生在初始化之后。
  const automations = createAutomationService({
    store: database.store,
    startRun: (input, connection, profile) => chat.startRun(input, connection, profile),
    resolveModelConnection: options.resolveModelConnection ?? (async () => null),
    onError: (error) => console.error('[LimeA] 定时任务调度失败', error),
  });
  const automationTool = createAutomationTool({
    automations,
    resolveSession: async (sessionId) => {
      const session = await database.store.getSession(sessionId);
      return session
        ? {
            workspaceId: session.workspaceId ?? null,
            permissionMode: session.permissionMode ?? null,
          }
        : null;
    },
  });
  const modelPreferences = createModelPreferencesStore(
    join(options.dataDirectory, 'model-preferences.json'),
  );
  const messageImages = createMessageImageService(database.store);
  const runs = createRunController({
    store: {
      ...database.store,
      async saveOutput(input) {
        const saved = await database.store.saveOutput(input);
        messageImages.schedule(saved.messageId);
        return saved;
      },
      async finishRun(input) {
        const run = await database.store.finishRun(input);
        messageImages.schedule(run.outputMessageId);
        return run;
      },
    },
    attempts: database.store,
    readModelPreferences: modelPreferences.get,
    ...(diagnose ? { onDiagnostic: diagnose } : {}),
    emit: (event) => {
      stream.apply(event);
      if (event.type === 'run-finished') {
        chat.notifyCommands(event.sessionId);
        automations.onRunFinished(event);
      }
      if (
        event.type === 'run-finished' ||
        (event.type === 'model-request-updated' && event.state.category !== null)
      )
        cleanup.schedule();
    },
    tools: {
      definitions: createBuiltinTools({
        commands,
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
      store: database.store,
      dynamicDefinitions: (run) =>
        search.host.tools.definitions({
          runId: run.runId,
          sessionId: run.sessionId,
          mode: run.conversationMode ?? 'work',
        }),
      interactionPolicy: (run) =>
        search.host.tools.policy({
          runId: run.runId,
          sessionId: run.sessionId,
          mode: run.conversationMode ?? 'work',
        }),
      finished: (run) =>
        search.host.tools.finished({
          runId: run.runId,
          sessionId: run.sessionId,
          mode: run.conversationMode ?? 'work',
        }),
      authorize: (run, record, signal, pending) =>
        isPluginToolName(record.name)
          ? Promise.resolve({ workspaceRoot: run.workspaceRoot ?? '', signal })
          : permissions.authorize(run, record, signal, pending),
      modelContext: permissions.modelContext,
      prepareModelMessages: images.prepareModelMessages,
      release: permissions.release,
    },
  });
  let systemPromptsPromise: Promise<SystemPromptTexts> | undefined;
  const getSystemPrompts = (): Promise<SystemPromptTexts> =>
    (systemPromptsPromise ??= loadSystemPrompts(options.entryDirectory));
  const chat = createChatService({
    conversations: database.store,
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
    ) => {
      const [skillSnapshot, systemPrompts] = await Promise.all([
        skills.snapshot(),
        getSystemPrompts(),
      ]);
      return createModelDriver(
        connection,
        reasoningLevel,
        {
          imageFiles,
          systemPrompts,
          ...(diagnose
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
        admittedSearchPlan ?? search.externalPlan(),
        runId ? await database.store.getRunCharacter(runId) : undefined,
        skillSnapshot,
        conversationMode,
      );
    },
    workspaces,
    stream,
  });
  return {
    modelPreferences,
    messageImages,
    files,
    ready,
    characters,
    characterLibrary,
    characterMarket,
    characterWorks,
    pluginMarket,
    search,
    speech,
    usage,
    sandbox,
    permissions,
    commands,
    skills,
    automations,
    conversations: database.store,
    questions,
    chat,
    fileChanges: fileChangeRewinds,
    async dispose() {
      let failure: unknown;
      try {
        await files.dispose();
        await automations.dispose();
        await chat.dispose();
        await modelPreferences.dispose();
      } catch (error) {
        failure = error;
      }
      try {
        await questions.dispose();
        await speech.dispose();
        await search.dispose();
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
        await database.close();
      } catch (error) {
        failure ??= error;
      }
      if (failure) throw failure;
    },
  };
}
