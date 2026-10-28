import assert from 'node:assert/strict';

function event(type: string | null, value: unknown): string {
  return `${type ? `event: ${type}\n` : ''}data: ${JSON.stringify(value)}\n\n`;
}

export interface ProtocolStreamOptions {
  model?: string;
  chunks?: string[];
  finish?: boolean;
  reasoning?: string | string[] | undefined;
  reasoningFormat?: 'summary' | 'text';
}

/** 模拟厂商线上的三种 SSE 格式，交给真实 SDK 解码。 */
export function protocolStream(
  protocol: string,
  {
    model = 'local-test',
    chunks = ['你', '好🌱'],
    finish = true,
    reasoning,
    reasoningFormat = 'summary',
  }: ProtocolStreamOptions = {},
): string {
  const text = chunks.join('');
  const reasoningChunks = Array.isArray(reasoning) ? reasoning : reasoning ? [reasoning] : [];
  const hasReasoning = reasoningChunks.length > 0;
  if (protocol === 'chat-completions') {
    const frame = (delta: Record<string, unknown>, finishReason: string | null = null) =>
      event(null, {
        id: 'local',
        object: 'chat.completion.chunk',
        created: 1,
        model,
        choices: [{ index: 0, delta, finish_reason: finishReason }],
      });
    return (
      frame({ role: 'assistant' }) +
      reasoningChunks.map((content) => frame({ reasoning_content: content })).join('') +
      chunks.map((content) => frame({ content })).join('') +
      (finish
        ? frame({}, 'stop') +
          event(null, {
            id: 'local',
            object: 'chat.completion.chunk',
            created: 1,
            model,
            choices: [],
            usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
          }) +
          'data: [DONE]\n\n'
        : '')
    );
  }
  if (protocol === 'anthropic') {
    const textIndex = hasReasoning ? 1 : 0;
    return (
      event('message_start', {
        type: 'message_start',
        message: {
          id: 'local',
          type: 'message',
          role: 'assistant',
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 0 },
        },
      }) +
      (hasReasoning
        ? event('content_block_start', {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'thinking', thinking: '' },
          }) +
          reasoningChunks
            .map((chunk) =>
              event('content_block_delta', {
                type: 'content_block_delta',
                index: 0,
                delta: { type: 'thinking_delta', thinking: chunk },
              }),
            )
            .join('') +
          event('content_block_delta', {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'signature_delta', signature: 'private-signature-test-only' },
          }) +
          event('content_block_stop', { type: 'content_block_stop', index: 0 })
        : '') +
      event('content_block_start', {
        type: 'content_block_start',
        index: textIndex,
        content_block: { type: 'text', text: '' },
      }) +
      chunks
        .map((chunk) =>
          event('content_block_delta', {
            type: 'content_block_delta',
            index: textIndex,
            delta: { type: 'text_delta', text: chunk },
          }),
        )
        .join('') +
      (finish
        ? event('content_block_stop', { type: 'content_block_stop', index: textIndex }) +
          event('message_delta', {
            type: 'message_delta',
            delta: { stop_reason: 'end_turn', stop_sequence: null },
            usage: { output_tokens: 3 },
          }) +
          event('message_stop', { type: 'message_stop' })
        : '')
    );
  }
  if (protocol === 'responses') {
    const plainReasoning = reasoningFormat === 'text';
    const partType = plainReasoning ? 'response.content_part' : 'response.reasoning_summary_part';
    const deltaType = plainReasoning
      ? 'response.reasoning_text.delta'
      : 'response.reasoning_summary_text.delta';
    const indexKey = plainReasoning ? 'content_index' : 'summary_index';
    const textIndex = hasReasoning ? 1 : 0;
    const reasoningItem = {
      id: 'reasoning-local',
      type: 'reasoning',
      ...(plainReasoning
        ? { summary: [], content: [] }
        : { encrypted_content: 'private-encrypted-test-only' }),
    };
    const item = {
      id: 'msg-local',
      type: 'message',
      role: 'assistant',
      status: 'in_progress',
      content: [],
    };
    return (
      event('response.created', {
        type: 'response.created',
        response: {
          id: 'local',
          object: 'response',
          created_at: 1,
          model,
          status: 'in_progress',
          output: [],
        },
      }) +
      (hasReasoning
        ? event('response.output_item.added', {
            type: 'response.output_item.added',
            output_index: 0,
            item: reasoningItem,
          }) +
          event(`${partType}.added`, {
            type: `${partType}.added`,
            item_id: reasoningItem.id,
            output_index: 0,
            [indexKey]: 0,
            ...(plainReasoning ? { part: { type: 'reasoning_text', text: '' } } : {}),
          }) +
          reasoningChunks
            .map((chunk) =>
              event(deltaType, {
                type: deltaType,
                item_id: reasoningItem.id,
                output_index: 0,
                [indexKey]: 0,
                delta: chunk,
              }),
            )
            .join('') +
          event(`${partType}.done`, {
            type: `${partType}.done`,
            item_id: reasoningItem.id,
            output_index: 0,
            [indexKey]: 0,
            ...(plainReasoning
              ? { part: { type: 'reasoning_text', text: reasoningChunks.join('') } }
              : {}),
          }) +
          event('response.output_item.done', {
            type: 'response.output_item.done',
            output_index: 0,
            item: reasoningItem,
          })
        : '') +
      event('response.output_item.added', {
        type: 'response.output_item.added',
        output_index: textIndex,
        item,
      }) +
      chunks
        .map((delta) =>
          event('response.output_text.delta', {
            type: 'response.output_text.delta',
            item_id: item.id,
            output_index: textIndex,
            content_index: 0,
            delta,
          }),
        )
        .join('') +
      (finish
        ? event('response.output_item.done', {
            type: 'response.output_item.done',
            output_index: textIndex,
            item: {
              ...item,
              status: 'completed',
              content: [{ type: 'output_text', text, annotations: [] }],
            },
          }) +
          event('response.completed', {
            type: 'response.completed',
            response: {
              id: 'local',
              object: 'response',
              created_at: 1,
              model,
              status: 'completed',
              incomplete_details: null,
              usage: {
                input_tokens: 10,
                output_tokens: 3,
                total_tokens: 13,
                input_tokens_details: { cached_tokens: 0 },
                output_tokens_details: { reasoning_tokens: 0 },
              },
            },
          })
        : '')
    );
  }
  throw new Error(`测试未定义协议 ${protocol}`);
}

interface ProtocolRequestBody {
  input?: RawMessage[];
  messages?: RawMessage[];
}

interface RawMessage {
  role: string;
  content: string | { text?: string }[];
}

export function textMessages(
  body: ProtocolRequestBody,
  protocol: string,
): { role: string; content: string }[] {
  const list = protocol === 'responses' ? body.input : body.messages;
  assert.ok(list, `协议 ${protocol} 的请求体缺少对话字段`);
  return list.map(({ role, content }) => ({
    role,
    content:
      typeof content === 'string' ? content : content.map((part) => part.text ?? '').join(''),
  }));
}

// 对话历史只比较用户／助手正文；固定系统前缀由独立断言验证。
export function conversationTextMessages(
  body: ProtocolRequestBody,
  protocol: string,
): { role: string; content: string }[] {
  const list = protocol === 'responses' ? body.input : body.messages;
  assert.ok(list, `协议 ${protocol} 的请求体缺少对话字段`);
  const messages = stripRuntimeNotices(list);
  return textMessages(
    protocol === 'responses' ? { input: messages } : { messages },
    protocol,
  ).filter(({ role }) => role === 'user' || role === 'assistant');
}

export const RUNTIME_NOTICE_PREFIX = 'Runtime notice (not from the user): ';

function isRuntimeNotice(text: string): boolean {
  if (!text.startsWith(RUNTIME_NOTICE_PREFIX)) return false;
  const notice = text.slice(RUNTIME_NOTICE_PREFIX.length);
  return (
    /^Current device time is \d{4}-\d{2}-\d{2} [A-Za-z]+ \d{2}:\d{2}:\d{2}, time zone [^\r\n]+ \(UTC[+-]\d{2}:\d{2}\)\. Treat this as the reference for relative expressions like "today" or "tomorrow"\.$/u.test(
      notice,
    ) ||
    /^Current command environment for the next tool calls: [^\r\n]+; permission mode: (?:request|auto|full)\. Use this dialect when generating commands\. Windows Bash requires full permission\. Already admitted commands and pending approvals keep their captured policy\. Do not change permissions or reuse old-dialect scripts\.$/u.test(
      notice,
    ) ||
    /^Commands are currently unavailable in permission mode (?:request|auto|full): [A-Za-z0-9_-]+\. Continue without shell if possible; do not bypass the restriction, install a shell, or elevate permissions yourself\.$/u.test(
      notice,
    )
  );
}

// 先移除完整消息或文本分块中的已知提示，再合并正文，保留用户引用的标记。
export function stripRuntimeNotices(messages: RawMessage[]): RawMessage[] {
  return messages.flatMap((message) => {
    if (message.role !== 'user') return [message];
    if (typeof message.content === 'string')
      return isRuntimeNotice(message.content) ? [] : [message];
    const content = message.content.filter((part) => !part.text || !isRuntimeNotice(part.text));
    return content.length ? [{ ...message, content }] : [];
  });
}
