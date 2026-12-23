import type { JsonValue } from './index.d.ts';

export type SpeechLabelDeclaration = string | { default: string; zh?: string; en?: string };
export interface SpeechFieldDeclaration {
  key: string;
  type: 'text' | 'textarea' | 'secret' | 'number' | 'select' | 'toggle' | 'file';
  label: SpeechLabelDeclaration;
  description?: SpeechLabelDeclaration;
  group?: SpeechLabelDeclaration;
  default?: string | number | boolean;
  required?: boolean;
  min?: number;
  max?: number;
  step?: number;
  maxLength?: number;
  choices?: { value: string; label: SpeechLabelDeclaration }[];
  visibleWhen?: { field: string; equals: string | number | boolean };
}
export interface SpeechChannelDescriptor {
  id: string;
  name: SpeechLabelDeclaration;
  serviceType: 'cloud' | 'local';
  serviceIdentity: string;
  schemaVersion: number;
  fields: SpeechFieldDeclaration[];
  voiceField?: string;
  modelField?: string;
  scopeFields?: string[];
  icon?: string;
  panel?: string;
  capabilities: {
    streaming?: boolean;
    listVoices?: boolean;
    listModels?: boolean;
    uploadReference?: boolean;
    cloneVoice?: boolean;
  };
  actions?: {
    name: string;
    label: SpeechLabelDeclaration;
    readOnly: boolean;
    timeoutMs: number;
    maxInputBytes: number;
    maxOutputBytes: number;
  }[];
}
export interface AbilityPluginManifest {
  id: string;
  name: string;
  version: string;
  apiVersion: 2;
  hostVersion: string;
  entry: string;
  providers?: { id: string; name: string }[];
  speech?: SpeechChannelDescriptor[];
  resources?: string[];
}

export type SpeechOptions = Readonly<Record<string, JsonValue>>;
export interface PublicSpeechConfiguration {
  configurationId: string;
  revision: number;
  schemaVersion: number;
  options: SpeechOptions;
  credentials: Readonly<Record<string, boolean>>;
}
export type SpeechConfigValidation =
  { status: 'ready' } | { status: 'unconfigured' | 'invalid'; fields?: Record<string, string> };
export interface SpeechOperationContext {
  signal: AbortSignal;
  configuration: PublicSpeechConfiguration;
  credentials: { get(name: string): Promise<string | null> };
  /** Opaque references originate from the host file picker, never from arbitrary UI paths. */
  reportProgress(progress: { fraction?: number; message?: string }): void;
  files: { read(reference: string): Promise<{ bytes: Uint8Array; name: string }> };
}
export interface SpeechChannelProvider {
  id: string;
  checkConfig(config: PublicSpeechConfiguration): SpeechConfigValidation;
  validateConfig(config: PublicSpeechConfiguration): SpeechConfigValidation;
  migrateConfig?(options: SpeechOptions, fromVersion: number): SpeechOptions;
  synthesize(
    input: { text: string; streaming: boolean; onChunk(chunk: Uint8Array): void },
    context: SpeechOperationContext,
  ): Promise<{ audio: Uint8Array; format: 'mp3' | 'wav' }>;
  listVoices?(context: SpeechOperationContext): Promise<
    {
      voiceId: string;
      name: string;
      kind: 'system' | 'cloned' | 'generated' | 'other';
      description: string[];
      createdTime: string | null;
    }[]
  >;
  listModels?(context: SpeechOperationContext): Promise<{ value: string; label: string }[]>;
  uploadReference?(
    input: { reference: string },
    context: SpeechOperationContext,
  ): Promise<{ fileId: string; name: string }>;
  cloneVoice?(
    input: { fileId: string; voiceId: string; text: string },
    context: SpeechOperationContext,
  ): Promise<{ voiceId: string }>;
  actions?: Readonly<
    Record<
      string,
      {
        validateInput(input: JsonValue): boolean;
        validateOutput(output: unknown): boolean;
        run(input: JsonValue, context: SpeechOperationContext): Promise<JsonValue>;
      }
    >
  >;
}
export interface PluginFileFilter {
  name: string;
  extensions: string[];
}
export type PluginDialogResult = { status: 'canceled' } | { status: 'selected'; path: string };
/** Available to v18 plugins declaring a window on hosts supporting scoped commands. */
export interface PluginWindowHost {
  /** Opaque installation and package identity. Never use it as a credential. */
  readonly installationKey: string;
  /** Aborted on revocation of this activation, independent of window visibility. */
  readonly signal: AbortSignal;
  registerCommand(
    windowId: string,
    method: string,
    handler: (payload?: JsonValue) => unknown,
  ): () => void;
}
export interface AbilityPluginContext {
  readonly windowHost?: PluginWindowHost;
  /** Interface version 14, only when the manifest declares memory contributions. */
  memory?: import('./memory.d.ts').PluginMemory;
  canvas?: { validate(value: unknown): import('./canvas.d.ts').CanvasDocument };
  /** 可选的宿主图像服务。只接收图片字节（最多 32 MiB / 64 MP），不读取路径。
   * 返回不超过 320×180 / 128 KiB 的静态 WebP data URL；不支持或损坏时返回 null。
   */
  images?: { thumbnail(source: Uint8Array): Promise<string | null> };
  tools: import('./tools.d.ts').PluginTools;
  sessions: { isRunning(sessionId: string): Promise<boolean> };
  /** Host character metadata scoped to Companion Town's resident roster. */
  townCharacters?: {
    list(characterIds: readonly string[]): Promise<{ characterId: string; name: string }[]>;
    onDeleted(listener: () => void | Promise<void>): () => void;
  };
  /** Interface version 16, only for chat.town declaring character:town-events. */
  townEvents?: import('./town-events.d.ts').PluginTownEvents;
  /** 宿主管理的独立数据库、迁移和连接生命周期。 */
  storage: import('./storage.d.ts').PluginStorage;
  webSearch: import('./index.d.ts').SearchPluginContext['webSearch'];
  speech: { register(provider: SpeechChannelProvider): () => void };
  /** Interface version 17: 动态模型渠道注册，仅在清单声明 modelProviders 时可用。 */
  modelProviders?: {
    register(provider: import('./model-providers.d.ts').ModelProviderPluginHandler): () => void;
  };
  /** 渲染侧可调用的插件命令：方法名自动限定在本插件 ID 命名空间内。 */
  commands: {
    register(
      method: string,
      handler: (payload?: import('./index.d.ts').JsonValue) => unknown,
    ): () => void;
  };
  /** 宿主内置文件选择对话框：路径只能来自用户在对话框中的选择，不经过渲染进程。 */
  dialog: { pickFile(filters: PluginFileFilter[]): Promise<PluginDialogResult> };
  /** 宿主分配的插件数据目录（按插件 ID 隔离），插件可自由读写。 */
  dataDirectory: string;
  onDispose(dispose: () => void | Promise<void>): void;
}
