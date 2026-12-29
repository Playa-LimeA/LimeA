import type { ComputerStore } from '../../application/ports/computer-store.ts';
import type { TeamGroupPluginStore } from '../../application/ports/team-group-plugin-store.ts';
import type { TeamWorkStore } from '../../application/ports/team-work-store.ts';
import type { ExternalWorkStore } from '../../application/ports/external-work-store.ts';
import type { TeamMessagingStore } from '../../application/ports/team-messaging-store.ts';
import type { TeamGroupStore } from '../../application/ports/team-group-store.ts';
import type { TeamSkillStore } from '../../application/ports/team-skill-store.ts';
import type { TeamReadStore } from '../../application/ports/team-read-store.ts';
import type { MomentsStore } from '../../application/ports/moments-store.ts';
import type { TownEventsStore } from '../../application/ports/town-events-store.ts';
import type { GameStore } from '../../application/ports/game-store.ts';
import type {
  ImageGenerationStore,
  ImageOutputStore,
} from '../../application/ports/image-generation-store.ts';
import type { McpStore } from '../../application/ports/mcp-store.ts';
import type { MemoryStore } from '../../application/ports/memory-store.ts';
import type { ConnectionStore } from '../../application/ports/connection-store.ts';
import type { PluginStore, PluginTeamDirectStore } from '../../application/ports/plugin-store.ts';
import type {
  ContextArchiveStore,
  ContextCompactionProgressStore,
} from '../../application/ports/context-archive-store.ts';
import type { KnowledgeStore } from '../../application/ports/knowledge-store.ts';
import type { TerminalStore } from '../../application/ports/terminal-store.ts';
import type { BrowserStore } from '../../application/ports/browser-store.ts';
import type { SubagentStore } from '../../application/ports/subagent-store.ts';
import type { CharacterLibraryStore } from '../../application/ports/character-library-store';
import type { SearchStore } from '../../application/ports/search-store.ts';
import type { SkillStore } from '../../application/ports/skill-store.ts';
import type { SpeechStore } from '../../application/ports/speech-store.ts';
import type { UsageStore } from '../../application/ports/usage-store.ts';
import type { CharacterStore } from '../../application/ports/character-store.ts';
import { Worker } from 'node:worker_threads';
import type { ConversationStore } from '../../application/ports/conversation-store.ts';
import type { FileChangeStore } from '../../application/ports/file-change-store.ts';
import type { AutomationStore } from '../../application/ports/automation-store.ts';
import type { DatabaseProgress } from '../../shared/contracts/database.ts';
import type { DatabaseEvent, DatabaseMethods, DatabaseRequest } from './protocol.ts';
import { StorageError } from './errors.ts';

export function createDatabaseClient(options: {
  workerPath: string;
  databasePath: string;
  migrationsDirectory: string;
  onProgress?: (progress: DatabaseProgress) => void;
  onFailure?: (error: Error) => void;
  onWorkSessionAttentionChanged?: () => void;
}) {
  const worker = new Worker(options.workerPath, {
    workerData: {
      databasePath: options.databasePath,
      migrationsDirectory: options.migrationsDirectory,
    },
  });
  const initialized = Promise.withResolvers<void>();
  // 防止退出发生于启动完成之前时产生无人处理的拒绝。
  void initialized.promise.catch(() => {});
  const ended = Promise.withResolvers<number>();
  const pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: unknown): void }
  >();
  let sequence = 0;
  let ready = false;
  let closing = false;
  let exited = false;
  let acknowledged = false;
  let disposal: Promise<void> | undefined;
  let failure: Error | undefined;
  const rejectAll = (error: Error): void => {
    const firstFailure = !failure;
    failure ??= error;
    initialized.reject(error);
    for (const request of pending.values()) request.reject(error);
    pending.clear();
    if (firstFailure && !closing) options.onFailure?.(error);
  };
  worker.on('message', (message: DatabaseEvent) => {
    if (message.type === 'progress') {
      options.onProgress?.(message.value);
      return;
    }
    if (message.type === 'ready') {
      ready = true;
      initialized.resolve();
      return;
    }
    if (message.type === 'fatal') {
      rejectAll(new StorageError(message.error));
      return;
    }
    const callback = pending.get(message.id);
    if (!callback) return;
    pending.delete(message.id);
    if (message.error) callback.reject(new StorageError(message.error));
    else callback.resolve(message.value);
  });
  worker.on('error', rejectAll);
  worker.on('exit', (code) => {
    exited = true;
    if (!acknowledged || code !== 0 || pending.size)
      rejectAll(new Error(`数据库线程异常退出：${code}`));
    ended.resolve(code);
  });

  const request = (method: DatabaseRequest['method'], args: unknown[]): Promise<unknown> => {
    if (exited || failure) return Promise.reject(failure ?? new Error('数据库线程已退出'));
    if (method !== 'close' && (!ready || closing))
      return Promise.reject(new Error('数据库未就绪或正在关闭'));
    if (pending.size >= 256 && method !== 'close')
      return Promise.reject(new Error('数据库请求队列已满'));
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, { resolve, reject });
      try {
        worker.postMessage({ id, method, args });
      } catch (error) {
        pending.delete(id);
        reject(error);
      }
    });
  };
  const invoke = <Key extends keyof DatabaseMethods>(
    method: Key,
    ...args: Parameters<DatabaseMethods[Key]>
  ): ReturnType<DatabaseMethods[Key]> => request(method, args) as ReturnType<DatabaseMethods[Key]>;
  function notifyWorkSessionAttentionAfter<Value>(
    operation: Promise<Value>,
    changed?: (value: Value) => boolean,
  ): Promise<Value> {
    const notify = options.onWorkSessionAttentionChanged;
    if (!notify) return operation;
    return operation.then((value) => {
      try {
        if (!changed || changed(value)) notify();
      } catch {
        // 侧栏失效通知不能改变已提交操作的回执。
      }
      return value;
    });
  }
  const store: ConversationStore &
    SearchStore &
    PluginStore &
    TeamGroupPluginStore &
    PluginTeamDirectStore &
    ConnectionStore &
    SkillStore &
    SpeechStore &
    ImageGenerationStore &
    ImageOutputStore &
    UsageStore &
    CharacterStore &
    CharacterLibraryStore &
    FileChangeStore &
    AutomationStore &
    SubagentStore &
    BrowserStore &
    TerminalStore &
    KnowledgeStore &
    ContextArchiveStore &
    ContextCompactionProgressStore &
    TeamWorkStore &
    ExternalWorkStore &
    TeamMessagingStore &
    TeamGroupStore &
    TeamSkillStore &
    TeamReadStore &
    MomentsStore &
    TownEventsStore &
    GameStore &
    MemoryStore &
    ComputerStore &
    McpStore = {
    teamGroupCommand: (...args) => invoke('teamGroupCommand', ...args),
    readTeamGroupRouting: (roomId) => invoke('readTeamGroupRouting', roomId),
    claimTeamGroupRouting: (input) => invoke('claimTeamGroupRouting', input),
    resolveTeamGroupRouting: (input) => invoke('resolveTeamGroupRouting', input),
    claimTeamGroupReply: (roomId) => invoke('claimTeamGroupReply', roomId),
    failTeamGroupReply: (input) => invoke('failTeamGroupReply', input),
    canStartTeamGroupReply: (input) => invoke('canStartTeamGroupReply', input),
    recoverTeamGroupReplies: () => invoke('recoverTeamGroupReplies'),
    teamGroupRun: (runId) => invoke('teamGroupRun', runId),
    isTeamGroupSession: (sessionId) => invoke('isTeamGroupSession', sessionId),
    markTeamGroupRunUnconfirmed: (runId) => invoke('markTeamGroupRunUnconfirmed', runId),
    listRevokedTeamGroupRuns: () => invoke('listRevokedTeamGroupRuns'),
    listTeamGroupRoomsForCharacter: (characterId) =>
      invoke('listTeamGroupRoomsForCharacter', characterId),
    resumeTeamNoticeQueues: (reason) => invoke('resumeTeamNoticeQueues', reason),
    queueTeamReplies: (sessionId) => invoke('queueTeamReplies', sessionId),
    teamWorkEffectStatus: (id) => invoke('teamWorkEffectStatus', id),
    invalidTeamWorkWaits: () => invoke('invalidTeamWorkWaits'),
    getTeamWorkExternalSelection: (runId) => invoke('getTeamWorkExternalSelection', runId),
    findExternalTeamWorkRun: (input) => invoke('findExternalTeamWorkRun', input),
    getTeamWorkExternalDefault: (characterId) => invoke('getTeamWorkExternalDefault', characterId),
    setTeamWorkExternalDefault: (...args) => invoke('setTeamWorkExternalDefault', ...args),
    getExternalWorkBinding: (sessionId) => invoke('getExternalWorkBinding', sessionId),
    findExternalWorkRun: (input) => invoke('findExternalWorkRun', input),
    claimExternalRun: (input) => invoke('claimExternalRun', input),
    listExternalRunClaims: () => invoke('listExternalRunClaims'),
    recordExternalActivity: (input) => invoke('recordExternalActivity', input),
    listExternalActivities: (sessionId) => invoke('listExternalActivities', sessionId),
    recordExternalProcess: (input) => invoke('recordExternalProcess', input),
    recordExternalPrompt: (input) => invoke('recordExternalPrompt', input),
    recordExternalTurn: (input) => invoke('recordExternalTurn', input),
    recordExternalTerminal: (input) => invoke('recordExternalTerminal', input),
    recordExternalExit: (input) => invoke('recordExternalExit', input),
    requestExternalRunStop: (runId) => invoke('requestExternalRunStop', runId),
    createExternalApproval: (input) => invoke('createExternalApproval', input),
    listExternalApprovals: (sessionId) => invoke('listExternalApprovals', sessionId),
    getExternalApproval: (approvalId) => invoke('getExternalApproval', approvalId),
    decideExternalApproval: (input) => invoke('decideExternalApproval', input),
    claimExternalApprovalResponse: (input) => invoke('claimExternalApprovalResponse', input),
    settleExternalApproval: (input) => invoke('settleExternalApproval', input),
    registerTeamWork: (...args) => invoke('registerTeamWork', ...args),
    listTeamWorkTasks: (...args) => invoke('listTeamWorkTasks', ...args),
    getTeamWorkProject: (characterId) => invoke('getTeamWorkProject', characterId),
    setTeamWorkProject: (...args) => invoke('setTeamWorkProject', ...args),
    pendingTeamWork: (...args) => invoke('pendingTeamWork', ...args),
    failTeamWork: (...args) => invoke('failTeamWork', ...args),
    teamWorkForRun: (...args) => invoke('teamWorkForRun', ...args),
    enqueueTeamWorkNotices: (...args) => invoke('enqueueTeamWorkNotices', ...args),
    getTeamWorkNotice: (...args) => invoke('getTeamWorkNotice', ...args),
    answerTeamWorkQuestion: (...args) => invoke('answerTeamWorkQuestion', ...args),
    teamRoster: (input) => invoke('teamRoster', input),
    getTeamAssistantMemberId: () => invoke('getTeamAssistantMemberId'),
    getTeamOfficeSnapshot: () => invoke('getTeamOfficeSnapshot'),
    listTeamLetters: (id) => invoke('listTeamLetters', id),
    teamLetterStatus: (id) => invoke('teamLetterStatus', id),
    teamAddressBook: (id) => invoke('teamAddressBook', id),
    listTeamMembers: (id) => invoke('listTeamMembers', id),
    getTeamSkillRun: (id) => invoke('getTeamSkillRun', id),
    getTeamReadAccess: (id) => invoke('getTeamReadAccess', id),
    setTeamReadAccess: (input) => invoke('setTeamReadAccess', input),
    getTeamReadRunAccess: (id) => invoke('getTeamReadRunAccess', id),
    hasTeamReadResult: (id) => invoke('hasTeamReadResult', id),
    isTeamSkillMember: (id) => invoke('isTeamSkillMember', id),
    listTeamSkillBindings: (id) => invoke('listTeamSkillBindings', id),
    executeTeamSkillInstall: (input) => invoke('executeTeamSkillInstall', input),
    bindConfirmedTeamSkill: (input) => invoke('bindConfirmedTeamSkill', input),
    removeTeamSkillBinding: (input) => invoke('removeTeamSkillBinding', input),
    deliverTeamLetter: (id, input) => invoke('deliverTeamLetter', id, input),
    momentsRequest: (input) => invoke('momentsRequest', input),
    claimMomentAction: (input) => invoke('claimMomentAction', input),
    validateMomentAction: (input) => invoke('validateMomentAction', input),
    beginMomentInvocation: (input) => invoke('beginMomentInvocation', input),
    settleMomentAction: (input) => invoke('settleMomentAction', input),
    recoverMomentActions: (input) => invoke('recoverMomentActions', input),
    getTownEventSettings: () => invoke('getTownEventSettings'),
    updateTownEventSettings: (input) => invoke('updateTownEventSettings', input),
    claimTownEventPolish: (input) => invoke('claimTownEventPolish', input),
    startTownEventPolishJob: (input) => invoke('startTownEventPolishJob', input),
    settleTownEventPolishJob: (input) => invoke('settleTownEventPolishJob', input),
    skipClaimedTownEventPolishJobs: (input) => invoke('skipClaimedTownEventPolishJobs', input),
    recoverTownEventPolishJobs: () => invoke('recoverTownEventPolishJobs'),
    createGameMatch: (...args) => invoke('createGameMatch', ...args),
    getGameMatch: (...args) => invoke('getGameMatch', ...args),
    listGameMatches: (...args) => invoke('listGameMatches', ...args),
    commitGameAction: (...args) => invoke('commitGameAction', ...args),
    findGameAction: (...args) => invoke('findGameAction', ...args),
    deleteGameMatch: (...args) => invoke('deleteGameMatch', ...args),
    putGameAsset: (...args) => invoke('putGameAsset', ...args),
    listGameAssets: (...args) => invoke('listGameAssets', ...args),
    beginGameModelCall: (...args) => invoke('beginGameModelCall', ...args),
    settleGameModelCall: (...args) => invoke('settleGameModelCall', ...args),
    addGameChat: (...args) => invoke('addGameChat', ...args),
    recoverGameMatches: (...args) => invoke('recoverGameMatches', ...args),
    createDrawGuessWordBank: (...args) => invoke('createDrawGuessWordBank', ...args),
    getDrawGuessWordBank: (...args) => invoke('getDrawGuessWordBank', ...args),
    listDrawGuessWordBanks: (...args) => invoke('listDrawGuessWordBanks', ...args),
    listAiWarsDecks: (...args) => invoke('listAiWarsDecks', ...args),
    saveAiWarsDeck: (...args) => invoke('saveAiWarsDeck', ...args),
    deleteAiWarsDeck: (...args) => invoke('deleteAiWarsDeck', ...args),
    deleteDrawGuessWordBank: (...args) => invoke('deleteDrawGuessWordBank', ...args),
    createUndercoverWordBank: (...args) => invoke('createUndercoverWordBank', ...args),
    getUndercoverWordBank: (...args) => invoke('getUndercoverWordBank', ...args),
    listUndercoverWordBanks: (...args) => invoke('listUndercoverWordBanks', ...args),
    deleteUndercoverWordBank: (...args) => invoke('deleteUndercoverWordBank', ...args),
    listMysteryLines: (...args) => invoke('listMysteryLines', ...args),
    putMysteryScriptInstall: (...args) => invoke('putMysteryScriptInstall', ...args),
    listMysteryScriptInstalls: (...args) => invoke('listMysteryScriptInstalls', ...args),
    setMysteryScriptInstallState: (...args) => invoke('setMysteryScriptInstallState', ...args),
    listReferencedMysteryScriptDigests: (...args) =>
      invoke('listReferencedMysteryScriptDigests', ...args),
    listMcpServers: (...args) => invoke('listMcpServers', ...args),
    saveMcpServer: (...args) => notifyWorkSessionAttentionAfter(invoke('saveMcpServer', ...args)),
    publishMcpCatalog: (...args) => invoke('publishMcpCatalog', ...args),
    disconnectMcpServer: (...args) => invoke('disconnectMcpServer', ...args),
    listMcpBindings: (...args) => invoke('listMcpBindings', ...args),
    saveMcpBinding: (...args) => invoke('saveMcpBinding', ...args),
    beginMcpCall: (...args) => invoke('beginMcpCall', ...args),
    finishMcpCall: (...args) => invoke('finishMcpCall', ...args),
    beginComputerAction: (...args) => invoke('beginComputerAction', ...args),
    recordComputerReply: (...args) => invoke('recordComputerReply', ...args),
    computerActionStatus: (...args) => invoke('computerActionStatus', ...args),
    pendingComputerAction: (...args) => invoke('pendingComputerAction', ...args),
    resolveComputerAction: (...args) => invoke('resolveComputerAction', ...args),
    getMcpCallStatus: (...args) => invoke('getMcpCallStatus', ...args),
    listMcpUnresolved: (...args) => invoke('listMcpUnresolved', ...args),
    resolveMcpCall: (...args) => invoke('resolveMcpCall', ...args),
    settleMcpCalls: (...args) => invoke('settleMcpCalls', ...args),
    trimMemoryJob: (input) =>
      request('trimMemoryJob', [input]) as ReturnType<MemoryStore['trimMemoryJob']>,
    deferMemoryJob: (input) =>
      request('deferMemoryJob', [input]) as ReturnType<MemoryStore['deferMemoryJob']>,
    failMemoryJob: (input) =>
      request('failMemoryJob', [input]) as ReturnType<MemoryStore['failMemoryJob']>,
    getMemorySettings: () =>
      request('getMemorySettings', []) as ReturnType<MemoryStore['getMemorySettings']>,
    findMemoryMutation: (input) =>
      request('findMemoryMutation', [input]) as ReturnType<MemoryStore['findMemoryMutation']>,
    updateMemorySettings: (input) =>
      request('updateMemorySettings', [input]) as ReturnType<MemoryStore['updateMemorySettings']>,
    ensureMemoryBucket: (input) =>
      request('ensureMemoryBucket', [input]) as ReturnType<MemoryStore['ensureMemoryBucket']>,
    getMemoryOverview: (input) =>
      request('getMemoryOverview', [input]) as ReturnType<MemoryStore['getMemoryOverview']>,
    getMemoryWriteTool: (runId) =>
      request('getMemoryWriteTool', [runId]) as ReturnType<MemoryStore['getMemoryWriteTool']>,
    executeMemoryWrite: (input) =>
      request('executeMemoryWrite', [input]) as ReturnType<MemoryStore['executeMemoryWrite']>,
    getMemorySnapshot: (input) =>
      request('getMemorySnapshot', [input]) as ReturnType<MemoryStore['getMemorySnapshot']>,
    mutateMemory: (input) =>
      request('mutateMemory', [input]) as ReturnType<MemoryStore['mutateMemory']>,
    claimMemoryJob: (input) =>
      request('claimMemoryJob', [input]) as ReturnType<MemoryStore['claimMemoryJob']>,
    getMemoryJob: (input) =>
      request('getMemoryJob', [input]) as ReturnType<MemoryStore['getMemoryJob']>,
    resumeBlockedMemoryJob: (input) =>
      request('resumeBlockedMemoryJob', [input]) as ReturnType<
        MemoryStore['resumeBlockedMemoryJob']
      >,
    startMemoryAttempt: (input) =>
      request('startMemoryAttempt', [input]) as ReturnType<MemoryStore['startMemoryAttempt']>,
    settleMemoryAttempt: (input) =>
      request('settleMemoryAttempt', [input]) as ReturnType<MemoryStore['settleMemoryAttempt']>,
    publishMemoryJob: (input) =>
      request('publishMemoryJob', [input]) as ReturnType<MemoryStore['publishMemoryJob']>,
    skipMemoryJob: (input) =>
      request('skipMemoryJob', [input]) as ReturnType<MemoryStore['skipMemoryJob']>,
    retryMemoryJob: (input) =>
      request('retryMemoryJob', [input]) as ReturnType<MemoryStore['retryMemoryJob']>,
    dismissMemoryJob: (input) =>
      request('dismissMemoryJob', [input]) as ReturnType<MemoryStore['dismissMemoryJob']>,
    getMemoryProvenance: (input) =>
      request('getMemoryProvenance', [input]) as ReturnType<MemoryStore['getMemoryProvenance']>,
    exportMemoryPage: (input) =>
      request('exportMemoryPage', [input]) as ReturnType<MemoryStore['exportMemoryPage']>,
    purgeMemory: (input) =>
      request('purgeMemory', [input]) as ReturnType<MemoryStore['purgeMemory']>,
    recoverMemoryJobs: () =>
      request('recoverMemoryJobs', []) as ReturnType<MemoryStore['recoverMemoryJobs']>,
    cleanMemory: (input) =>
      request('cleanMemory', [input]) as ReturnType<MemoryStore['cleanMemory']>,
    beginContextCompactionProgress: (...args) => invoke('beginContextCompactionProgress', ...args),
    updateContextCompactionProgress: (...args) =>
      invoke('updateContextCompactionProgress', ...args),
    measureContextArchiveHistory: (...args) => invoke('measureContextArchiveHistory', ...args),
    getContextArchiveHead: (...args) => invoke('getContextArchiveHead', ...args),
    prepareContextArchive: (...args) => invoke('prepareContextArchive', ...args),
    freezeContextArchive: (...args) => invoke('freezeContextArchive', ...args),
    listContextArchiveChunks: (...args) => invoke('listContextArchiveChunks', ...args),
    listContextArchivePages: (...args) => invoke('listContextArchivePages', ...args),
    getContextArchivePage: (...args) => invoke('getContextArchivePage', ...args),
    beginContextArchiveAttempt: (...args) => invoke('beginContextArchiveAttempt', ...args),
    saveContextArchivePage: (...args) => invoke('saveContextArchivePage', ...args),
    failContextArchiveAttempt: (...args) => invoke('failContextArchiveAttempt', ...args),
    publishContextArchive: (...args) => invoke('publishContextArchive', ...args),
    queryContextArchive: (...args) => invoke('queryContextArchive', ...args),
    getKnowledgeManifestEntry: (...args) => invoke('getKnowledgeManifestEntry', ...args),
    listKnowledgePageVersions: (...args) => invoke('listKnowledgePageVersions', ...args),
    readKnowledgeTextRange: (...args) => invoke('readKnowledgeTextRange', ...args),
    listKnowledgeBases: (...args) => invoke('listKnowledgeBases', ...args),
    getKnowledgeBase: (...args) => invoke('getKnowledgeBase', ...args),
    saveKnowledgeBase: (...args) => invoke('saveKnowledgeBase', ...args),
    getKnowledgeBinding: (...args) => invoke('getKnowledgeBinding', ...args),
    saveKnowledgeBinding: (...args) => invoke('saveKnowledgeBinding', ...args),
    saveKnowledgeManifest: (...args) => invoke('saveKnowledgeManifest', ...args),
    getKnowledgeManifest: (...args) => invoke('getKnowledgeManifest', ...args),
    listKnowledgeManifests: (...args) => invoke('listKnowledgeManifests', ...args),
    listKnowledgeManifestEntries: (...args) => invoke('listKnowledgeManifestEntries', ...args),
    saveKnowledgeManifestEntry: (...args) => invoke('saveKnowledgeManifestEntry', ...args),
    beginKnowledgeSource: (...args) => invoke('beginKnowledgeSource', ...args),
    writeKnowledgeSourceBytes: (...args) => invoke('writeKnowledgeSourceBytes', ...args),
    sealKnowledgeSource: (...args) => invoke('sealKnowledgeSource', ...args),
    failKnowledgeSource: (...args) => invoke('failKnowledgeSource', ...args),
    getKnowledgeSource: (...args) => invoke('getKnowledgeSource', ...args),
    updateKnowledgeSourceStatus: (...args) => invoke('updateKnowledgeSourceStatus', ...args),
    getKnowledgeSourceVersion: (...args) => invoke('getKnowledgeSourceVersion', ...args),
    listKnowledgeSources: (...args) => invoke('listKnowledgeSources', ...args),
    listKnowledgeSourceVersions: (...args) => invoke('listKnowledgeSourceVersions', ...args),
    readKnowledgeSourceBytes: (...args) => invoke('readKnowledgeSourceBytes', ...args),
    saveKnowledgeExtraction: (...args) => invoke('saveKnowledgeExtraction', ...args),
    getKnowledgeExtraction: (...args) => invoke('getKnowledgeExtraction', ...args),
    listKnowledgeExtractions: (...args) => invoke('listKnowledgeExtractions', ...args),
    getKnowledgeTextBlock: (...args) => invoke('getKnowledgeTextBlock', ...args),
    listKnowledgeTextBlocks: (...args) => invoke('listKnowledgeTextBlocks', ...args),
    createKnowledgeTask: (...args) => invoke('createKnowledgeTask', ...args),
    getKnowledgeTask: (...args) => invoke('getKnowledgeTask', ...args),
    listKnowledgeTasks: (...args) => invoke('listKnowledgeTasks', ...args),
    updateKnowledgeTask: (...args) => invoke('updateKnowledgeTask', ...args),
    finishKnowledgeTask: (...args) => invoke('finishKnowledgeTask', ...args),
    saveKnowledgeReceipt: (...args) => invoke('saveKnowledgeReceipt', ...args),
    getKnowledgeReceipt: (...args) => invoke('getKnowledgeReceipt', ...args),
    listKnowledgeReceipts: (...args) => invoke('listKnowledgeReceipts', ...args),
    recordKnowledgeDelivery: (...args) => invoke('recordKnowledgeDelivery', ...args),
    saveKnowledgeCheckpoint: (...args) => invoke('saveKnowledgeCheckpoint', ...args),
    getKnowledgeCheckpoint: (...args) => invoke('getKnowledgeCheckpoint', ...args),
    listKnowledgeCheckpoints: (...args) => invoke('listKnowledgeCheckpoints', ...args),
    stageKnowledgeChangeSet: (...args) => invoke('stageKnowledgeChangeSet', ...args),
    getKnowledgeChangeSet: (...args) => invoke('getKnowledgeChangeSet', ...args),
    listKnowledgeChangeSets: (...args) => invoke('listKnowledgeChangeSets', ...args),
    publishKnowledgeChangeSet: (...args) => invoke('publishKnowledgeChangeSet', ...args),
    resolveKnowledgeCitation: (...args) => invoke('resolveKnowledgeCitation', ...args),
    saveKnowledgeHumanPage: (...args) => invoke('saveKnowledgeHumanPage', ...args),
    listKnowledgePages: (...args) => invoke('listKnowledgePages', ...args),
    getKnowledgePage: (...args) => invoke('getKnowledgePage', ...args),
    searchKnowledge: (...args) => invoke('searchKnowledge', ...args),
    rebuildKnowledgeIndex: (...args) => invoke('rebuildKnowledgeIndex', ...args),
    recoverKnowledge: (...args) => invoke('recoverKnowledge', ...args),
    getKnowledgeDeleteImpact: (...args) => invoke('getKnowledgeDeleteImpact', ...args),
    deleteKnowledgeBase: (...args) => invoke('deleteKnowledgeBase', ...args),
    listUserTerminals: (...args) => invoke('listUserTerminals', ...args),
    saveUserTerminal: (...args) => invoke('saveUserTerminal', ...args),
    recoverUserTerminals: (...args) => invoke('recoverUserTerminals', ...args),
    getBrowserSettings: (...args) => invoke('getBrowserSettings', ...args),
    saveBrowserSettings: (...args) => invoke('saveBrowserSettings', ...args),
    getBrowserProfile: (...args) => invoke('getBrowserProfile', ...args),
    listBrowserProfiles: (...args) => invoke('listBrowserProfiles', ...args),
    listBrowserPages: (...args) => invoke('listBrowserPages', ...args),
    saveBrowserPage: (...args) => invoke('saveBrowserPage', ...args),
    updateBrowserPageFromHost: (...args) => invoke('updateBrowserPageFromHost', ...args),
    recoverBrowserPages: (...args) => invoke('recoverBrowserPages', ...args),
    beginBrowserCookieClear: (...args) => invoke('beginBrowserCookieClear', ...args),
    finishBrowserCookieClear: (...args) => invoke('finishBrowserCookieClear', ...args),
    browserCookieClearPending: (...args) => invoke('browserCookieClearPending', ...args),

    getAgentUsage: (id) => invoke('getAgentUsage', id),
    setAgentWriteWaiting: (input) => invoke('setAgentWriteWaiting', input),
    getSubagentSettings: () => invoke('getSubagentSettings'),
    changeSubagentSettings: (input) => invoke('changeSubagentSettings', input),
    createAgentTask: (input) => invoke('createAgentTask', input),
    listAgentTasks: (input) => invoke('listAgentTasks', input),
    getAgentTask: (input) => invoke('getAgentTask', input),
    bindAgentRun: (input) => invoke('bindAgentRun', input),
    finishAgentTask: (input) => invoke('finishAgentTask', input),
    cancelAgentTask: (input) => invoke('cancelAgentTask', input),
    cancelAgentChildren: (input) => invoke('cancelAgentChildren', input),
    getAgentSend: (input) => invoke('getAgentSend', input),
    addAgentEvent: (input) => invoke('addAgentEvent', input),
    pendingAgentEvents: (sessionId) => invoke('pendingAgentEvents', sessionId),
    readAgentEvents: (input) => invoke('readAgentEvents', input),
    stageAgentEvents: (input) => invoke('stageAgentEvents', input),
    acknowledgeAgentEvents: (input) => invoke('acknowledgeAgentEvents', input),
    setAgentWaiting: (input) => invoke('setAgentWaiting', input),
    isAgentWaiting: (input) => invoke('isAgentWaiting', input),
    closeAgentInbox: (runId) => invoke('closeAgentInbox', runId),
    recoverAgentTasks: () => invoke('recoverAgentTasks'),

    beginFileChange: (input) => invoke('beginFileChange', input),
    abandonFileChange: (changeId) => invoke('abandonFileChange', changeId),
    settleFileChange: (input) => invoke('settleFileChange', input),
    getFileChange: (changeId) => invoke('getFileChange', changeId),
    listFileChangeIntents: (input) => invoke('listFileChangeIntents', input),
    listFileChangeRunIntents: (input) => invoke('listFileChangeRunIntents', input),
    queryFileChangeCard: (input) => invoke('queryFileChangeCard', input),
    queryLatestFileChangeCard: (input) => invoke('queryLatestFileChangeCard', input),
    queryFileChangeDiff: (input) => invoke('queryFileChangeDiff', input),
    loadFileChangeRewindContext: (input) => invoke('loadFileChangeRewindContext', input),
    beginFileChangeRewind: (input) => invoke('beginFileChangeRewind', input),
    recordFileChangeRewindJournal: (input) => invoke('recordFileChangeRewindJournal', input),
    settleFileChangeRewindItem: (input) => invoke('settleFileChangeRewindItem', input),
    settleFileChangeRewind: (input) => invoke('settleFileChangeRewind', input),
    getFileChangeRewind: (input) => invoke('getFileChangeRewind', input),
    readFileChangeBlob: (input) => invoke('readFileChangeBlob', input),
    maintainFileChanges: () => invoke('maintainFileChanges'),
    listAutomations: () => invoke('listAutomations'),
    getAutomation: (automationId) => invoke('getAutomation', automationId),
    teamAutomationActor: (id) => invoke('teamAutomationActor', id),
    groupScheduleActor: (id) => invoke('groupScheduleActor', id),
    insertAutomation: (input) => invoke('insertAutomation', input),
    updateAutomation: (input) => invoke('updateAutomation', input),
    restartAutomation: (input) => invoke('restartAutomation', input),
    deleteAutomation: (automationId, executionId) =>
      invoke('deleteAutomation', automationId, executionId),
    claimDueAutomations: (input) => invoke('claimDueAutomations', input),
    insertManualRun: (input) => invoke('insertManualRun', input),
    markAutomationDispatched: (input) => invoke('markAutomationDispatched', input),
    markAutomationDispatchFailed: (input) => invoke('markAutomationDispatchFailed', input),
    recoverAutomations: (input) => invoke('recoverAutomations', input),
    settleAutomationRun: (input) => invoke('settleAutomationRun', input),
    listAutomationRuns: (input) => invoke('listAutomationRuns', input),
    deleteAutomationRun: (runId) => invoke('deleteAutomationRun', runId),
    pruneAutomationRuns: (input) => invoke('pruneAutomationRuns', input),
    listSkillPreferences: () => invoke('listSkillPreferences'),
    setSkillEnabled: (input) => invoke('setSkillEnabled', input),
    removeSkillPreference: (skillId) => invoke('removeSkillPreference', skillId),
    initializeCharacterLibrary: (input) => invoke('initializeCharacterLibrary', input),
    listCharacters: () => invoke('listCharacters'),
    getCharacterAvatars: (input) => invoke('getCharacterAvatars', input),
    getCharacterRevision: (input) => invoke('getCharacterRevision', input),
    saveCharacterRevision: (input) => invoke('saveCharacterRevision', input),
    deleteCharacter: (characterId) => invoke('deleteCharacter', characterId),
    getConversationCharacter: (sessionId) => invoke('getConversationCharacter', sessionId),
    upgradeConversationCharacter: (input) => invoke('upgradeConversationCharacter', input),
    getRunCharacter: (runId) => invoke('getRunCharacter', runId),
    getCharacterState: () => invoke('getCharacterState'),
    saveCharacterState: (input) => invoke('saveCharacterState', input),
    findImageUpload: (input) => invoke('findImageUpload', input),
    beginImageUpload: (input) => invoke('beginImageUpload', input),
    finishImageUpload: (input) => invoke('finishImageUpload', input),
    failImageUpload: (id) => invoke('failImageUpload', id),
    invalidateImageUploads: (input) => invoke('invalidateImageUploads', input),
    listImageUploadsForCleanup: (input) => invoke('listImageUploadsForCleanup', input),
    recoverImageUploads: () => invoke('recoverImageUploads'),
    listImageOmissions: (sessionId) => invoke('listImageOmissions', sessionId),
    omitImageOccurrences: (input) => invoke('omitImageOccurrences', input),
    getSpeechLibrary: () => invoke('getSpeechLibrary'),
    saveSpeechLibrary: (input) => invoke('saveSpeechLibrary', input),
    saveSpeechFile: (input) => invoke('saveSpeechFile', input),
    getSpeechFile: (id) => invoke('getSpeechFile', id),
    getSpeechReferenceAudio: (id, profileId) => invoke('getSpeechReferenceAudio', id, profileId),
    pruneSpeechReferenceAudio: () => invoke('pruneSpeechReferenceAudio'),
    getImageService: (...args) => invoke('getImageService', ...args),
    saveImageService: (...args) => invoke('saveImageService', ...args),
    beginImageDispatch: (...args) => invoke('beginImageDispatch', ...args),
    recordImageResponse: (...args) => invoke('recordImageResponse', ...args),
    getImageDispatchStatus: (...args) => invoke('getImageDispatchStatus', ...args),
    resolveGenerationReference: (...args) => invoke('resolveGenerationReference', ...args),
    stageImageOutput: (...args) => invoke('stageImageOutput', ...args),
    readImageOutput: (...args) => invoke('readImageOutput', ...args),
    claimImageOutput: (...args) => invoke('claimImageOutput', ...args),
    setImageOutputDigest: (...args) => invoke('setImageOutputDigest', ...args),
    finishImageOutput: (...args) => invoke('finishImageOutput', ...args),
    imageOutputSourceRetained: (...args) => invoke('imageOutputSourceRetained', ...args),
    getSpeechState: () => invoke('getSpeechState'),
    getSpeechVoiceCatalog: (input) => invoke('getSpeechVoiceCatalog', input),
    replaceSpeechVoices: (input) => invoke('replaceSpeechVoices', input),
    saveSpeechState: (input) => invoke('saveSpeechState', input),
    prepareSpeechTask: (input) => invoke('prepareSpeechTask', input),
    finishSpeechTask: (input) => invoke('finishSpeechTask', input),
    getSpeechTask: (id) => invoke('getSpeechTask', id),
    recoverSpeechTasks: () => invoke('recoverSpeechTasks'),
    listSpeechCache: () => invoke('listSpeechCache'),
    saveSpeechCache: (entry) => invoke('saveSpeechCache', entry),
    removeSpeechCache: (id) => invoke('removeSpeechCache', id),
    beginConnectionRead: (input) => invoke('beginConnectionRead', input),
    beginConnectionWrite: (input) => invoke('beginConnectionWrite', input),
    finishConnectionWrite: (input) => invoke('finishConnectionWrite', input),
    recoverConnectionWrites: () => invoke('recoverConnectionWrites'),
    listUnresolvedConnectionWrites: (...args) => invoke('listUnresolvedConnectionWrites', ...args),
    resolveConnectionWrite: (input) => invoke('resolveConnectionWrite', input),
    getConnectionWriteStatus: (executionId) => invoke('getConnectionWriteStatus', executionId),
    finishConnectionRead: (input) => invoke('finishConnectionRead', input),
    recoverConnectionReads: () => invoke('recoverConnectionReads'),
    getConnectionState: (...args) => invoke('getConnectionState', ...args),
    saveConnectionState: (input) => invoke('saveConnectionState', input),
    bindConnectionRun: (...args) => invoke('bindConnectionRun', ...args),
    getConnectionRun: (...args) => invoke('getConnectionRun', ...args),
    finishConnectionRun: (...args) => invoke('finishConnectionRun', ...args),
    getPluginState: () => invoke('getPluginState'),
    savePluginState: (input) => invoke('savePluginState', input),
    listTeamGroupPluginGrants: (input) => invoke('listTeamGroupPluginGrants', input),
    setTeamGroupPluginGrant: (input) => invoke('setTeamGroupPluginGrant', input),
    listTeamGroupRunPluginGrants: (input) => invoke('listTeamGroupRunPluginGrants', input),
    bindTeamGroupPluginExecution: (input) => invoke('bindTeamGroupPluginExecution', input),
    isTeamGroupPluginExecutionActive: (input) => invoke('isTeamGroupPluginExecutionActive', input),
    listPluginTeamDirectGrants: () => invoke('listPluginTeamDirectGrants'),
    setPluginTeamDirectGrant: (input) => invoke('setPluginTeamDirectGrant', input),
    getSearchState: () => invoke('getSearchState'),
    saveSearchState: (input) => invoke('saveSearchState', input),
    detachCommand: (...args) => invoke('detachCommand', ...args),
    commandRunState: (...args) => invoke('commandRunState', ...args),
    addCommandInput: (...args) => invoke('addCommandInput', ...args),
    deliverCommandResults: (...args) => invoke('deliverCommandResults', ...args),
    commandResultHistory: (...args) => invoke('commandResultHistory', ...args),
    commandDependencies: (...args) => invoke('commandDependencies', ...args),
    commandUserAction: (...args) => invoke('commandUserAction', ...args),
    prepareCommand: (...args) => invoke('prepareCommand', ...args),
    saveCommand: (...args) => invoke('saveCommand', ...args),
    promoteCommand: (...args) => invoke('promoteCommand', ...args),
    getCommand: (...args) => invoke('getCommand', ...args),
    listCommands: (...args) => invoke('listCommands', ...args),
    getCommandPreference: (...args) => invoke('getCommandPreference', ...args),
    getCommandPreferenceDialect: () => invoke('getCommandPreferenceDialect'),
    getDefaultPermission: () => invoke('getDefaultPermission'),
    saveDefaultPermission: (mode) => invoke('saveDefaultPermission', mode),
    saveCommandPreference: (...args) => invoke('saveCommandPreference', ...args),
    getShellCatalog: (...args) => invoke('getShellCatalog', ...args),
    saveShellCatalog: (...args) => invoke('saveShellCatalog', ...args),
    listRunFileGrants: (...args) => invoke('listRunFileGrants', ...args),
    listRunScopes: (...args) => invoke('listRunScopes', ...args),
    recoverCommands: (...args) => invoke('recoverCommands', ...args),
    suppressCommandNotifications: (...args) => invoke('suppressCommandNotifications', ...args),
    bindCommandNotification: (...args) => invoke('bindCommandNotification', ...args),
    listCommandLogsForCleanup: (...args) => invoke('listCommandLogsForCleanup', ...args),
    clearCommandLogs: (...args) => invoke('clearCommandLogs', ...args),
    saveModelAttempt: (input) => invoke('saveModelAttempt', input),
    recoverModelAttempt: (input) => invoke('recoverModelAttempt', input),
    getContextCompaction: (sessionId) => invoke('getContextCompaction', sessionId),
    beginContextCompactionAttempt: (input) => invoke('beginContextCompactionAttempt', input),
    completeContextCompactionAttempt: (input) => invoke('completeContextCompactionAttempt', input),
    failContextCompactionAttempt: (input) => invoke('failContextCompactionAttempt', input),
    saveContextCompaction: (input) => invoke('saveContextCompaction', input),
    listToolResultPrunes: (sessionId) => invoke('listToolResultPrunes', sessionId),
    markToolResultsPruned: (input) => invoke('markToolResultsPruned', input),
    getRunStepCheckpoint: (input) => invoke('getRunStepCheckpoint', input),
    saveRunStepCheckpoint: (input) => invoke('saveRunStepCheckpoint', input),
    saveModelRetryState: (input) => invoke('saveModelRetryState', input),
    getSavedMessageImage: (input) => invoke('getSavedMessageImage', input),
    saveMessageImage: (input) => invoke('saveMessageImage', input),
    findReadableImage: (input) => invoke('findReadableImage', input),
    getImageAnnotation: (input) => invoke('getImageAnnotation', input),
    saveImageAnnotation: (input) => invoke('saveImageAnnotation', input),
    getModelRetryState: (input) => invoke('getModelRetryState', input),
    listModelAttempts: (input) => invoke('listModelAttempts', input),
    getModelAttempt: (input) => invoke('getModelAttempt', input),
    getSessionCacheUsage: (input) => invoke('getSessionCacheUsage', input),
    sessionInputAction: (input) => invoke('sessionInputAction', input),
    nextSessionInput: (input) => invoke('nextSessionInput', input),
    pauseSessionInputQueue: (input) => invoke('pauseSessionInputQueue', input),
    sessionInputGeneration: (sessionId) => invoke('sessionInputGeneration', sessionId),
    freezeSessionSteers: (input) => invoke('freezeSessionSteers', input),
    markSessionSteers: (input) => invoke('markSessionSteers', input),
    sessionSteerHistory: (runId) => invoke('sessionSteerHistory', runId),
    listSessionSteers: (input) => invoke('listSessionSteers', input),
    createAttachmentDraft: (input) => invoke('createAttachmentDraft', input),
    revokeAttachmentOwner: (input) => invoke('revokeAttachmentOwner', input),
    checkAttachmentDraft: (input) => invoke('checkAttachmentDraft', input),
    getStagedAttachment: (input) => invoke('getStagedAttachment', input),
    insertStagedAttachment: (input) => invoke('insertStagedAttachment', input),
    removeStagedAttachment: (input) => invoke('removeStagedAttachment', input),
    discardAttachmentDraft: (input) => invoke('discardAttachmentDraft', input),
    listDraftAttachments: (input) => invoke('listDraftAttachments', input),
    readAttachmentForPreview: (input) => invoke('readAttachmentForPreview', input),
    resetAttachmentDrafts: () => invoke('resetAttachmentDrafts'),
    listMessageAttachments: (messageId) => invoke('listMessageAttachments', messageId),
    getMessageAttachments: (ids) => invoke('getMessageAttachments', ids),
    pruneModelAttemptBodies: (input) => invoke('pruneModelAttemptBodies', input),
    queryUsageBuckets: (offsetMs) => invoke('queryUsageBuckets', offsetMs),
    queryProfileUsage: (offsetMs, includePluginCalls) =>
      invoke('queryProfileUsage', offsetMs, includePluginCalls),
    createQuestion: (input) =>
      notifyWorkSessionAttentionAfter(
        invoke('createQuestion', input),
        (record) => record.status === 'pending',
      ),
    getQuestion: (input) => invoke('getQuestion', input),
    gradePopQuiz: (input) => invoke('gradePopQuiz', input),
    continuePopQuiz: (input) => invoke('continuePopQuiz', input),
    listQuestions: (input) => invoke('listQuestions', input),
    replaceSessionTodos: (input) => invoke('replaceSessionTodos', input),
    createConversationBranch: (input) => invoke('createConversationBranch', input),
    getConversationBranch: (sessionId) => invoke('getConversationBranch', sessionId),
    getBranchSourceRun: (runId) => invoke('getBranchSourceRun', runId),
    canSessionReadRun: (input) => invoke('canSessionReadRun', input),
    ensureSideChat: (input) => invoke('ensureSideChat', input),
    getSideChat: (sessionId) => invoke('getSideChat', sessionId),
    getSideChatParent: (sessionId) => invoke('getSideChatParent', sessionId),
    resolveSideChatReference: (input) => invoke('resolveSideChatReference', input),
    recordSideChatTurn: (input) => invoke('recordSideChatTurn', input),
    listSideChatTurns: (sessionId) => invoke('listSideChatTurns', sessionId),
    readSideChatSource: (input) => invoke('readSideChatSource', input),
    listSessionTodos: (sessionId) => invoke('listSessionTodos', sessionId),
    answerQuestion: (input) => notifyWorkSessionAttentionAfter(invoke('answerQuestion', input)),
    settleQuestion: (input) =>
      notifyWorkSessionAttentionAfter(
        invoke('settleQuestion', input),
        (record) => record.status !== 'pending',
      ),
    createApproval: (input) =>
      notifyWorkSessionAttentionAfter(
        invoke('createApproval', input),
        (record) => record.status === 'pending',
      ),
    getApproval: (...args) => invoke('getApproval', ...args),
    listApprovals: (input) => invoke('listApprovals', input),
    decideApproval: (input) => notifyWorkSessionAttentionAfter(invoke('decideApproval', input)),
    registerWorkspace: (input, mode) => invoke('registerWorkspace', input, mode),
    getWorkspace: (input) => invoke('getWorkspace', input),
    findProjectByPrimary: (root) => invoke('findProjectByPrimary', root),
    getBoundWorkspace: (sessionId) => invoke('getBoundWorkspace', sessionId),
    saveProject: (input, mode) => invoke('saveProject', input, mode),
    listWorkspaceRoots: () => invoke('listWorkspaceRoots'),
    listWorkspaces: (mode) => invoke('listWorkspaces', mode),
    selectWorkspace: (input, mode) => invoke('selectWorkspace', input, mode),
    removeWorkspace: (input, mode) => invoke('removeWorkspace', input, mode),
    listArchivedWorkspaces: (mode) => invoke('listArchivedWorkspaces', mode),
    setWorkspaceArchived: (input, mode) => invoke('setWorkspaceArchived', input, mode),
    setWorkspaceOrder: (ids, mode) => invoke('setWorkspaceOrder', ids, mode),
    setPermission: (input) => invoke('setPermission', input),
    setReasoningLevel: (input) => invoke('setReasoningLevel', input),
    getSandboxSetup: () => invoke('getSandboxSetup'),
    saveSandboxSetup: (input) => invoke('saveSandboxSetup', input),
    setSessionWorkspace: (input) => invoke('setSessionWorkspace', input),
    beginModelStep: (input) => invoke('beginModelStep', input),
    finishModelStep: (input) => invoke('finishModelStep', input),
    beginTool: (input) => invoke('beginTool', input),
    captureToolPolicy: (input) => invoke('captureToolPolicy', input),
    queueTool: (input) => invoke('queueTool', input),
    claimTool: (input) => invoke('claimTool', input),
    finishTool: (input) =>
      notifyWorkSessionAttentionAfter(invoke('finishTool', input), (record) =>
        Boolean(record.approvalPending || record.questionPending),
      ),
    getToolExecution: (input) => invoke('getToolExecution', input),
    getLatestReadSnapshot: (input) => invoke('getLatestReadSnapshot', input),
    createSession: (input) => invoke('createSession', input),
    getSession: (id) => invoke('getSession', id),
    listSessions: (input) => invoke('listSessions', input),
    listWorkSessionAttention: () => invoke('listWorkSessionAttention'),
    listTeamDirectChats: () => invoke('listTeamDirectChats'),
    updateSessionSidebar: (input) => invoke('updateSessionSidebar', input),
    claimAutoSessionTitle: (input) => invoke('claimAutoSessionTitle', input),
    commitAutoSessionTitle: (input) => invoke('commitAutoSessionTitle', input),
    beginRun: (input) => invoke('beginRun', input),
    acceptConversationCommand: (input) => invoke('acceptConversationCommand', input),
    prepareConversationCommandTarget: (input) => invoke('prepareConversationCommandTarget', input),
    getConversationCommand: (input) => invoke('getConversationCommand', input),
    listConversationCommands: (input) => invoke('listConversationCommands', input),
    retryConversationCommand: (input) => invoke('retryConversationCommand', input),
    cancelConversationCommand: (input) => invoke('cancelConversationCommand', input),
    failConversationCommand: (input) => invoke('failConversationCommand', input),
    completeConversationCommand: (input) => invoke('completeConversationCommand', input),
    setConversationCommandCompaction: (input) => invoke('setConversationCommandCompaction', input),
    dispatchConversationCommandBody: (input) => invoke('dispatchConversationCommandBody', input),
    recoverConversationCommands: () => invoke('recoverConversationCommands'),
    getRun: (id) => invoke('getRun', id),
    getActiveRun: (id) => invoke('getActiveRun', id),
    saveOutput: (input) => invoke('saveOutput', input),
    finishRun: (input) => notifyWorkSessionAttentionAfter(invoke('finishRun', input)),
    listMessages: (input) => invoke('listMessages', input),
    listOldestMessages: (input) => invoke('listOldestMessages', input),
    getMessage: (id) => invoke('getMessage', id),
  };
  return {
    ready: initialized.promise,
    store,
    backup: (path: string) => invoke('backup', path),
    close(): Promise<void> {
      if (disposal) return disposal;
      closing = true;
      disposal = (async () => {
        let closeFailure: unknown;
        try {
          if (exited) throw failure ?? new Error('数据库线程未确认关闭');
          await request('close', []);
          acknowledged = true;
        } catch (error) {
          closeFailure = error;
        }
        // 等待失败后的线程退出，但不能用退出码覆盖原始关库错误。
        const code = await ended.promise;
        if (closeFailure) throw closeFailure;
        if (code !== 0) throw failure ?? new Error(`数据库线程退出失败：${code}`);
      })();
      return disposal;
    },
  };
}
