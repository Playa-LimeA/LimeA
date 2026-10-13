export type ChatMessageStatus = 'partial' | 'complete' | 'interrupted';
export interface ChatSession {
  sessionId: string;
  title: string;
  preview: string;
  createdAt: number;
  updatedAt: number;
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
}
export interface ChatRun {
  runId: string;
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
  inputModalities: ModelInputModality[];
  nativeWebSearch: ModelCapabilitySupport;
  structuredOutput: ModelCapabilitySupport;
  reasoningSupport: ModelCapabilitySupport;
  reasoningEfforts: string[];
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
}

export interface ModelServiceVendor {
  vendorId: string;
  name: string;
  channels: ModelServiceChannel[];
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

export type ChatEvent =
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
      type: 'run-finished';
      sessionId: string;
      runId: string;
      messageId: string;
      status: 'completed' | 'cancelled' | 'failed';
      errorCode?: string;
    };

export interface ChatApi {
  listSessions(input?: {
    limit?: number;
    before?: ChatSessionCursor;
  }): Promise<ChatPage<ChatSession, ChatSessionCursor>>;
  listMessages(input: {
    sessionId: string;
    limit?: number;
    before?: ChatMessageCursor;
  }): Promise<ChatPage<ChatMessage, ChatMessageCursor>>;
  listChatModels(): Promise<ChatModelOption[]>;
  listModelServices(): Promise<ModelServiceVendor[]>;
  getModelSettings(): Promise<ModelSettingsView>;
  saveModelSettings(input: SaveModelSettingsInput): Promise<ModelSettingsView>;
  selectModelProfile(profileId: string, offeringId?: string): Promise<ModelSettingsView>;
  removeModelProfile(profileId: string): Promise<ModelSettingsView>;
  startRun(input: StartChatRunInput): Promise<StartChatRunResult>;
  cancelRun(runId: string): Promise<void>;
  onChatEvent(listener: (event: ChatEvent) => void): () => void;
}
