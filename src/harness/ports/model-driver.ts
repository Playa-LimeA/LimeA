import type { ModelMessage } from 'ai';
import type { ToolDefinition } from './tool.ts';
import type { JsonValue } from '../../shared/contracts/json.ts';
import type { ModelImageRoute } from './image-request.ts';
import type {
  ModelAttempt,
  ModelFailure,
  ModelResponse,
  ModelRetryState,
} from '../../shared/contracts/model-attempts.ts';

export interface ModelRetryPlan {
  state: ModelRetryState;
  waitUntil: number;
}
export interface ModelAttemptLifecycle {
  signal: AbortSignal;
  maxAttempts: number;
  beforeAttempt(
    attempt: number,
    model: Pick<
      ModelAttempt,
      | 'providerId'
      | 'providerName'
      | 'modelId'
      | 'modelName'
      | 'protocol'
      | 'contextBreakdown'
      | 'skillPreloadTokens'
      | 'maxOutputTokens'
      | 'reasoningRecoveryAllowed'
    >,
  ): Promise<{ state: ModelRetryState; timeoutMs: number }>;
  commitOutput(kind?: 'reasoning' | 'other'): Promise<void>;
  finishAttempt(result: {
    status: 'succeeded' | 'failed' | 'cancelled' | 'timeout';
    response: ModelResponse;
    failure: ModelFailure | null;
    usage?: import('../../shared/contracts/model-attempts.ts').ModelTokenUsage | null;
    finishReason?: string | null;
    rawFinishReason?: string | null;
  }): Promise<ModelRetryState>;
  prepareRetry(): Promise<ModelRetryPlan | null>;
  finishRetries(): Promise<ModelRetryState | null>;
}

export type ModelFailureCode =
  | 'invalid-request'
  | 'streaming-unavailable'
  | 'api-error'
  | 'invalid-response'
  | 'unexpected-output'
  | 'request-failed'
  | 'model-output-limit'
  | 'model-empty-response'
  | 'model-output-blocked'
  | 'model-output-limit-unknown'
  | 'skill-preload-invalidated'
  | 'tools-unavailable';

export type ModelEvent =
  | {
      type: 'native-search';
      observation: import('../../shared/contracts/tools/web-search.ts').NativeSearchObservation;
    }
  | {
      type:
        | 'model-attempt-started'
        | 'model-attempt-finished'
        | 'model-retry-scheduled'
        | 'model-retry-stopped';
      state: ModelRetryState;
    }
  | { type: 'text-start'; id: string }
  | { type: 'reasoning-start'; id: string }
  | { type: 'text-end'; id: string }
  | { type: 'reasoning-end'; id: string }
  | { type: 'text-delta'; delta: string; id?: string }
  | { type: 'reasoning-delta'; delta: string; id: string }
  | { type: 'tool-input-start'; id: string; name: string }
  | { type: 'tool-input-delta'; id: string; delta: string }
  | { type: 'tool-input-end'; id: string }
  | { type: 'tool-call'; id: string; name: string; input: unknown; invalid?: boolean }
  | {
      type: 'finish';
      finishReason?: string;
      rawFinishReason?: string;
      toolCalls?: boolean;
      responseMessages?: ModelMessage[];
      usage?: import('../../shared/contracts/model-attempts.ts').ModelTokenUsage;
    }
  | { type: 'aborted'; reason: 'cancelled' | 'timeout' }
  | {
      type: 'error';
      code: ModelFailureCode;
      retryable?: boolean;
      /** 失败也可带结束事实，供请求记录保存，不代表本步骤完成。 */
      finishReason?: string;
      rawFinishReason?: string;
      usage?: import('../../shared/contracts/model-attempts.ts').ModelTokenUsage;
    };

/** 已配置好的单次调用。实现必须响应取消；凭据及供应商对象不进入核心。 */
export interface ContextAdditions {
  instructionSuffix: string;
  /** 用户级外部参考；驱动将其文本并入本步最近一条用户消息的开头，不追加在请求末尾。 */
  appendedMessages: readonly ModelMessage[];
  receipt: {
    snapshotId: string;
    omitted: readonly string[];
    details: Readonly<Record<string, JsonValue>>;
  };
}
export type PrepareModelContext = (input: {
  messages: readonly ModelMessage[];
  instructions: string;
  profileInstruction: string;
  tools: readonly ToolDefinition[];
  contextWindow: number | null;
  outputReserve: number;
  signal: AbortSignal;
  estimate: (additions: ContextAdditions) => Promise<number | null>;
}) => Promise<ContextAdditions>;

export type SkillPreloadMessage = Extract<ModelMessage, { role: 'user' }>;

export interface MaterializedSkillPreload {
  message: SkillPreloadMessage;
  revalidate(signal: AbortSignal): Promise<void>;
  activate?: (signal: AbortSignal) => void | Promise<void>;
}

export interface SkillPreloadCandidate {
  name: string;
  preview: SkillPreloadMessage;
  materialize(signal: AbortSignal): Promise<MaterializedSkillPreload>;
}

export interface SkillPreloadPlan {
  candidates: readonly SkillPreloadCandidate[];
  notices: readonly SkillPreloadMessage[];
}

export interface ModelDriver {
  computerRoute?: string;
  modelId?: string;
  contextWindow?: number | undefined;
  maxOutputTokens?: number | undefined;
  /** 压缩时预留的空间，与请求允许的最大输出分开。 */
  contextOutputReserve?: number;
  /** Input budget occupied by the group's system instructions and available tool definition. */
  groupPromptTokens?: number;
  groupToolNames?: readonly string[];
  searchPlan?: import('../../shared/contracts/web-search.ts').SearchPlan;
  supportsRequestRetry?: boolean;
  toolsSupported?: boolean;
  imageInputSupported?: boolean;
  imageRoute?: ModelImageRoute;
  stream(input: {
    /** 宿主内部的会话或独立任务标识，仅用于需要会话路由的协议适配。 */
    sessionId?: string;
    computerGate?: () => Promise<void>;
    /** 只随本次请求发送的内容（屏幕画面与笔记）：计入预算，不进上下文整理和回执。 */
    volatileMessages?: readonly ModelMessage[];
    messages: readonly ModelMessage[];
    /**
     * 本步追加的运行时提示（设备时间、命令环境等）在 messages 中的起点。
     * 只说明之前的消息不含每步重新生成的内容，不承诺与上次请求一致。
     */
    runtimeSuffixStart?: number;
    /** 原始的本轮用户输入或最近一条已冻结的用户补充消息。 */
    humanPrompt?: string;
    skillPreload?: SkillPreloadPlan;
    onSkillPreloadPrepared?: (input: { messages: readonly ModelMessage[]; tokens: number }) => void;
    /** 本轮项目约定及当前用户输入在请求副本中的位置。 */
    projectInstructions?: { text: string; userMessageIndex: number };
    signal: AbortSignal;
    /** 内核按本次请求内容确定的总时限，包含连接、输出与重试等待。 */
    timeoutMs?: number;
    attemptLifecycle?: ModelAttemptLifecycle;
    prepareContext?: PrepareModelContext;
    onContextPrepared?: (input: {
      messages: readonly ModelMessage[];
      receipt: ContextAdditions['receipt'];
    }) => void;
    tools?: readonly ToolDefinition[];
    allowToolCalls?: boolean;
    exclusiveTools?: boolean;
    interactionInstructions?: string;
    toolChoice?: { type: 'tool'; toolName: string };
    /** 摘要请求不注册任何本地或供应商托管工具。 */
    contextSummary?: boolean;
    /** Isolated plugin task: no host/workspace instructions or public history. */
    privateTask?: { inheritCharacter: boolean };
    /** 仅摘要调用可覆盖输出预算，不影响用户配置的正常回答长度。 */
    summaryMaxOutputTokens?: number;
    workspaceRoot?: string;
  }): AsyncIterable<ModelEvent>;
}
