import type { ModelMessage } from 'ai';

export type ModelFailureCode =
  | 'invalid-request'
  | 'streaming-unavailable'
  | 'api-error'
  | 'invalid-response'
  | 'unexpected-output'
  | 'request-failed';

export type ModelEvent =
  | { type: 'text-start'; id: string }
  | { type: 'reasoning-start'; id: string }
  | { type: 'text-end'; id: string }
  | { type: 'reasoning-end'; id: string }
  | { type: 'text-delta'; delta: string; id?: string }
  | { type: 'reasoning-delta'; delta: string; id: string }
  | { type: 'finish' }
  | { type: 'aborted'; reason: 'cancelled' | 'timeout' }
  | { type: 'error'; code: ModelFailureCode };

/** 已配置好的单次调用。实现必须响应取消；凭据及供应商对象不进入核心。 */
export interface ModelDriver {
  stream(input: {
    messages: readonly ModelMessage[];
    signal: AbortSignal;
  }): AsyncIterable<ModelEvent>;
}
