import type { ModelMessage } from 'ai';
import type { PermissionMode } from '../../shared/contracts/workspaces.ts';
import type { ContextCompactionProgress } from '../../shared/contracts/context-compaction.ts';
import type { TeamLocalReadTool } from '../../shared/contracts/team-notice.ts';
import type { ModelDriver } from '../ports/model-driver.ts';
import type { RunRecord, RunStore } from '../ports/run-store.ts';
import type { RunCoordination } from '../ports/run-coordination.ts';
import type { RunEvent } from '../ports/run-events.ts';
import type { ModelAttemptStore } from '../ports/model-attempt-store.ts';
import type { ModelImageRoute } from '../ports/image-request.ts';
import type { ToolDefinition, ToolScope } from '../ports/tool.ts';
import type { ToolExecution, ToolStore } from '../ports/tool-store.ts';
import type { ExternalStopDisposition } from '../../shared/contracts/team-work.ts';
import type { BeginRun } from '../ports/run-store.ts';
import type { ExecutionOutcome } from './run-outcome.ts';

export interface RunContextToolRef {
  messageIndex: number;
  executionId: string;
  toolName: string;
  callId: string;
}

/** 当前运行内一个已结束模型步骤对应的模型消息区间。 */
export interface RunContextUnit {
  stepId: string;
  start: number;
  end: number;
  throughPartOrdinal: number;
  tools: RunContextToolRef[];
}

export interface MaintainContextInput {
  runId: string;
  sessionId: string;
  inputMessageId: string;
  model: ModelDriver;
  signal: AbortSignal;
  messages: readonly ModelMessage[];
  historyLength: number;
  inputContent: import('ai').UserModelMessage['content'];
  units: readonly RunContextUnit[];
  observedTokens?: number;
  observedSkillTokens: number;
  skillContextTokens: number;
  preferences?: import('../../shared/contracts/model-preferences.ts').ModelPreferences;
  modelBudget: import('../../shared/contracts/tools/model-view.ts').ToolResultModelBudget;
  reportContextCompaction: (state: ContextCompactionProgress) => void;
}

export interface MaintainContextResult {
  messages: readonly ModelMessage[];
  historyLength: number;
  units: readonly RunContextUnit[];
  observedTokens?: number;
  modelBudget: import('../../shared/contracts/tools/model-view.ts').ToolResultModelBudget;
}

export interface StartRun {
  conversationCommand?: { requestKey: string; attempt: number };
  teamGroupReply?: import('../../shared/contracts/team-group.ts').TeamGroupRunRef;
  /** Set only by the internal group admission path for a user-originated group message. */
  allowGroupSchedule?: boolean;
  allowGroupPlugins?: true;
  teamWorkSelection?: import('../../shared/contracts/team-work.ts').TeamWorkSelection;
  teamWorkTaskId?: string;
  externalAuthorizationId?: string;
  inputContext?: import('../../shared/contracts/message-input-context.ts').MessageInputContext;
  /** 应用层从可见正文和持久任务上下文生成的模型输入。 */
  modelContent?: string;
  /**
   * 与用户消息同事务绑定的附件：普通发送来自草稿（所有者键由主进程给出），
   * 队列派发来自待发项（与领取队首同事务）。
   */
  attachments?:
    | {
        draftId: string;
        ownerKey: string;
        attachmentIds: string[];
        sha256?: Record<string, string>;
      }
    | { queued: true; attachmentIds: string[]; sha256?: Record<string, string> };
  /**
   * 运行提交后按已提交的输入消息装载当前用户消息（含附件）；结果同时用于上下文估算与追加。
   * 未提供时沿用 modelContent ?? content。
   */
  loadInputMessage?: (
    inputMessageId: string,
    scope: { runId: string; model: ModelDriver; signal: AbortSignal },
  ) => Promise<import('ai').UserModelMessage['content']>;
  agentTaskId?: string;
  origin?: 'automation' | 'plugin';
  /** 普通排队派发的领取条件，随运行创建同事务核对。 */
  queuedInput?: { inputId: string; version: number; generation: number };
  /** 普通用户发送：会话已有排队消息时拒绝越过队列。 */
  queueGate?: true;
  admitted?: (run: RunRecord, signal?: AbortSignal) => Promise<void>;
  /** 正式历史准备完成后可读取本轮项目约定，独立模型任务不继承。 */
  getProjectInstructions?: () => Promise<string | undefined> | undefined;
  /** 已取得运行权后的应用前置步骤；本地完成无需进入普通模型循环。 */
  beforeReply?: (
    run: RunRecord,
    context: Parameters<StartRun['loadHistory']>[1],
  ) => Promise<{ kind: 'reply' } | { kind: 'complete'; content: string } | { kind: 'cancelled' }>;
  requiredTool?: string;
  conversationMode?: import('../../shared/conversation-modes.ts').ActiveConversationMode;
  characterId?: string;
  /** step 边界重建 Driver：stepOrdinal=0 在首步前调用，其后每个 step 开头再调用一次。 */
  prepareModel?: (
    runId: string,
    searchPlan?: NonNullable<RunRecord['searchPlan']>,
    stepOrdinal?: number,
    groupPluginTools?: readonly ToolDefinition[],
  ) => Promise<ModelDriver>;
  /** 本轮生效的思考档位；由存储层固化进会话，作为后续轮次的会话活值。 */
  reasoningLevel?: string;
  shellSnapshot?: import('../../shared/contracts/commands.ts').ShellSnapshot;
  source?: 'user' | 'command-notification';
  notificationExecutions?: string[];
  sessionId: string;
  title?: string;
  requestKey: string;
  content: string;
  /** 会话应用层确认原始 content 来自已准入的人类消息。 */
  humanInput?: true;
  modelRef: string;
  loadHistory: (
    inputMessageId: string,
    context: {
      runId: string;
      model: ModelDriver;
      signal: AbortSignal;
      reportContextCompaction: (state: ContextCompactionProgress) => void;
      observedTokens?: number;
      additionalTokens?: number;
      skillContextTokens?: number;
      preferences?: import('../../shared/contracts/model-preferences.ts').ModelPreferences;
      /** 已装载的当前用户消息，供上下文估算使用。 */
      inputContent?: import('ai').UserModelMessage['content'];
    },
  ) => Promise<readonly ModelMessage[]>;
  /** 每个模型步骤前的上下文压力维护（裁剪、历史压缩、步骤级检查点）。 */
  maintainContext?: (input: MaintainContextInput) => Promise<MaintainContextResult | undefined>;
  model: ModelDriver;
  workspaceRoot?: string;
  workspaceId?: string;
  projectRevision?: number;
  selectedProjectRevision?: number;
  pinnedProject?: true;
  permissionMode?: PermissionMode;
  createSession?: boolean;
}

export interface ExternalExecutionContext {
  run: RunRecord;
  content: string;
  signal: AbortSignal;
  stopPending: AbortSignal;
  integrityLost: AbortSignal;
  appendText(text: string): void;
  appendReasoning(text: string): void;
  storageUnconfirmed(): void;
}

export type StartExternalRun = Pick<
  BeginRun,
  | 'sessionId'
  | 'requestKey'
  | 'content'
  | 'title'
  | 'teamWorkTaskId'
  | 'externalAuthorizationId'
  | 'createSession'
> & {
  externalWorkBinding: NonNullable<BeginRun['externalWorkBinding']>;
  execute(context: ExternalExecutionContext): Promise<ExecutionOutcome>;
  requestStop(runId: string): Promise<ExternalStopDisposition>;
};

export interface RunControllerOptions {
  groupScheduleTool?: ToolDefinition;
  groupPluginDefinitions?: (run: RunRecord) => Promise<readonly ToolDefinition[]>;
  finishGroupPlugins?: (run: RunRecord) => Promise<void>;
  prepareModelContext?: (
    run: RunRecord,
    stepId: string,
  ) => import('../ports/model-driver.ts').PrepareModelContext;
  onModelContextPrepared?: (
    run: RunRecord,
    stepId: string,
    receipt: import('../ports/model-driver.ts').ContextAdditions['receipt'],
  ) => void;
  coordination?: RunCoordination;
  attempts?: ModelAttemptStore;
  retryPolicy?: { timeoutMs?: number; baseDelayMs?: number };
  readModelPreferences?: () => Promise<
    import('../../shared/contracts/model-preferences.ts').ModelPreferences
  >;
  store: RunStore;
  emit: (event: RunEvent) => void;
  onDiagnostic?: (event: string, detail: unknown) => void;
  tools?: {
    definitions: readonly ToolDefinition[];
    teamWorkAskDefinition?: ToolDefinition;
    teamSkillDefinition?: (run: RunRecord) => Promise<ToolDefinition | undefined>;
    teamReadDefinitions?: Partial<Record<TeamLocalReadTool, ToolDefinition | undefined>>;
    teamReadResult?: (run: RunRecord) => Promise<boolean>;
    memoryWriteTool?: (
      run: RunRecord,
    ) => Promise<import('../../shared/contracts/tools/memory.ts').MemoryWriteTool | null>;
    imageGenerationDefinition?: (runId: string) => Promise<ToolDefinition | undefined>;
    computerOffer?: (
      runId: string,
    ) => { definition: ToolDefinition; required: boolean } | undefined;
    computerDefinitions?: (runId: string) => ToolDefinition[] | undefined;
    dynamicDefinitions?: (
      run: RunRecord,
    ) => readonly ToolDefinition[] | Promise<readonly ToolDefinition[]>;
    interactionPolicy?: (run: RunRecord) => Promise<{
      revision: string;
      toolNames: string[];
      required: boolean;
      instruction: string;
    } | null>;
    finished?: (run: RunRecord) => Promise<void>;
    store: ToolStore;
    readToolEffectStatus?: (
      executionId: string,
      source: string,
    ) => Promise<
      'not-sent' | 'pending' | 'responded' | 'completed' | 'failed' | 'unknown' | 'resolved' | null
    >;
    readConnectionWriteStatus?: (
      executionId: string,
    ) => Promise<'pending' | 'completed' | 'failed' | 'unknown' | 'resolved' | null>;
    modelContext?: (
      run: RunRecord,
      definitions: readonly ToolDefinition[],
    ) => Promise<readonly ModelMessage[]>;
    prepareSkillContext?: (
      run: RunRecord,
      input: { texts: readonly string[]; signal: AbortSignal },
    ) => Promise<import('../ports/model-driver.ts').SkillPreloadPlan | undefined>;
    skillToolCommitted?: (
      run: RunRecord,
      result: import('../../shared/contracts/tools/skill.ts').SkillResult,
      signal: AbortSignal,
    ) => void | Promise<void>;
    projectMessages?: (
      run: RunRecord,
      messages: readonly ModelMessage[],
    ) => Promise<readonly ModelMessage[]>;
    modelAttempt?: (
      run: RunRecord,
      attemptId: string,
      messages: readonly ModelMessage[],
    ) => Promise<void>;
    prepareModelMessages?: (
      run: RunRecord,
      messages: readonly ModelMessage[],
      signal: AbortSignal,
      imageInputSupported: boolean,
      imageRoute?: ModelImageRoute,
    ) => Promise<readonly ModelMessage[]>;
    authorize?: (
      run: RunRecord,
      record: ToolExecution,
      signal: AbortSignal,
      onPending: () => Promise<void>,
      definition: ToolDefinition,
    ) => Promise<ToolScope>;
    acquireWrite?: (
      run: RunRecord,
      tool: ToolExecution,
      signal: AbortSignal,
    ) => Promise<() => void>;
    release?: (runId: string) => void;
  };
}
export type RunTools = NonNullable<RunControllerOptions['tools']>;
export type RunTrace = (event: string, detail?: Record<string, unknown>) => void;
