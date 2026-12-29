import type { UIMessageChunk } from 'ai';
import type { ChatToolView, ToolResult } from './tools/tool.ts';
import type {
  PermissionMode,
  Workspace,
  WorkspaceSelection,
  SandboxState,
  ProjectEditorInput,
} from './workspaces.ts';
import type { ToolApproval } from './approvals.ts';
import type { ModelRetryState } from './model-attempts.ts';
import type { ContextCompactionProgress } from './context-compaction.ts';
import type { ModelAttempt, ModelAttemptSummary } from './model-attempts.ts';

export type ChatMessagePartState =
  'streaming' | 'complete' | 'cancelled' | 'failed' | 'truncated' | 'interrupted';

/** 后台持久分块；身份与结束原因独立于 SDK 的界面分块。 */
export interface ChatMessagePart {
  partId: string;
  kind: 'text' | 'reasoning' | 'tool' | 'search';
  ordinal: number;
  text: string;
  state: ChatMessagePartState;
  startedAt: number;
  endedAt: number | null;
  /** 旧分块没有尝试归属；不可通过内容猜测或回填。 */
  attemptId?: string | undefined;
  /** 由持久恢复记录投影，内容与原终态保持不变。 */
  recoveryExcluded?: true | undefined;
  tool?: ChatToolView | undefined;
}

export type ChatMessageStatus = 'partial' | 'complete' | 'interrupted';
export interface ChatSession {
  conversationMode?: import('../conversation-modes').ActiveConversationMode;
  sessionId: string;
  characterId?: string | null;
  characterRevision?: number | null;
  workspaceRoot?: string | null;
  workspaceId?: string | null;
  workspaceBoundAt?: number | null;
  permissionMode?: PermissionMode;
  /** 会话思考档位活值；null 表示尚未固化，提交时随请求值写入。 */
  reasoningLevel?: string | null;
  title: string;
  preview: string;
  createdAt: number;
  updatedAt: number;
  pinnedAt?: number | null;
  archivedAt?: number | null;
  isUnread?: boolean;
}
/** 分支对话的来源，仅用于溯源导航；分支持有自己的历史，来源归档不影响分支。 */
export interface ChatConversationBranch {
  sourceSessionId: string;
  sourceMessageId: string;
  sourceSequence: number;
  /** 来源会话当前标题；来源已不存在时为 null。 */
  sourceTitle: string | null;
  createdAt: number;
}
/** 侧聊一轮提问引用的主聊范围：可读主会话截至 throughSequence（含）的记录。 */
export interface ChatSideChatTurn {
  runId: string;
  parentSessionId: string;
  focusMessageId: string | null;
  /** 选中消息的开头片段；直接提问时为 null。 */
  focusExcerpt: string | null;
  throughSequence: number;
  createdAt: number;
}
/** 主会话的侧边对话；侧聊会话不进入会话列表，只经这里访问。 */
export interface ChatSideChat {
  parentSessionId: string;
  sideSessionId: string;
  createdAt: number;
  turns: ChatSideChatTurn[];
}
export interface StartSideChatRunInput {
  parentSessionId: string;
  requestKey: string;
  content: string;
  /** 在某条主聊消息上发起时传入；直接输入时省略，引用发送时最新一条已完成回答。 */
  focusMessageId?: string;
  reasoningLevel?: string;
}
export type WorkSessionAttentionKind = 'question' | 'approval' | 'browser-assistance';
export interface WorkSessionAttention {
  sessionId: string;
  kinds: WorkSessionAttentionKind[];
}

export interface ChatSessionCursor {
  updatedAt: number;
  sessionId: string;
}
export interface ChatMessageCursor {
  sequence: number;
  messageId: string;
}
export interface ChatPage<T, Cursor> {
  items: T[];
  nextCursor: Cursor | null;
}
export interface ChatMessage {
  /** 同事间处理来信的轮次，私聊界面仅展示收发回执。 */
  teamReceiptOnly?: true;
  command?: import('./conversation-commands.ts').ConversationCommandMessage;
  inputContext?: import('./message-input-context.ts').MessageInputContext;
  /** 用户消息携带的附件，只含展示元数据。 */
  attachments?: import('./attachments.ts').MessageAttachment[];
  contextCompaction?: ContextCompactionProgress;
  source?: 'user' | 'command-notification';
  modelRequest?: ModelRetryState;
  messageId: string;
  sessionId: string;
  runId: string;
  sequence: number;
  role: 'user' | 'assistant';
  status: ChatMessageStatus;
  revision: number;
  preview: string;
  contentLength: number;
  createdAt: number;
  updatedAt: number;
  content: string;
  parts: ChatMessagePart[];
  /** 本轮运行中实际投递的用户引导，按分块位置插入过程区。 */
  steers?: import('./session-inputs.ts').DeliveredSteer[];
}
export interface ChatRun {
  conversationMode?: import('../conversation-modes').ActiveConversationMode;
  searchPlan?: import('./web-search.ts').SearchPlan | null;
  source?: 'user' | 'command-notification';
  shellSnapshot?: import('./commands.ts').ShellSnapshot | null;
  runId: string;
  workspaceRoot?: string | null;
  projectRoots?: string[] | null;
  workspaceId?: string | null;
  permissionMode?: PermissionMode | null;
  policyVersion?: number | null;
  sessionId: string;
  requestKey: string;
  inputMessageId: string;
  outputMessageId: string;
  modelRef: string | null;
  status: 'running' | 'completed' | 'cancelled' | 'failed' | 'interrupted';
  startedAt: number;
  finishedAt: number | null;
  errorCode: string | null;
}
export interface ChatModelSettings {
  maxOutputTokens?: number;
  temperature?: number;
}
export type ModelApiProtocol = 'chat-completions' | 'anthropic' | 'responses';
export type ModelInputModality = 'text' | 'image' | 'video' | 'audio' | 'pdf';
export type ModelCapabilitySupport = 'supported' | 'unsupported' | 'unknown';
export type ModelReasoningForm = 'effort' | 'toggle' | 'budget_tokens';
export type ModelReasoningCanDisable = 'yes' | 'no' | 'unknown';
export type ModelJsonValue =
  null | boolean | number | string | ModelJsonValue[] | { [key: string]: ModelJsonValue };
export type ModelJsonObject = { [key: string]: ModelJsonValue };
export interface ModelReasoningToggle {
  defaultLevel: 'on' | 'off';
  on: ModelJsonObject;
  off: ModelJsonObject;
  /** 模板开关仅适用于自定义兼容服务；该目录地址不能套用模板参数。 */
  customEndpointRequired?: string;
}
export type ModelReasoningMapping =
  'openai-effort' | 'anthropic-adaptive' | 'thinking-type' | 'enable-thinking' | 'custom';

/** 静态推理字段映射，绑定指定协议；不执行代码，由后台校验后用于实际请求。 */
export interface ModelReasoningOverride {
  protocol: ModelApiProtocol;
  levels: string[];
  defaultLevel: string;
  allowOff: boolean;
  mapping: ModelReasoningMapping;
  patches?: Record<string, ModelJsonObject>;
}

/** 缺省字段继承目录，保存覆盖值而非冻结整份目录快照。 */
export interface ModelMetadataOverrides {
  contextWindow?: number;
  input?: Partial<Record<ModelInputModality, boolean>>;
  nativeWebSearch?: boolean;
  structuredOutput?: boolean;
  reasoning?: ModelReasoningOverride;
}

export interface ChatModelOption {
  offeringId: string;
  providerId: string;
  providerName: string;
  modelId: string;
  modelName: string;
  modelFamily: string | null;
  apiModelId: string;
  defaultBaseURL: string | null;
  maxOutputTokens: number | null;
  contextWindow: number | null;
  supportsVision: boolean;
  supportsToolCalling?: boolean;
  inputModalities: ModelInputModality[];
  nativeWebSearch: ModelCapabilitySupport;
  structuredOutput: ModelCapabilitySupport;
  reasoningSupport: ModelCapabilitySupport;
  reasoningEfforts: string[];
  /** 特定协议只接受部分目录档位时，以该协议的子集为准。 */
  reasoningEffortsByProtocol?: Partial<Record<ModelApiProtocol, string[]>>;
  reasoningForms: ModelReasoningForm[];
  reasoningCanDisable: ModelReasoningCanDisable;
  /** 接入层核实的当前渠道模型开关映射；不代表其他协议或任意网关支持相同字段。 */
  reasoningToggles: Partial<Record<ModelApiProtocol, ModelReasoningToggle>>;
  temperatureSupport: ModelCapabilitySupport;
}

export interface ModelSettingsView {
  configured: boolean;
  offeringId: string | null;
  baseURL: string | null;
  settings: ChatModelSettings;
  activeProfileId: string | null;
  profiles: ModelServiceProfile[];
}

export interface ModelServiceProfile {
  profileId: string;
  name: string;
  providerId: string;
  protocol: ModelApiProtocol;
  defaultOfferingId: string;
  models: ModelProfileModel[];
  baseURL: string | null;
  /** 由插件动态托管的模型档案；只读连接，随插件启停自动上下线。 */
  source?: 'plugin';
  pluginId?: string;
  iconUrl?: string;
  connectionStatus?: 'loading' | 'ready' | 'offline' | 'error';
  connectionReason?: string;
}

export interface ModelProfileModel {
  offeringId: string;
  settings: ChatModelSettings;
  metadata?: ModelMetadataOverrides;
}

export interface ModelServiceChannel {
  providerId: string;
  name: string;
  runnable: boolean;
  /** 新建模型档案时的初始项：优先选择发布时间最新且状态为 active（可用）的模型。 */
  defaultOfferingId: string | null;
  defaultProtocol: ModelApiProtocol;
  /** 应用已支持的协议适配器；不表示渠道服务已提供或验证对应端点。 */
  runnableProtocols: ModelApiProtocol[];
  /** 仅包含目录已收录且协议明确匹配的地址；缺省项不可推导为支持该协议。 */
  protocolBaseURLs: Partial<Record<ModelApiProtocol, string>>;
  models: ChatModelOption[];
  source?: 'plugin';
  pluginId?: string;
  iconUrl?: string;
  connectionStatus?: 'loading' | 'ready' | 'offline' | 'error';
  connectionReason?: string;
}

export interface ModelServiceVendor {
  vendorId: string;
  name: string;
  aggregator?: boolean;
  channels: ModelServiceChannel[];
  source?: 'plugin';
  iconUrl?: string;
}

export interface SaveModelSettingsInput {
  profileId?: string;
  name?: string;
  makeActive?: boolean;
  providerId: string;
  protocol: ModelApiProtocol;
  defaultOfferingId: string;
  models: ModelProfileModel[];
  /** 空字符串表示沿用已保存密钥；从不通过读取接口返回密钥。 */
  apiKey?: string;
  baseURL?: string;
}

export interface StartChatRunInput {
  computerTicket?: string;
  inputContext?: import('./message-input-context.ts').MessageInputContext;
  /** 附件草稿与有序附件 ID；所有者由主进程按调用页面核对。 */
  attachmentDraftId?: string;
  attachmentIds?: string[];
  pluginTool?: string;
  conversationMode?: import('../conversation-modes').ActiveConversationMode;
  characterId?: string;
  workspaceId?: string | undefined;
  projectRevision?: number;
  permissionMode?: PermissionMode | undefined;
  sessionId: string | null;
  requestKey: string;
  content: string;
  /** 缺省使用映射默认档位或接口默认；显式值由后台对当前模型再次校验。 */
  reasoningLevel?: string | undefined;
}

export interface StartChatRunResult {
  session: ChatSession;
  run: ChatRun;
  inputMessage: ChatMessage;
  outputMessage: ChatMessage;
}

export interface ChatConversationSnapshot {
  sessionId: string;
  subscriptionId: string;
  epoch: string;
  sequence: number;
  messages: ChatPage<ChatMessage, ChatMessageCursor>;
  activeRun: ChatRun | null;
  /** 后台未确认结束时重载仍需显示核对提示，不把遗留 running 当成活跃句柄。 */
  errorCode?: string;
}

export interface ChatStreamFrame {
  contextCompaction?: ContextCompactionProgress;
  modelRequest?: ModelRetryState;
  type: 'message-stream';
  version: 1;
  epoch: string;
  subscriptionId: string;
  sessionId: string;
  runId: string;
  messageId: string;
  fromSequence: number;
  toSequence: number;
  chunks: UIMessageChunk[];
  /** 后台稳定身份与最终状态；组件不从 SDK 正文下标生成身份。 */
  parts: Omit<ChatMessagePart, 'text'>[];
  status: ChatMessageStatus;
  errorCode?: string;
}

export type ChatEvent =
  | { type: 'work-session-attention-changed' }
  | { type: 'team-notice-started'; sessionId: string; runId: string }
  | { type: 'team-office-activity-changed'; sessionId: string }
  | { type: 'team-skills-changed'; sessionId: string; characterId: string }
  | { type: 'team-letter-delivered'; sessionId: string; senderId: string; recipientId: string }
  | {
      type: 'session-title-changed';
      sessionId: string;
      conversationMode: import('../conversation-modes').ActiveConversationMode;
    }
  | { type: 'next-message-suggestion-invalidated'; sessionId: string; requestId: string }
  | ChatStreamFrame
  | {
      type: 'output-delta';
      sessionId: string;
      runId: string;
      messageId: string;
      /** UTF-16 字符偏移，与已加载的 JS 正文长度一致，用于快照和增量去重。 */
      offset: number;
      delta: string;
    }
  | {
      type: 'run-unconfirmed';
      sessionId: string;
      runId: string;
      messageId: string;
      errorCode: 'conversation-storage-failed';
    }
  | {
      /** 会话输入队列或引导投递已变化；界面据此重读快照。 */
      type: 'session-inputs-changed';
      sessionId: string;
    }
  | {
      type: 'run-finished';
      sessionId: string;
      runId: string;
      messageId: string;
      status: 'completed' | 'cancelled' | 'failed';
      errorCode?: string;
    };

export interface ChatApi {
  teamRoster(
    input: import('./team-messaging').TeamRosterRequest,
  ): Promise<import('./team-messaging').TeamRoster>;
  listTeamLetters(characterId: string): Promise<import('./team-messaging').TeamLetter[]>;
  getTeamOfficeSnapshot(): Promise<import('./team-office').TeamOfficeSnapshot>;
  listTeamDirectChats(): Promise<import('./team-direct').TeamDirectSummary[]>;
  previewTeamGithubSkill(
    input: import('./team-skills').PreviewGithubSkillInput,
  ): Promise<import('./team-skills').TeamGithubSkillPreview>;
  confirmTeamGithubSkill(
    input: import('./team-skills').ConfirmGithubSkillInput,
  ): Promise<import('./team-skills').TeamGithubSkillInstall>;
  listTeamSkills(characterId: string): Promise<string[]>;
  removeTeamSkill(input: { characterId: string; name: string }): Promise<string[]>;
  teamReplyModel(
    input: import('./team-direct').TeamReplyModelRequest,
  ): Promise<import('./team-direct').TeamReplyModelSelection | null>;
  listTeamWorkTasks(characterId: string): Promise<import('./team-work').TeamWorkTask[]>;
  getTeamWorkProject(characterId: string): Promise<Workspace | null>;
  setTeamWorkProject(input: import('./team-work').SetTeamWorkProject): Promise<Workspace | null>;
  startTeamDirectRun(
    input: import('./team-direct').TeamDirectSubmission,
  ): Promise<StartChatRunResult>;
  getCommandSettings(refresh?: boolean): Promise<import('./commands').CommandSettings>;
  saveCommandSettings(selected: string): Promise<import('./commands').CommandSettings>;
  saveDefaultPermission(mode: PermissionMode): Promise<PermissionMode>;
  listCommands(sessionId: string): Promise<import('./commands').CommandRecord[]>;
  /** 当前会话的待办清单；数据来自 session_todos，可跨重启重建。 */
  listSessionTodos(sessionId: string): Promise<import('./tools/todo').TodoItem[]>;
  controlCommand(input: {
    sessionId: string;
    input: import('./commands').JobInput;
  }): Promise<import('./commands').JobResult>;
  listModelAttempts(input: { sessionId: string; runId: string }): Promise<ModelAttemptSummary[]>;
  getModelAttempt(input: { sessionId: string; attemptId: string }): Promise<ModelAttempt | null>;
  /** 会话输入队列：入队、编辑、引导、停止与继续；返回动作结果与最新队列。 */
  sessionInput(
    input: import('./session-inputs').SessionInputRequest,
  ): Promise<import('./session-inputs').SessionInputResult>;
  /** 输入框附件：草稿归属调用页面，路径只在主进程的系统选择框内使用。 */
  attachmentCreateDraft(
    input: import('./attachments').CreateAttachmentDraftInput,
  ): Promise<{ draftId: string }>;
  attachmentPick(input: import('./attachments').AttachmentDraftInput): Promise<{
    attachments: import('./attachments').MessageAttachment[];
    errors: { name: string; code: string; message: string }[];
  }>;
  attachmentStageBytes(
    input: import('./attachments').StageAttachmentBytesInput,
  ): Promise<import('./attachments').MessageAttachment>;
  attachmentCancel(input: import('./attachments').AttachmentRefInput): Promise<void>;
  attachmentDiscardDraft(input: import('./attachments').AttachmentDraftInput): Promise<void>;
  attachmentListDraft(
    input: import('./attachments').AttachmentDraftInput,
  ): Promise<import('./attachments').MessageAttachment[]>;
  attachmentPreview(
    input: import('./attachments').AttachmentPreviewInput,
  ): Promise<import('./attachments').AttachmentPreview>;
  /** 本会话主请求的缓存用量；没有报告过正数缓存读写时为 null。 */
  getSessionCacheUsage(input: {
    sessionId: string;
  }): Promise<import('./model-attempts').SessionCacheUsage | null>;
  getUsageStats(
    input: import('./usage-stats').UsageStatsRequest,
  ): Promise<import('./usage-stats').UsageStatsSnapshot>;
  /** 按轮读取文件改动卡片；数据全部来自数据库，可跨重启重建。 */
  getFileChanges(
    input: import('./file-changes').FileChangeCardRequest,
  ): Promise<import('./file-changes').FileChangeCard>;
  /** 当前会话最近一轮有记录的文件改动；没有记录时返回 null。 */
  getLatestFileChanges(
    input: import('./file-changes').LatestFileChangesRequest,
  ): Promise<import('./file-changes').FileChangeCard | null>;
  /** 读取该轮已持久保存的文件快照差异；不读取磁盘当前内容。 */
  getFileChangeDiff(
    input: import('./file-change-diff').FileChangeDiffRequest,
  ): Promise<import('./file-change-diff').FileChangeDiff>;
  /** 撤销前的只读核对：检查这一轮现在能否安全退回。 */
  previewFileChangesRewind(
    input: import('./file-changes').FileChangePreviewRequest,
  ): Promise<import('./file-changes').FileChangePreview>;
  /** 执行整轮撤销；同 rewindId 重试幂等。 */
  rewindFileChanges(
    input: import('./file-changes').FileChangeRewindRequest,
  ): Promise<import('./file-changes').FileChangeRewind>;
  listQuestions(sessionId: string): Promise<import('./tools/ask').ToolQuestion[]>;
  continuePopQuiz(
    input: import('./tools/pop-quiz').ContinuePopQuizInput,
  ): Promise<import('./tools/ask').ToolQuestion>;
  answerQuestion(
    input: import('./tools/ask').AnswerQuestionInput,
  ): Promise<import('./tools/ask').ToolQuestion>;
  listApprovals(sessionId: string): Promise<ToolApproval[]>;
  decideApproval(input: { approvalId: string; approved: boolean }): Promise<ToolApproval>;
  mountApprovalCard(input: import('./approvals').ApprovalCardMount): Promise<boolean | undefined>;
  /** 工作区登记按会话模式分开：mode 决定读写哪一份项目列表。 */
  chooseWorkspace(
    draftId: string,
    mode?: import('../conversation-modes').ActiveConversationMode,
  ): Promise<Workspace | null>;
  openProjectEditor(formId: string): Promise<void>;
  pickProjectFolders(formId: string): Promise<string[]>;
  closeProjectEditor(formId: string): Promise<void>;
  saveProject(
    formId: string,
    input: ProjectEditorInput,
    mode: import('../conversation-modes').ActiveConversationMode,
  ): Promise<import('./workspaces.ts').ProjectEditorSaveResult>;
  getWorkspaces(
    mode?: import('../conversation-modes').ActiveConversationMode,
  ): Promise<WorkspaceSelection>;
  selectWorkspace(
    workspaceId: string,
    mode?: import('../conversation-modes').ActiveConversationMode,
  ): Promise<Workspace>;
  removeWorkspace(
    workspaceId: string,
    mode?: import('../conversation-modes').ActiveConversationMode,
  ): Promise<void>;
  setWorkspaceArchived(
    input: { workspaceId: string; archived: boolean },
    mode?: import('../conversation-modes').ActiveConversationMode,
  ): Promise<void>;
  setWorkspaceOrder(
    workspaceIds: string[],
    mode?: import('../conversation-modes').ActiveConversationMode,
  ): Promise<void>;
  setPermission(input: { sessionId: string; mode: PermissionMode }): Promise<ChatSession>;
  setReasoningLevel(input: { sessionId: string; level: string }): Promise<ChatSession>;
  getSandboxState(): Promise<SandboxState>;
  retrySandboxSetup(): Promise<SandboxState>;
  getToolResult(input: { sessionId: string; executionId: string }): Promise<ToolResult | null>;
  openConversation(input: {
    conversationMode?: import('../conversation-modes').ActiveConversationMode;
    sessionId: string;
    subscriptionId: string;
    limit?: number;
  }): Promise<ChatConversationSnapshot>;
  closeConversation(subscriptionId: string): Promise<void>;
  listSessions(input?: {
    conversationMode?: import('../conversation-modes').ActiveConversationMode;
    limit?: number;
    before?: ChatSessionCursor;
    archived?: boolean;
  }): Promise<ChatPage<ChatSession, ChatSessionCursor>>;
  listWorkSessionAttention(): Promise<WorkSessionAttention[]>;
  updateSessionSidebar(input: {
    sessionId: string;
    pinned?: boolean;
    title?: string;
    archived?: boolean;
    unread?: boolean;
  }): Promise<ChatSession>;
  listMessages(input: {
    sessionId: string;
    limit?: number;
    before?: ChatMessageCursor;
  }): Promise<ChatPage<ChatMessage, ChatMessageCursor>>;
  /** 从已完成的助手消息分出新会话，复制截至该消息的历史。 */
  branchConversation(input: {
    sessionId: string;
    messageId: string;
    title: string;
  }): Promise<ChatSession>;
  getConversationBranch(sessionId: string): Promise<ChatConversationBranch | null>;
  getSideChat(parentSessionId: string): Promise<ChatSideChat | null>;
  /** 先受理命令，再按持久回执执行；正文由目标会话接收。 */
  submitConversationCommand(
    input: import('./conversation-commands.ts').SubmitConversationCommandInput,
  ): Promise<import('./conversation-commands.ts').ConversationCommandReceipt>;
  getConversationCommand(input: {
    requestKey: string;
  }): Promise<import('./conversation-commands.ts').ConversationCommandReceipt | null>;
  listConversationCommands(input: {
    sourceSessionId: string;
  }): Promise<import('./conversation-commands.ts').ConversationCommandReceipt[]>;
  cancelConversationCommand(input: {
    requestKey: string;
  }): Promise<import('./conversation-commands.ts').ConversationCommandReceipt>;
  retryConversationCommand(input: {
    requestKey: string;
  }): Promise<import('./conversation-commands.ts').ConversationCommandReceipt>;
  /** 向主会话的侧聊提问；侧聊不开放工具，停止只取消侧聊自己的运行。 */
  startSideChatRun(input: StartSideChatRunInput): Promise<StartChatRunResult>;
  listChatModels(): Promise<ChatModelOption[]>;
  listModelServices(): Promise<ModelServiceVendor[]>;
  refreshPluginModelProvider(providerId: string): Promise<ModelSettingsView>;
  setPluginModelDefault(profileId: string, offeringId: string): Promise<ModelSettingsView>;
  onModelProvidersChanged(listener: () => void): () => void;
  getModelSettings(): Promise<ModelSettingsView>;
  saveModelSettings(input: SaveModelSettingsInput): Promise<ModelSettingsView>;
  selectModelProfile(profileId: string, offeringId?: string): Promise<ModelSettingsView>;
  removeModelProfile(profileId: string): Promise<ModelSettingsView>;
  startRun(input: StartChatRunInput): Promise<StartChatRunResult>;
  cancelRun(runId: string): Promise<void>;
  onChatEvent(listener: (event: ChatEvent) => void): () => void;
}
