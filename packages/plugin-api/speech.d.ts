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
export interface AbilityPluginContext {
  webSearch: import('./index.d.ts').SearchPluginContext['webSearch'];
  speech: { register(provider: SpeechChannelProvider): () => void };
  onDispose(dispose: () => void | Promise<void>): void;
}
