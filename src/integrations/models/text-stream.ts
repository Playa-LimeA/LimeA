import {
  APICallError,
  InvalidPromptError,
  InvalidResponseDataError,
  streamText,
  type FinishReason,
  type LanguageModelUsage,
  type ModelMessage,
} from 'ai';
import type { ModelBinding } from './model-factory.ts';

export interface ModelTextRequest {
  binding: ModelBinding;
  messages: readonly ModelMessage[];
  instructions?: string;
  signal?: AbortSignal;
  /** 单次调用的总时限，包含连接与读取；默认 60 秒。 */
  timeoutMs?: number;
}

export interface ModelTokenUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  reasoningTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
}

export type ModelStreamErrorCode =
  | 'invalid-request'
  | 'streaming-unavailable'
  | 'api-error'
  | 'invalid-response'
  | 'unexpected-output'
  | 'request-failed';

export type ModelTextEvent =
  | { type: 'start' }
  | { type: 'text-start' | 'text-end' | 'reasoning-start' | 'reasoning-end'; id: string }
  | { type: 'text-delta' | 'reasoning-delta'; id: string; delta: string }
  | { type: 'finish'; finishReason: FinishReason; usage: ModelTokenUsage }
  | { type: 'aborted'; reason: 'cancelled' | 'timeout' }
  | { type: 'error'; code: ModelStreamErrorCode; statusCode?: number };

function normalizeUsage(usage: LanguageModelUsage): ModelTokenUsage {
  return {
    inputTokens: usage.inputTokens ?? null,
    outputTokens: usage.outputTokens ?? null,
    totalTokens: usage.totalTokens ?? null,
    reasoningTokens: usage.outputTokenDetails.reasoningTokens ?? null,
    cacheReadTokens: usage.inputTokenDetails.cacheReadTokens ?? null,
    cacheWriteTokens: usage.inputTokenDetails.cacheWriteTokens ?? null,
  };
}

function failure(error: unknown): Extract<ModelTextEvent, { type: 'error' }> {
  // 不传播供应商错误正文、请求体或异常消息，它们可能含凭据或用户输入。
  if (APICallError.isInstance(error)) {
    // SDK 也用 APICallError 包装成功连接后的读取失败，此时状态可能是 200。
    return error.statusCode !== undefined && error.statusCode >= 400
      ? { type: 'error', code: 'api-error', statusCode: error.statusCode }
      : { type: 'error', code: 'request-failed' };
  }
  if (InvalidPromptError.isInstance(error)) return { type: 'error', code: 'invalid-request' };
  if (InvalidResponseDataError.isInstance(error))
    return { type: 'error', code: 'invalid-response' };
  return { type: 'error', code: 'request-failed' };
}

/** 单次文本调用；协议解析交给 AI SDK，调用方持有取消权及业务运行状态。 */
export async function* streamModelText(request: ModelTextRequest): AsyncGenerator<ModelTextEvent> {
  if (request.signal?.aborted) {
    yield { type: 'aborted', reason: 'cancelled' };
    return;
  }
  const timeoutMs = request.timeoutMs ?? 60_000;
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
    yield { type: 'error', code: 'invalid-request' };
    return;
  }
  if (request.binding.resolved.capabilities.streaming.status !== 'supported') {
    yield { type: 'error', code: 'streaming-unavailable' };
    return;
  }
  const controller = new AbortController();
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = AbortSignal.any([
    controller.signal,
    timeout,
    ...(request.signal === undefined ? [] : [request.signal]),
  ]);
  const aborted = (): Extract<ModelTextEvent, { type: 'aborted' }> => ({
    type: 'aborted',
    reason: timeout.aborted && signal.reason === timeout.reason ? 'timeout' : 'cancelled',
  });

  try {
    const result = streamText({
      model: request.binding.model,
      ...request.binding.settings,
      ...(request.binding.providerOptions === undefined
        ? {}
        : { providerOptions: request.binding.providerOptions }),
      messages: [...request.messages],
      ...(request.instructions === undefined ? {} : { instructions: request.instructions }),
      abortSignal: signal,
      maxRetries: 0,
      streamRetries: 0,
      // SDK 默认打印原始错误；这里只从事件通道报告固定错误码。
      onError: () => {},
    });
    for await (const part of result.stream) {
      if (signal.aborted) {
        yield aborted();
        return;
      }
      switch (part.type) {
        case 'start':
          yield { type: 'start' };
          break;
        case 'text-start':
        case 'text-end':
        case 'reasoning-start':
        case 'reasoning-end':
          yield { type: part.type, id: part.id };
          break;
        case 'text-delta':
        case 'reasoning-delta':
          yield { type: part.type, id: part.id, delta: part.text };
          break;
        case 'finish':
          if (part.finishReason === 'error' || part.finishReason === 'other') {
            yield { type: 'error', code: 'invalid-response' };
          } else if (part.finishReason === 'tool-calls') {
            yield { type: 'error', code: 'unexpected-output' };
          } else {
            yield {
              type: 'finish',
              finishReason: part.finishReason,
              usage: normalizeUsage(part.totalUsage),
            };
          }
          return;
        case 'error':
          yield failure(part.error);
          return;
        case 'abort':
          yield aborted();
          return;
        case 'start-step':
        case 'finish-step':
          // 本驱动只接单次文本调用，不转发 SDK 请求/响应元数据。
          break;
        case 'custom':
          // Anthropic SDK 的消息开始通知仅携带传输元数据，不是新输出或工具。
          if (
            request.binding.protocol === 'anthropic-messages' &&
            part.kind === 'anthropic.message_start'
          )
            break;
          yield { type: 'error', code: 'unexpected-output' };
          return;
        default:
          // 当前未开放工具或其他输出；不能吞掉工具调用后宣称已完成。
          yield { type: 'error', code: 'unexpected-output' };
          return;
      }
    }
    yield signal.aborted ? aborted() : { type: 'error', code: 'invalid-response' };
  } catch (error) {
    yield signal.aborted ? aborted() : failure(error);
  } finally {
    // 消费方提前停止迭代时，同样结束网络请求，避免流继续占用后台资源。
    controller.abort();
  }
}
