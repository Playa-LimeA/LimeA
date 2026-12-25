import type { JsonValue } from './index.d.ts';
export interface PluginRunContext {
  runId: string;
  sessionId: string;
  mode: 'work' | 'chat' | 'learn' | 'group';
}
export interface PluginToolContext extends PluginRunContext {
  executionId: string;
  signal: AbortSignal;
  /** Host-projected actor for an admitted Companion Town tool call. */
  characterId?: string;
  /** The residency generation admitted for this run. */
  residentGeneration?: number;
  /** Interface 10 / 19: credential-injected requests, scoped to this admitted tool call. */
  connections?: import('./connections.d.ts').PluginConnections;
  /** Interface 8: isolated, host-managed model calls; never written to public chat. */
  privateModel?: import('./private-model.d.ts').PluginPrivateModel;
}
export interface PluginInteractionPolicy {
  /** Changes whenever a player move or decision changes the required model action. */
  revision: string;
  toolIds: string[];
  required: boolean;
  instruction: string;
}
export interface PluginTools {
  register(
    id: string,
    execute: (input: Record<string, JsonValue>, context: PluginToolContext) => Promise<JsonValue>,
  ): () => void;
  /** Only available during directly submitted desktop main chat/work runs. */
  registerForUserRun?: PluginTools['register'];
  /** At most one interactive plugin can own a run. State belongs in plugin storage. */
  interaction(hooks: {
    policy(context: PluginRunContext): Promise<PluginInteractionPolicy | null>;
    finished(context: PluginRunContext): Promise<void>;
  }): () => void;
}
