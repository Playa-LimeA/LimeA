import { z } from 'zod';
import type {
  ChatEvent,
  ChatMessageCursor,
  ChatSessionCursor,
  ModelApiProtocol,
  ModelReasoningOverride,
  StartChatRunInput,
} from '../contracts/chat';
import type { DatabaseProgress, StorageFailure } from '../contracts/database';
import type { ExternalAgentId } from '../contracts/external-agents';
import type { PermissionMode } from '../contracts/workspaces';
import type { ActiveConversationMode } from '../conversation-modes';
import type { UserProfile } from '../contracts/user-profile';
import type { SetPluginTeamDirectEnabledInput } from '../contracts/plugin-management';

/** start-run 与模型连接解析共用的连接快照形状。 */
export interface BackendModelConnection {
  offeringId: string;
  apiKey: string;
  protocol?: ModelApiProtocol;
  reasoningOverride?: ModelReasoningOverride;
  contextWindow?: number;
  nativeWebSearch?: boolean;
  baseURL?: string;
  settings?: { maxOutputTokens?: number; temperature?: number };
  /** 与 start-run 传入的连接快照对齐：档位比对与图片剥离判定需要它。 */
  imageInputEnabled?: boolean;
}

/** 后台请求主进程解析当前模型连接的应答；null 表示当前没有可用连接。 */
export interface BackendModelContext {
  connection: BackendModelConnection;
  userProfile: UserProfile;
  selection?: { profileId: string; offeringId: string };
}

/** 仅由后台和桌面主进程交换，文件视图对渲染进程只返回提交状态。 */
export const fileExternalOpenTargetSchema = z.strictObject({
  path: z.string().min(1),
  kind: z.enum(['file', 'directory']),
});
export type FileExternalOpenTarget = z.infer<typeof fileExternalOpenTargetSchema>;

export type BackendOperation =
  | { type: 'computer-pending' }
  | { type: 'computer-resolve'; id: string; effective: boolean }
  | { type: 'external-agent-settings'; action: 'list' }
  | {
      type: 'external-agent-settings';
      action: 'select';
      engine: ExternalAgentId;
      executable: string;
    }
  | { type: 'external-agent-settings'; action: 'refresh' | 'clear'; engine: ExternalAgentId }
  | { type: 'get-team-work-agent'; characterId: string }
  | { type: 'get-team-work-launch'; characterId: string; workspaceId: string }
  | { type: 'get-external-work-receipt'; source: 'work'; input: StartChatRunInput }
  | {
      type: 'get-external-work-receipt';
      source: 'team';
      input: {
        characterId: string;
        requestKey: string;
        content: string;
        workspaceId: string;
        projectRevision: number;
        modelRef?: string;
      };
    }
  | { type: 'get-external-work-launch'; sessionId: string }
  | { type: 'get-external-work-state'; sessionId: string }
  | { type: 'get-external-work-approval'; approvalId: string }
  | {
      type: 'decide-external-work-approval';
      approvalId: string;
      generation: string;
      digest: string;
      decision: 'allow' | 'deny' | 'cancel';
    }
  | { type: 'start-external-work-run'; input: StartChatRunInput; authorizationId: string }
  | { type: 'set-team-work-agent'; characterId: string; agentId: ExternalAgentId | null }
  | { type: 'mcp'; input: import('../contracts/mcp').McpRequest }
  | { type: 'memory'; input: import('../contracts/memory-api').MemoryUiRequest }
  | { type: 'moments'; input: import('../contracts/moments').MomentsRequest }
  | { type: 'game-center'; input: import('../contracts/game-center').GameCenterRequest }
  | { type: 'game-center-window-closed' }
  | { type: 'connections'; input: import('../contracts/connections').ConnectionRequest }
  | { type: 'knowledge'; input: import('../contracts/knowledge-api').KnowledgeRequest }
  | { type: 'user-terminal'; input: import('../contracts/terminal').TerminalRequest }
  | { type: 'browser'; input: import('../contracts/browser').BrowserUiRequest }
  | { type: 'browser-popup'; input: import('../contracts/browser').BrowserPopupRequest }
  | { type: 'subagents'; input: import('../contracts/subagents').AgentRequest }
  | { type: 'message-image'; input: import('../contracts/local-images').MessageImageInput }
  | {
      type: 'get-image-annotation';
      input: import('../contracts/image-annotation').ImageAnnotationInput;
    }
  | {
      type: 'save-image-annotation';
      input: import('../contracts/image-annotation').ImageAnnotationSave;
    }
  | {
      type: 'plan-image-annotation-insert';
      input: import('../contracts/image-annotation').ImageAnnotationInput;
    }
  | { type: 'get-model-preferences' }
  | {
      type: 'save-model-preferences';
      input: import('../contracts/model-preferences').ModelPreferences;
    }
  | { type: 'get-model-assistance-settings' }
  | {
      type: 'save-model-assistance-settings';
      input: import('../contracts/model-assistance').ModelAssistanceSettingsPatch;
    }
  | {
      type: 'next-message-suggestion';
      input: import('../contracts/next-message-suggestion').NextMessageSuggestionRequest;
    }
  | {
      type: 'begin-model-assistance-profile-edit' | 'end-model-assistance-profile-edit';
      profileId: string;
      editId: string;
    }
  | {
      type: 'choose-character-image';
      input: import('../contracts/character-library').CharacterImageInput;
      paths: string[];
    }
  | {
      type: 'character-library';
      input: import('../contracts/character-library').CharacterLibraryRequest;
    }
  | { type: 'plugin-market-list' }
  | {
      type: 'plugin-market-icon' | 'plugin-market-install';
      input: import('../contracts/plugin-market').PluginMarketSelection;
    }
  | { type: 'position-template-list' }
  | {
      type: 'position-template-read';
      input: import('../contracts/position-template-market').PositionTemplateSelection;
    }
  | { type: 'character-market-list' }
  | { type: 'get-character-market-preferences' }
  | {
      type: 'save-character-market-preferences';
      input: import('../contracts/character-market').CharacterMarketPreferences;
    }
  | {
      type: 'character-work-icon';
      input: import('../contracts/character-work').CharacterWorkIconInput;
    }
  | {
      type: 'character-market-likes';
      input: import('../contracts/character-market').CharacterMarketLikesInput;
    }
  | {
      type: 'character-market-comments';
      input: import('../contracts/character-market').CharacterMarketCommentsInput;
    }
  | {
      type: 'character-market-detail';
      input: import('../contracts/character-market').CharacterMarketInstall;
    }
  | {
      type: 'character-market-cover';
      input: import('../contracts/character-market').CharacterMarketInstall;
    }
  | {
      type: 'character-market-install';
      input: import('../contracts/character-market').CharacterMarketInstall;
    }
  | { type: 'import-character-card'; path: string }
  | { type: 'export-character-card'; characterId: string; path: string }
  | { type: 'file-browser'; input: import('../contracts/files').FileRequest; epoch: string }
  | { type: 'get-character-settings' }
  | {
      type: 'save-character-settings';
      input: import('../contracts/characters').SaveCharacterSettingsInput;
    }
  | {
      type: 'save-speech-preferences';
      input: import('../contracts/speech-channels').SaveSpeechPreferencesInput;
    }
  | { type: 'get-speech-channels' }
  | {
      type: 'speech-profile-command';
      input: import('../contracts/speech-channels').SpeechProfileCommand;
    }
  | {
      type: 'prepare-speech-channel';
      input: import('../contracts/speech-channels').SaveSpeechChannelInput;
    }
  | {
      type: 'save-speech-channel';
      input: import('../contracts/speech-channels').SaveSpeechChannelInput;
      credentials: Record<string, string | null>;
    }
  | {
      type: 'speech-channel-action';
      input: {
        requestId?: string | undefined;
        providerId: string;
        revision: number;
        name: string;
        input: import('@limea/plugin-api').JsonValue;
      };
    }
  | {
      type: 'choose-speech-file';
      path: string;
      selection?: import('../contracts/speech-channels').SpeechSelection;
    }
  | {
      type: 'prepare-mimo-reference';
      input: import('../contracts/speech-channels').MimoReferenceSelection;
    }
  | {
      type: 'stage-mimo-reference';
      input: import('../contracts/speech-channels').MimoReferenceSelection;
      path: string;
    }
  | {
      type: 'resolve-plugin-window';
      target: import('../contracts/plugin-windows').PluginWindowTarget;
    }
  | {
      type: 'plugin-window-command';
      target: import('../contracts/plugin-windows').PluginWindowTarget;
      input: import('../contracts/plugin-management').PluginCommandInput;
    }
  | { type: 'get-plugin-resources' }
  | { type: 'plugin-command'; input: import('../contracts/plugin-management').PluginCommandInput }
  | { type: 'get-town-event-settings' }
  | {
      type: 'update-town-event-settings';
      input: import('../contracts/town-events').UpdateTownEventSettingsInput;
    }
  | { type: 'get-speech-voices' }
  | { type: 'refresh-speech-voices'; requestId?: string }
  | { type: 'get-speech-settings' }
  | {
      type: 'save-speech-settings';
      input: {
        config: import('../contracts/speech').SpeechConfig;
        expectedRevision: number;
        credential?: string | null;
      };
    }
  | {
      type: 'start-speech';
      input: import('../contracts/speech').StartSpeechInput;
      textPreferences?: import('../contracts/speech').SpeechTextPreferences;
    }
  | { type: 'cancel-speech'; requestId?: string }
  | { type: 'get-speech-audio'; cacheKey: string }
  | {
      type: 'upload-speech-audio';
      path: string;
      selection?: import('../contracts/speech-channels').SpeechSelection;
    }
  | { type: 'clone-speech-voice'; input: import('../contracts/speech').SpeechCloneInput }
  | { type: 'get-plugin-settings' }
  | { type: 'get-image-generation-settings' }
  | { type: 'test-image-generation-model'; expectedRevision: number }
  | {
      type: 'save-image-generation-settings';
      input: import('../contracts/image-generation').ImageConfigWrite;
      credential?: string;
    }
  | {
      type: 'get-generated-image';
      input: import('../contracts/image-generation').ImagePreviewRequest;
    }
  | {
      type: 'retry-generated-image-output';
      input: import('../contracts/image-generation').ImageOutputRequest;
    }
  | { type: 'get-search-settings' }
  | { type: 'select-search-provider'; providerId: string | null }
  | {
      type: 'save-search-source';
      input: {
        providerId: string;
        endpoint: string;
        options: import('../contracts/web-search').PublicSearchConfig['options'];
        credential?: string | null;
      };
    }
  | { type: 'test-search-provider'; providerId: string }
  | { type: 'import-plugin'; directory: string; updatePluginId?: string }
  | { type: 'set-plugin-enabled'; pluginId: string; enabled: boolean }
  | { type: 'set-plugin-team-direct-enabled'; input: SetPluginTeamDirectEnabledInput }
  | {
      type: 'set-plugin-view-mode';
      viewMode: import('../contracts/plugin-management').PluginViewMode;
    }
  | { type: 'remove-plugin'; pluginId: string }
  | { type: 'list-plugin-model-providers' }
  | { type: 'refresh-plugin-model-provider'; providerId: string }
  | { type: 'resolve-plugin-model-connection'; offeringId: string }
  | { type: 'get-command-settings'; refresh?: boolean }
  | { type: 'save-command-settings'; selected: string }
  | { type: 'save-default-permission'; mode: PermissionMode }
  | { type: 'command-runtime'; input: import('../contracts/command-runtime').CommandRuntimeRequest }
  | { type: 'list-commands'; sessionId: string }
  | { type: 'list-session-todos'; sessionId: string }
  | { type: 'list-automations' }
  | {
      type: 'create-automation';
      input: import('../contracts/automations').AutomationCreateInput;
    }
  | {
      type: 'update-automation';
      automationId: string;
      input: import('../contracts/automations').AutomationUpdateInput;
    }
  | { type: 'run-automation-now'; automationId: string }
  | { type: 'restart-automation'; automationId: string }
  | { type: 'delete-automation'; automationId: string }
  | {
      type: 'list-automation-runs';
      input: {
        automationId: string;
        limit?: number;
        before?: { createdAt: number; runId: string } | null;
      };
    }
  | { type: 'delete-automation-run'; runId: string }
  | {
      type: 'control-command';
      input: { sessionId: string; input: import('../contracts/commands').JobInput };
    }
  | { type: 'list-model-attempts'; input: { sessionId: string; runId: string } }
  | { type: 'get-model-attempt'; input: { sessionId: string; attemptId: string } }
  | { type: 'get-session-cache-usage'; input: { sessionId: string } }
  | {
      type: 'session-input';
      input: import('../contracts/session-inputs').SessionInputRequest;
      modelSelection?: import('../contracts/session-inputs').SessionInputModelSelection;
      /** 主进程按调用页面生成；只有带附件入队时才有。 */
      attachmentOwnerKey?: string;
    }
  | {
      type: 'attachment';
      action:
        | 'create-draft'
        | 'stage-bytes'
        | 'cancel'
        | 'discard-draft'
        | 'list-draft'
        | 'preview'
        | 'revoke-owner';
      /** 主进程按调用页面的文档代次生成，渲染进程不能指定。 */
      ownerKey: string;
      input?: unknown;
    }
  | { type: 'list-questions'; sessionId: string }
  | { type: 'answer-question'; input: import('../contracts/tools/ask').AnswerQuestionInput }
  | { type: 'continue-pop-quiz'; input: import('../contracts/tools/pop-quiz').ContinuePopQuizInput }
  | { type: 'list-approvals'; sessionId: string }
  | {
      type: 'get-pending-approval';
      approvalId: string;
      group?: import('../contracts/approvals').TeamGroupApprovalScope;
    }
  | { type: 'decide-approval'; input: import('../contracts/approvals').ApprovalDecision }
  | { type: 'get-sandbox-state' }
  | { type: 'retry-sandbox-setup' }
  | { type: 'register-workspace'; path: string; conversationMode: ActiveConversationMode }
  | { type: 'get-project'; projectId: string }
  | { type: 'find-project-by-primary'; root: string }
  | {
      type: 'save-project';
      input: import('../contracts/workspaces').ProjectEditorInput;
      conversationMode: ActiveConversationMode;
    }
  | { type: 'get-workspaces'; conversationMode: ActiveConversationMode }
  | { type: 'get-workspace-roots' }
  | { type: 'get-bound-workspace'; sessionId: string }
  | { type: 'select-workspace'; workspaceId: string; conversationMode: ActiveConversationMode }
  | { type: 'remove-workspace'; workspaceId: string; conversationMode: ActiveConversationMode }
  | { type: 'set-permission'; input: { sessionId: string; mode: PermissionMode } }
  | { type: 'set-reasoning-level'; input: { sessionId: string; level: string } }
  | { type: 'get-tool-result'; input: { sessionId: string; executionId: string } }
  | {
      type: 'open-conversation';
      input: {
        sessionId: string;
        subscriptionId: string;
        limit?: number;
        conversationMode?: import('../conversation-modes').ActiveConversationMode;
      };
    }
  | { type: 'close-conversation'; subscriptionId: string }
  | { type: 'list-work-session-attention' }
  | {
      type: 'list-sessions';
      input?: {
        limit?: number;
        before?: ChatSessionCursor;
        archived?: boolean;
        conversationMode?: import('../conversation-modes').ActiveConversationMode;
      };
    }
  | {
      type: 'branch-conversation';
      input: { sessionId: string; messageId: string; title: string };
    }
  | { type: 'get-conversation-branch'; sessionId: string }
  | {
      type: 'submit-conversation-command';
      input: import('../contracts/conversation-commands.ts').SubmitConversationCommandInput;
      connection?: BackendModelConnection;
      userProfile?: UserProfile;
    }
  | { type: 'get-conversation-command'; input: { requestKey: string } }
  | { type: 'list-conversation-commands'; input: { sourceSessionId: string } }
  | { type: 'cancel-conversation-command'; input: { requestKey: string } }
  | {
      type: 'retry-conversation-command';
      input: { requestKey: string };
      connection?: BackendModelConnection;
      userProfile?: UserProfile;
    }
  | { type: 'get-side-chat'; parentSessionId: string }
  | { type: 'team-model-available' }
  | { type: 'team-roster'; input: import('../contracts/team-messaging').TeamRosterRequest }
  | { type: 'team-group'; input: import('../contracts/team-group').TeamGroupApiRequest }
  | { type: 'get-team-office-snapshot' }
  | { type: 'list-team-letters'; characterId: string }
  | { type: 'list-team-direct-chats' }
  | {
      type: 'preview-team-github-skill';
      windowId: number;
      input: import('../contracts/team-skills').PreviewGithubSkillInput;
    }
  | {
      type: 'confirm-team-github-skill';
      windowId: number;
      input: import('../contracts/team-skills').ConfirmGithubSkillInput;
    }
  | { type: 'list-team-skills'; input: { characterId: string } }
  | { type: 'remove-team-skill'; input: { characterId: string; name: string } }
  | { type: 'list-team-work-tasks'; characterId: string }
  | { type: 'get-team-read-settings'; characterId: string }
  | {
      type: 'change-team-read-settings';
      input: import('../contracts/team-read').TeamReadSettingsRequest;
    }
  | { type: 'get-team-work-project'; characterId: string }
  | { type: 'set-team-work-project'; input: import('../contracts/team-work').SetTeamWorkProject }
  | {
      type: 'start-team-direct-run';
      input: import('../contracts/team-direct').TeamDirectInput;
      authorizationId?: string;
      userProfile: UserProfile;
      connection: BackendModelConnection;
      attachmentOwnerKey?: string;
    }
  | {
      type: 'start-side-chat-run';
      input: import('../contracts/chat').StartSideChatRunInput;
      userProfile?: UserProfile;
      connection: BackendModelConnection;
    }
  | {
      type: 'update-session-sidebar';
      input: {
        sessionId: string;
        pinned?: boolean;
        title?: string;
        archived?: boolean;
        unread?: boolean;
      };
    }
  | {
      type: 'set-workspace-archived';
      input: { workspaceId: string; archived: boolean };
      conversationMode: ActiveConversationMode;
    }
  | {
      type: 'set-workspace-order';
      workspaceIds: string[];
      conversationMode: ActiveConversationMode;
    }
  | {
      type: 'list-messages';
      input: { sessionId: string; limit?: number; before?: ChatMessageCursor };
    }
  | { type: 'list-chat-models' }
  | { type: 'list-model-services' }
  | {
      type: 'get-usage-stats';
      input: import('../contracts/usage-stats').UsageStatsRequest;
    }
  | {
      type: 'get-file-changes';
      input: import('../contracts/file-changes').FileChangeCardRequest;
    }
  | {
      type: 'get-latest-file-changes';
      input: import('../contracts/file-changes').LatestFileChangesRequest;
    }
  | {
      type: 'get-file-change-diff';
      input: import('../contracts/file-change-diff').FileChangeDiffRequest;
    }
  | {
      type: 'preview-file-changes-rewind';
      input: import('../contracts/file-changes').FileChangePreviewRequest;
    }
  | {
      type: 'rewind-file-changes';
      input: import('../contracts/file-changes').FileChangeRewindRequest;
    }
  | {
      type: 'start-run';
      directUserSend?: true;
      input: StartChatRunInput;
      userProfile?: UserProfile;
      connection: BackendModelConnection;
      /** 主进程按调用页面生成；只有携带附件时才有。 */
      attachmentOwnerKey?: string;
    }
  | { type: 'cancel-run'; runId: string }
  | { type: 'get-skills' }
  | {
      type: 'set-skill-enabled';
      input: import('../contracts/skills').SetSkillEnabledInput;
    }
  | { type: 'import-skill'; directory: string }
  | {
      type: 'remove-skill';
      input: import('../contracts/skills').RemoveSkillInput;
    }
  | { type: 'rescan-skills' };

export type BackendCommand =
  | {
      type: 'computer-response';
      id: number;
      value?: import('../contracts/computer-use').ComputerReply;
    }
  | { type: 'computer-invalidate'; runId: string; cancel: boolean }
  | { type: 'mcp-host-response'; id: number; value: import('../contracts/mcp').McpHostReply }
  | {
      type: 'connection-host-response';
      id: number;
      value: import('../contracts/connections').ConnectionHostReply;
    }
  | {
      type: 'browser-response';
      id: number;
      value?: import('../contracts/browser').BrowserHostReply;
      error?: { code: string; uncertain: boolean };
    }
  | { type: 'browser-changed'; page: import('../contracts/browser').BrowserPage }
  | {
      type: 'ask-settings-response';
      id: number;
      value: import('../contracts/tools/ask').AskSettings | null;
    }
  | { type: 'speech-credential-response'; id: number; value: string | null }
  | { type: 'search-credential-response'; id: number; value: string | null }
  | {
      type: 'model-connection-response';
      id: number;
      value: BackendModelContext | null;
    }
  | {
      type: 'plugin-dialog-response';
      id: number;
      value: import('../contracts/plugin-management').PluginDialogResult;
    }
  | { type: 'shutdown' }
  | { type: 'finish' }
  | { type: 'request'; id: number; operation: BackendOperation };
export type BackendEvent =
  | {
      type: 'computer-request';
      id: number;
      request: import('../contracts/computer-use').ComputerHostRequest;
    }
  | { type: 'mcp-host-request'; id: number; request: import('../contracts/mcp').McpHostRequest }
  | {
      type: 'connection-host-request';
      id: number;
      request: import('../contracts/connections').ConnectionHostRequest;
    }
  | {
      type: 'browser-request';
      id: number;
      request: import('../contracts/browser').BrowserHostRequest;
    }
  | { type: 'browser-cancel'; runId: string }
  | { type: 'ask-settings-request'; id: number }
  | {
      type: 'model-connection-request';
      id: number;
      selection?: { profileId: string; offeringId: string };
      teamCharacterId?: string;
    }
  | { type: 'file-event'; value: import('../contracts/files').FileEvent }
  | { type: 'speech-event'; value: import('../contracts/speech').SpeechEvent }
  | {
      type: 'plugin-window-invalidated';
      change: import('../contracts/plugin-windows').PluginWindowInvalidation;
    }
  | { type: 'plugin-model-providers-changed' }
  | {
      type: 'speech-credential-request';
      id: number;
      request: {
        providerId: string;
        endpoint: string;
        ciphertext: string;
        configurationId?: string;
        slot?: string;
      };
    }
  | {
      type: 'search-credential-request';
      id: number;
      request: import('../contracts/web-search').SearchCredentialRequest;
    }
  | {
      type: 'plugin-dialog-request';
      id: number;
      request: import('../contracts/plugin-management').PluginDialogRequest;
    }
  | { type: 'database-progress'; value: DatabaseProgress }
  | { type: 'ready'; epoch: string }
  | { type: 'fatal'; error: StorageFailure }
  | { type: 'closed'; error?: StorageFailure }
  | { type: 'reply'; id: number; value?: unknown; error?: StorageFailure }
  | { type: 'chat-event'; value: ChatEvent }
  | {
      type: 'team-desktop-reminder';
      value: import('../contracts/team-desktop-reminder').TeamDesktopReminder;
    }
  | { type: 'team-group-changed'; value: import('../contracts/team-group').TeamGroupChange }
  | { type: 'game-center-event'; value: import('../contracts/game-center').GameCenterEvent };
