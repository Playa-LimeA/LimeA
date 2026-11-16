import {
  APICallError,
  InvalidPromptError,
  InvalidResponseDataError,
  streamText,
  type FinishReason,
  type LanguageModelUsage,
  type ModelMessage,
  type ToolSet,
} from 'ai';
import {
  nativeSearchObservationSchema,
  type NativeSearchObservation,
} from '../../shared/contracts/tools/web-search.ts';
import type { ModelTokenUsage } from '../../shared/contracts/model-attempts.ts';
import type { ModelBinding } from './model-factory.ts';

export type { ModelTokenUsage };

export interface ModelTextRequest {
  binding: ModelBinding;
  tools?: ToolSet;
  allowToolCalls?: boolean;
  toolChoice?: { type: 'tool'; toolName: string };
  messages: readonly ModelMessage[];
  instructions?: string;
  signal?: AbortSignal;
  /** 单次调用的总时限，包含连接与读取；默认 60 秒。 */
  timeoutMs?: number;
  /** 仅后台显式启用的终端诊断，不进入界面或模型上下文。 */
  onDiagnostic?: (event: string, detail: unknown) => void;
  /** 后台单次尝试观察原始错误；不得通过界面契约传递。 */
  onFailure?: (error: unknown, code: ModelStreamErrorCode) => void;
  bufferPrelude?: boolean;
}

export type ModelStreamErrorCode =
  | 'invalid-request'
  | 'streaming-unavailable'
  | 'api-error'
  | 'invalid-response'
  | 'unexpected-output'
  | 'request-failed'
  | 'tools-unavailable';

export type ModelTextEvent =
  | { type: 'native-search'; observation: NativeSearchObservation }
  | { type: 'start' }
  | { type: 'text-start' | 'text-end' | 'reasoning-start' | 'reasoning-end'; id: string }
  | { type: 'text-delta' | 'reasoning-delta'; id: string; delta: string }
  | { type: 'tool-input-start'; id: string; name: string }
  | { type: 'tool-input-delta'; id: string; delta: string }
  | { type: 'tool-input-end'; id: string }
  | { type: 'tool-call'; id: string; name: string; input: unknown; invalid?: boolean }
  | {
      type: 'finish';
      finishReason: FinishReason;
      rawFinishReason?: string;
      usage: ModelTokenUsage;
      responseMessages?: ModelMessage[];
    }
  | { type: 'aborted'; reason: 'cancelled' | 'timeout' }
  | {
      type: 'error';
      code: ModelStreamErrorCode;
      statusCode?: number;
      /** 失败响应的安全结束事实，不包含供应商元数据或请求内容。 */
      finishReason?: FinishReason;
      rawFinishReason?: string;
      usage?: ModelTokenUsage;
    };

// SDK 补丁也可能新增结束原因：类型检查要求逐项评估，运行期未知值保持失败。
const incompleteFinishReasons = {
  stop: false,
  length: false,
  'content-filter': false,
  'tool-calls': false,
  error: true,
  other: true,
  interrupted: true,
} satisfies Record<FinishReason, boolean>;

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

function failure(
  error: unknown,
  observe?: (error: unknown, code: ModelStreamErrorCode) => void,
): Extract<ModelTextEvent, { type: 'error' }> {
  let event: Extract<ModelTextEvent, { type: 'error' }>;
  // 不传播供应商错误正文、请求体或异常消息，它们可能含凭据或用户输入。
  if (APICallError.isInstance(error)) {
    // SDK 也用 APICallError 包装成功连接后的读取失败，此时状态可能是 200。
    event =
      error.statusCode !== undefined && error.statusCode >= 400
        ? { type: 'error', code: 'api-error', statusCode: error.statusCode }
        : { type: 'error', code: 'request-failed' };
  } else if (InvalidPromptError.isInstance(error))
    event = { type: 'error', code: 'invalid-request' };
  else if (InvalidResponseDataError.isInstance(error))
    event = { type: 'error', code: 'invalid-response' };
  else event = { type: 'error', code: 'request-failed' };
  observe?.(error, event.code);
  return event;
}

/** 单次文本调用；协议解析交给 AI SDK，调用方持有取消权及业务运行状态。 */
export async function* streamModelText(request: ModelTextRequest): AsyncGenerator<ModelTextEvent> {
  if (!request.bufferPrelude) {
    yield* streamModelTextAttempt(request);
    return;
  }
  const prelude: ModelTextEvent[] = [];
  let released = false;
  let bytes = 0;
  for await (const event of streamModelTextAttempt(request)) {
    if (event.type === 'error' || event.type === 'aborted') {
      yield event;
      return;
    }
    const empty =
      event.type === 'start' ||
      ['text-start', 'text-end', 'reasoning-start', 'reasoning-end'].includes(event.type) ||
      ((event.type === 'text-delta' || event.type === 'reasoning-delta') && !event.delta);
    if (!released && empty) {
      bytes += new TextEncoder().encode(JSON.stringify(event)).byteLength;
      if (prelude.length >= 32 || bytes > 8192) {
        yield { type: 'error', code: 'invalid-response' };
        return;
      }
      prelude.push(event);
      continue;
    }
    if (!released) {
      released = true;
      yield* prelude;
      prelude.length = 0;
    }
    yield event;
  }
}

async function* streamModelTextAttempt(request: ModelTextRequest): AsyncGenerator<ModelTextEvent> {
  const diagnose = (event: string, detail: unknown): void => {
    try {
      request.onDiagnostic?.(event, detail);
    } catch {
      // 日志接收方失败不改变原流事件。
    }
  };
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
  if (
    request.tools &&
    request.binding.resolved.capabilities['tools.calling'].status !== 'supported'
  ) {
    yield { type: 'error', code: 'tools-unavailable' };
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

  const invalidToolCalls = new Set<string>();
  const hostedSearchCalls = new Set<string>();
  let hasLocalToolCall = false;
  let chunkCount = 0;
  let reasoningChunks = 0;
  let reasoningCharacters = 0;
  let textCharacters = 0;
  let reasoningTokens: number | null = null;
  let lastPartType: string | undefined;
  const sdkTools =
    request.tools || request.binding.hostedTools
      ? { ...request.binding.hostedTools, ...request.tools }
      : undefined;
  const isHostedSearch = (toolName: string, providerExecuted?: boolean): boolean =>
    providerExecuted === true &&
    toolName === 'web_search' &&
    request.binding.hostedTools?.web_search !== undefined;
  diagnose('sdk.start', {
    protocol: request.binding.protocol,
    timeoutMs,
    tools: !!sdkTools,
    allowToolCalls: request.allowToolCalls,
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
      ...(sdkTools
        ? {
            tools: sdkTools,
            // 思考模式可能不接受强制工具选择，保留收窄的工具列表和补充说明。
            toolChoice:
              request.allowToolCalls === false && !request.binding.hostedTools
                ? ('none' as const)
                : request.binding.protocol === 'anthropic-messages'
                  ? ('auto' as const)
                  : (request.toolChoice ?? ('auto' as const)),
          }
        : {}),
      maxRetries: 0,
      // 省略 streamRetries 才会彻底关闭 SDK 流重试；显式 0 配合 onError
      // 仍启用回调裁决通道，会把工具参数暂存到调用结束。
      onError: ({ error }) => diagnose('sdk.error', { error }),
    });
    for await (const part of result.stream) {
      chunkCount++;
      lastPartType = part.type;
      if (
        request.onDiagnostic &&
        !['text-delta', 'reasoning-delta', 'tool-input-delta'].includes(part.type)
      ) {
        const values = part as unknown as Record<string, unknown>;
        diagnose(
          'sdk.part',
          Object.fromEntries(
            [
              'type',
              'id',
              'toolName',
              'toolCallId',
              'invalid',
              'providerExecuted',
              'finishReason',
              'rawFinishReason',
              'kind',
              'error',
            ]
              .filter((key) => key in values)
              .map((key) => [key, values[key]]),
          ),
        );
      }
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
          if (part.type === 'reasoning-delta' && part.text) {
            reasoningChunks++;
            reasoningCharacters += part.text.length;
            if (reasoningChunks === 1) diagnose('reasoning.first-chunk', {});
          } else if (part.type === 'text-delta') textCharacters += part.text.length;
          yield { type: part.type, id: part.id, delta: part.text };
          break;
        case 'tool-input-start':
          if (isHostedSearch(part.toolName, part.providerExecuted)) {
            hostedSearchCalls.add(part.id);
            yield {
              type: 'native-search',
              observation: { type: 'activity', id: part.id, state: 'started' },
            };
            break;
          }
          if (!request.tools || part.providerExecuted) {
            yield { type: 'error', code: 'unexpected-output' };
            return;
          }
          yield { type: 'tool-input-start', id: part.id, name: part.toolName };
          break;
        case 'tool-input-delta':
          if (hostedSearchCalls.has(part.id)) break;
          if (!request.tools) {
            yield { type: 'error', code: 'unexpected-output' };
            return;
          }
          yield { type: 'tool-input-delta', id: part.id, delta: part.delta };
          break;
        case 'tool-input-end':
          if (hostedSearchCalls.has(part.id)) break;
          if (!request.tools) {
            yield { type: 'error', code: 'unexpected-output' };
            return;
          }
          yield { type: 'tool-input-end', id: part.id };
          break;
        case 'tool-call':
          if (isHostedSearch(part.toolName, part.providerExecuted)) {
            if (!hostedSearchCalls.has(part.toolCallId)) {
              hostedSearchCalls.add(part.toolCallId);
              yield {
                type: 'native-search',
                observation: { type: 'activity', id: part.toolCallId, state: 'started' },
              };
            }
            break;
          }
          if (!request.tools || part.providerExecuted) {
            yield { type: 'error', code: 'unexpected-output' };
            return;
          }
          if (part.invalid) invalidToolCalls.add(part.toolCallId);
          hasLocalToolCall = true;
          yield {
            type: 'tool-call',
            id: part.toolCallId,
            name: part.toolName,
            input: part.input,
            ...(part.invalid ? { invalid: true } : {}),
          };
          break;
        case 'tool-result':
          if (isHostedSearch(part.toolName, part.providerExecuted)) {
            if ('isError' in part && part.isError === true) {
              yield { type: 'error', code: 'request-failed' };
              return;
            }
            yield {
              type: 'native-search',
              observation: { type: 'activity', id: part.toolCallId, state: 'completed' },
            };
            break;
          }
          yield { type: 'error', code: 'unexpected-output' };
          return;
        case 'tool-error':
          if (isHostedSearch(part.toolName, part.providerExecuted)) {
            yield { type: 'error', code: 'request-failed' };
            return;
          }
          if (request.tools && !part.providerExecuted && invalidToolCalls.has(part.toolCallId))
            break;
          yield { type: 'error', code: 'unexpected-output' };
          return;
        case 'finish':
          reasoningTokens = normalizeUsage(part.totalUsage).reasoningTokens;
          if (incompleteFinishReasons[part.finishReason] !== false) {
            yield {
              type: 'error',
              code: 'invalid-response',
              finishReason: part.finishReason,
              ...(part.rawFinishReason
                ? { rawFinishReason: part.rawFinishReason.slice(0, 256) }
                : {}),
              usage: normalizeUsage(part.totalUsage),
            };
          } else if (part.finishReason === 'tool-calls' && !sdkTools) {
            yield { type: 'error', code: 'unexpected-output' };
          } else {
            yield {
              type: 'finish',
              finishReason:
                part.finishReason === 'tool-calls' && !hasLocalToolCall
                  ? 'stop'
                  : part.finishReason,
              ...(part.rawFinishReason
                ? { rawFinishReason: part.rawFinishReason.slice(0, 256) }
                : {}),
              usage: normalizeUsage(part.totalUsage),
              ...(request.tools
                ? {
                    responseMessages: (await result.response).messages.filter(
                      (message) => message.role === 'assistant',
                    ),
                  }
                : {}),
            };
          }
          return;
        case 'source':
          if (request.binding.hostedTools?.web_search && part.sourceType === 'url') {
            const source = nativeSearchObservationSchema.safeParse({
              type: 'source',
              id: part.id,
              title: (part.title ?? '').slice(0, 512),
              url: part.url,
            });
            if (source.success) yield { type: 'native-search', observation: source.data };
            break;
          }
          yield { type: 'error', code: 'unexpected-output' };
          return;
        case 'error':
          yield failure(part.error, request.onFailure);
          return;
        case 'abort':
          yield aborted();
          return;
        case 'start-step':
        case 'finish-step':
          // 每次只消费一个模型步骤；步骤保存由内核负责，不转发请求/响应元数据。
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
          // 未声明的工具执行、媒体及其他输出不能被吞掉后宣称完成。
          yield { type: 'error', code: 'unexpected-output' };
          return;
      }
    }
    diagnose('sdk.stream-ended-without-finish', { aborted: signal.aborted });
    yield signal.aborted ? aborted() : { type: 'error', code: 'invalid-response' };
  } catch (error) {
    diagnose('sdk.catch', { error, aborted: signal.aborted });
    yield signal.aborted ? aborted() : failure(error, request.onFailure);
  } finally {
    diagnose('reasoning.summary', {
      reasoningChunks,
      reasoningCharacters,
      textCharacters,
      reasoningTokens,
    });
    diagnose('sdk.close', {
      chunkCount,
      lastPartType,
      callerAborted: request.signal?.aborted,
      timeout: timeout.aborted,
    });
    // 消费方提前停止迭代时，同样结束网络请求，避免流继续占用后台资源。
    controller.abort();
  }
}
