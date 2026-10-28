import { EventSourceParserStream, type EventSourceMessage } from '@ai-sdk/provider-utils';
import type { ModelFactoryDependencies } from './model-factory.ts';

type ModelFetch = NonNullable<ModelFactoryDependencies['fetch']>;
type JsonObject = Record<string, unknown>;
const object = (value: unknown): value is JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

// DeepSeek/MiniMax 的 Responses 返回原始思考正文，SDK 当前只消费 summary 事件。
// 只适配这个协议差异，SSE 分帧、UTF-8、背压及取消继续由现有流解析器处理。
function normalizeEvent(value: JsonObject): JsonObject {
  if (value.type === 'response.reasoning_text.delta') {
    return {
      ...value,
      type: 'response.reasoning_summary_text.delta',
      summary_index: value.content_index ?? 0,
    };
  }
  if (
    ['response.content_part.added', 'response.content_part.done'].includes(String(value.type)) &&
    object(value.part) &&
    value.part.type === 'reasoning_text'
  ) {
    return {
      ...value,
      type: String(value.type).replace('content_part', 'reasoning_summary_part'),
      summary_index: value.content_index ?? 0,
    };
  }
  return value;
}

/** 仅用于提供原始 reasoning_text 的厂商端点，不改变标准 OpenAI 请求或响应。 */
export function withResponsesReasoning(fetch: ModelFetch = globalThis.fetch): ModelFetch {
  return async (input, init) => {
    const response = await fetch(input, init);
    if (
      !response.ok ||
      !response.body ||
      !response.headers.get('content-type')?.includes('text/event-stream')
    )
      return response;
    const encoder = new TextEncoder();
    const body = response.body
      .pipeThrough(new TextDecoderStream())
      .pipeThrough(new EventSourceParserStream())
      .pipeThrough(
        new TransformStream<EventSourceMessage, Uint8Array>({
          transform(message, controller) {
            let data = message.data;
            let event = message.event;
            try {
              const parsed: unknown = JSON.parse(data);
              if (object(parsed)) {
                const normalized = normalizeEvent(parsed);
                if (normalized !== parsed) {
                  data = JSON.stringify(normalized);
                  event = String(normalized.type);
                }
              }
            } catch {
              // 非 JSON 数据（含 [DONE]）保留给 SDK 原有校验，不吞错或伪造终态。
            }
            controller.enqueue(
              encoder.encode(
                `${message.id ? `id: ${message.id}\n` : ''}${event ? `event: ${event}\n` : ''}data: ${data.replaceAll('\n', '\ndata: ')}\n\n`,
              ),
            );
          },
        }),
      );
    const headers = new Headers(response.headers);
    headers.delete('content-length');
    headers.delete('content-encoding');
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
}
