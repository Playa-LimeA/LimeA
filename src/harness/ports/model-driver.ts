import type { ModelMessage } from 'ai';
import type { ToolDefinition } from './tool.ts';

export type ModelFailureCode =
  | 'invalid-request'
  | 'streaming-unavailable'
  | 'api-error'
  | 'invalid-response'
  | 'unexpected-output'
  | 'request-failed'
  | 'tools-unavailable';

export type ModelEvent =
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
  | { type: 'finish'; toolCalls?: boolean; responseMessages?: ModelMessage[] }
  | { type: 'aborted'; reason: 'cancelled' | 'timeout' }
  | { type: 'error'; code: ModelFailureCode };

/** 已配置好的单次调用。实现必须响应取消；凭据及供应商对象不进入核心。 */
export interface ModelDriver {
  toolsSupported?: boolean;
  stream(input: {
    messages: readonly ModelMessage[];
    signal: AbortSignal;
    tools?: readonly ToolDefinition[];
    allowToolCalls?: boolean;
    workspaceRoot?: string;
  }): AsyncIterable<ModelEvent>;
}
