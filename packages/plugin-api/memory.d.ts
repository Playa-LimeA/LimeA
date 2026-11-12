/** Read-side historical references. This grants no access to host memory or chat history. */
export type MemorySource = 'profile' | 'workspace' | 'character';
export interface MemoryDeclaration {
  sources: MemorySource[];
  suppress: MemorySource[];
}
export interface MemoryContribution {
  source: MemorySource;
  text: string;
}
export interface MemoryRequest {
  stepId: string;
  mode: 'work' | 'chat' | 'learn';
  scopes: { source: MemorySource; key: string }[];
}
export interface MemoryProvider {
  contribute(
    request: MemoryRequest,
    signal: AbortSignal,
  ): Promise<{ contributions: MemoryContribution[] }>;
}
export interface PluginMemory {
  register(provider: MemoryProvider): () => void;
}
