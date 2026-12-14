export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export interface PublicSearchConfig {
  endpoint: string;
  credentialConfigured: boolean;
  options: Readonly<Record<string, JsonValue>>;
}
export interface SearchSource {
  title: string;
  url: string;
  snippet?: string;
}
export type ProviderAvailability =
  { status: 'ready' } | { status: 'unconfigured' | 'invalid'; reason: string };
export interface ScopedSearchHttpClient {
  post(path: string, body: JsonValue, headers?: Readonly<Record<string, string>>): Promise<unknown>;
}
export interface WebSearchProvider {
  id: string;
  name: string;
  checkConfig(config: PublicSearchConfig): ProviderAvailability;
  search(
    request: { query: string; maxResults: number; language?: string },
    context: {
      signal: AbortSignal;
      options: Readonly<Record<string, JsonValue>>;
      credentials: { getApiKey(): Promise<string | null> };
      http: ScopedSearchHttpClient;
    },
  ): Promise<{ sources: SearchSource[]; requestId?: string; truncated?: boolean }>;
}
export interface SearchPluginContext {
  webSearch: { register(provider: WebSearchProvider): () => void };
  onDispose(dispose: () => void | Promise<void>): void;
}

export type * from './speech.d.ts';
export type * from './storage.d.ts';

export type * from './tools.d.ts';
export type * from './private-model.d.ts';
export type * from './memory.d.ts';
export type * from './town-events.d.ts';
export type * from './model-providers.d.ts';

export type {
  PluginConnections,
  ConnectionHttpRequest,
  ConnectionHttpResponse,
  PluginConnectionView,
  PageConnections,
  ConnectionPageAction,
} from './connections.d.ts';
