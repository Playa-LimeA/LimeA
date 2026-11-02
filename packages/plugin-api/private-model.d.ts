import type { JsonValue } from './index.d.ts';
export interface PluginPrivateModelRequest {
  /** No conversation history is inherited. Only the configured character is optional. */
  inheritCharacter: boolean;
  prompt: string;
  outputSchema: Record<string, JsonValue>;
  image?: { dataUrl: string; width: number; height: number };
}
export interface PluginPrivateModelResult {
  value: JsonValue;
  usage: JsonValue;
}
export interface PluginPrivateModel {
  readonly imageInputSupported: boolean;
  /** Only valid during this tool execution. Journal intent/results in plugin storage. */
  request(
    input: PluginPrivateModelRequest,
    signal?: AbortSignal,
  ): Promise<PluginPrivateModelResult>;
}
