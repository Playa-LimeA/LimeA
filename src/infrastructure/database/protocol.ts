import type { TerminalStore } from '../../application/ports/terminal-store.ts';
import type { BrowserStore } from '../../application/ports/browser-store.ts';
import type { SubagentStore } from '../../application/ports/subagent-store.ts';
import type { CharacterLibraryStore } from '../../application/ports/character-library-store';
import type { SearchStore } from '../../application/ports/search-store.ts';
import type { SkillStore } from '../../application/ports/skill-store.ts';
import type { SpeechStore } from '../../application/ports/speech-store.ts';
import type { UsageStore } from '../../application/ports/usage-store.ts';
import type { CharacterStore } from '../../application/ports/character-store.ts';
import type { ConversationStore } from '../../application/ports/conversation-store.ts';
import type { FileChangeStore } from '../../application/ports/file-change-store.ts';
import type { AutomationStore } from '../../application/ports/automation-store.ts';
import type { DatabaseProgress, StorageFailure } from '../../shared/contracts/database.ts';

export type StoreMethod = keyof (ConversationStore &
  SearchStore &
  SkillStore &
  SpeechStore &
  UsageStore &
  CharacterStore &
  CharacterLibraryStore &
  FileChangeStore &
  AutomationStore &
  SubagentStore &
  BrowserStore &
  TerminalStore);
export const STORE_METHODS: StoreMethod[] = [
  'listUserTerminals',
  'saveUserTerminal',
  'recoverUserTerminals',
  'getBrowserSettings',
  'saveBrowserSettings',
  'getBrowserProfile',
  'listBrowserProfiles',
  'listBrowserPages',
  'saveBrowserPage',
  'updateBrowserPageFromHost',
  'recoverBrowserPages',
  'beginBrowserCookieClear',
  'finishBrowserCookieClear',
  'browserCookieClearPending',

  'getAgentUsage',
  'setAgentWriteWaiting',
  'getSubagentSettings',
  'changeSubagentSettings',
  'createAgentTask',
  'listAgentTasks',
  'getAgentTask',
  'bindAgentRun',
  'finishAgentTask',
  'cancelAgentTask',
  'cancelAgentChildren',
  'getAgentSend',
  'addAgentEvent',
  'pendingAgentEvents',
  'readAgentEvents',
  'stageAgentEvents',
  'acknowledgeAgentEvents',
  'setAgentWaiting',
  'isAgentWaiting',
  'closeAgentInbox',
  'recoverAgentTasks',

  'getSavedMessageImage',
  'saveMessageImage',
  'findReadableImage',
  'listSkillPreferences',
  'setSkillEnabled',
  'removeSkillPreference',
  'initializeCharacterLibrary',
  'listCharacters',
  'getCharacterAvatars',
  'getCharacterRevision',
  'saveCharacterRevision',
  'deleteCharacter',
  'getConversationCharacter',
  'upgradeConversationCharacter',
  'getRunCharacter',
  'getCharacterState',
  'saveCharacterState',
  'findImageUpload',
  'beginImageUpload',
  'finishImageUpload',
  'failImageUpload',
  'invalidateImageUploads',
  'listImageUploadsForCleanup',
  'recoverImageUploads',
  'listImageOmissions',
  'omitImageOccurrences',
  'saveSpeechFile',
  'getSpeechFile',
  'getSpeechLibrary',
  'saveSpeechLibrary',
  'getSpeechVoiceCatalog',
  'replaceSpeechVoices',
  'getSpeechState',
  'saveSpeechState',
  'prepareSpeechTask',
  'finishSpeechTask',
  'getSpeechTask',
  'recoverSpeechTasks',
  'listSpeechCache',
  'saveSpeechCache',
  'removeSpeechCache',
  'getSearchState',
  'saveSearchState',
  'prepareCommand',
  'saveCommand',
  'promoteCommand',
  'getCommand',
  'listCommands',
  'getCommandPreference',
  'getCommandPreferenceDialect',
  'getDefaultPermission',
  'saveDefaultPermission',
  'saveCommandPreference',
  'getShellCatalog',
  'saveShellCatalog',
  'listRunFileGrants',
  'listRunScopes',
  'recoverCommands',
  'suppressCommandNotifications',
  'bindCommandNotification',
  'listCommandLogsForCleanup',
  'clearCommandLogs',
  'saveModelAttempt',
  'getContextCompaction',
  'beginContextCompactionAttempt',
  'completeContextCompactionAttempt',
  'failContextCompactionAttempt',
  'saveContextCompaction',
  'saveModelRetryState',
  'getModelRetryState',
  'listModelAttempts',
  'getModelAttempt',
  'pruneModelAttemptBodies',
  'createQuestion',
  'getQuestion',
  'gradePopQuiz',
  'continuePopQuiz',
  'listQuestions',
  'answerQuestion',
  'settleQuestion',
  'createApproval',
  'getApproval',
  'listApprovals',
  'decideApproval',
  'registerWorkspace',
  'getWorkspace',
  'listWorkspaces',
  'selectWorkspace',
  'removeWorkspace',
  'listArchivedWorkspaces',
  'setWorkspaceArchived',
  'setWorkspaceOrder',
  'setPermission',
  'setReasoningLevel',
  'getSandboxSetup',
  'saveSandboxSetup',
  'setSessionWorkspace',
  'beginModelStep',
  'finishModelStep',
  'beginTool',
  'captureToolPolicy',
  'queueTool',
  'claimTool',
  'finishTool',
  'getToolExecution',
  'getLatestReadSnapshot',
  'createSession',
  'getSession',
  'listSessions',
  'updateSessionSidebar',
  'beginRun',
  'getRun',
  'getActiveRun',
  'saveOutput',
  'finishRun',
  'listMessages',
  'listOldestMessages',
  'getMessage',
  'queryUsageBuckets',
  'beginFileChange',
  'abandonFileChange',
  'settleFileChange',
  'getFileChange',
  'replaceSessionTodos',
  'listSessionTodos',
  'listFileChangeIntents',
  'listFileChangeRunIntents',
  'queryFileChangeCard',
  'queryLatestFileChangeCard',
  'queryFileChangeDiff',
  'loadFileChangeRewindContext',
  'beginFileChangeRewind',
  'recordFileChangeRewindJournal',
  'settleFileChangeRewindItem',
  'settleFileChangeRewind',
  'getFileChangeRewind',
  'readFileChangeBlob',
  'maintainFileChanges',
  'listAutomations',
  'getAutomation',
  'insertAutomation',
  'updateAutomation',
  'restartAutomation',
  'deleteAutomation',
  'claimDueAutomations',
  'insertManualRun',
  'markAutomationDispatched',
  'markAutomationDispatchFailed',
  'recoverAutomations',
  'settleAutomationRun',
  'listAutomationRuns',
  'deleteAutomationRun',
  'pruneAutomationRuns',
];
export interface DatabaseMethods
  extends
    ConversationStore,
    SearchStore,
    SkillStore,
    SpeechStore,
    UsageStore,
    CharacterStore,
    CharacterLibraryStore,
    FileChangeStore,
    AutomationStore,
    SubagentStore,
    BrowserStore,
    TerminalStore {
  backup(path: string): Promise<void>;
}
export type DatabaseRequest =
  | {
      [Key in keyof DatabaseMethods]: {
        id: number;
        method: Key;
        args: Parameters<DatabaseMethods[Key]>;
      };
    }[keyof DatabaseMethods]
  | { id: number; method: 'close'; args: [] };
export type DatabaseEvent =
  | { type: 'progress'; value: DatabaseProgress }
  | { type: 'ready' }
  | { type: 'fatal'; error: StorageFailure }
  | { type: 'reply'; id: number; value?: unknown; error?: StorageFailure };
