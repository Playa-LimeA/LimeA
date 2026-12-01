const event = (type: string | null, value: unknown): string =>
  `${type ? `event: ${type}\n` : ''}data: ${JSON.stringify(value)}\n\n`;

export interface ReadProtocolStreamOptions {
  callId?: string;
  reasoning?: boolean;
  name?: string;
  finish?: boolean;
  chatToolIndex?: number;
}

/** 与真实 SDK 适配器对接的三协议工具参数流，不调用在线厂商。 */
export function readProtocolStream(
  protocol: string,
  input: unknown,
  {
    callId = 'read-call',
    reasoning = false,
    name = 'Read',
    finish = true,
    chatToolIndex = 0,
  }: ReadProtocolStreamOptions = {},
): string {
  const args = JSON.stringify(input),
    split = Math.floor(args.length / 2);
  if (protocol === 'chat-completions') {
    const frame = (delta: unknown, finish_reason: string | null = null) =>
      event(null, {
        id: 'read-response',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'test',
        choices: [{ index: 0, delta, finish_reason }],
      });
    return (
      (chatToolIndex === 0 ? frame({ role: 'assistant' }) : '') +
      frame({
        tool_calls: [
          {
            index: chatToolIndex,
            id: callId,
            type: 'function',
            function: { name, arguments: args.slice(0, split) },
          },
        ],
      }) +
      frame({
        tool_calls: [{ index: chatToolIndex, function: { arguments: args.slice(split) } }],
      }) +
      (finish ? frame({}, 'tool_calls') + 'data: [DONE]\n\n' : '')
    );
  }
  if (protocol === 'anthropic') {
    const index = reasoning ? 1 : 0;
    return (
      event('message_start', {
        type: 'message_start',
        message: {
          id: 'read-response',
          type: 'message',
          role: 'assistant',
          model: 'test',
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 0 },
        },
      }) +
      (reasoning
        ? event('content_block_start', {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'thinking', thinking: '' },
          }) +
          event('content_block_delta', {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'thinking_delta', thinking: '先读取文件' },
          }) +
          event('content_block_delta', {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'signature_delta', signature: 'private-read-signature' },
          }) +
          event('content_block_stop', { type: 'content_block_stop', index: 0 })
        : '') +
      event('content_block_start', {
        type: 'content_block_start',
        index,
        content_block: { type: 'tool_use', id: callId, name, input: {} },
      }) +
      event('content_block_delta', {
        type: 'content_block_delta',
        index,
        delta: { type: 'input_json_delta', partial_json: args.slice(0, split) },
      }) +
      event('content_block_delta', {
        type: 'content_block_delta',
        index,
        delta: { type: 'input_json_delta', partial_json: args.slice(split) },
      }) +
      event('content_block_stop', { type: 'content_block_stop', index }) +
      (finish
        ? event('message_delta', {
            type: 'message_delta',
            delta: { stop_reason: 'tool_use', stop_sequence: null },
            usage: { output_tokens: 20 },
          }) + event('message_stop', { type: 'message_stop' })
        : '')
    );
  }
  const item = {
    id: 'fc-read',
    type: 'function_call',
    call_id: callId,
    name,
    arguments: args,
    status: 'completed',
  };
  return (
    event('response.created', {
      type: 'response.created',
      response: {
        id: 'read-response',
        object: 'response',
        created_at: 1,
        model: 'test',
        status: 'in_progress',
        output: [],
      },
    }) +
    event('response.output_item.added', {
      type: 'response.output_item.added',
      output_index: 0,
      item: { ...item, arguments: '', status: 'in_progress' },
    }) +
    [args.slice(0, split), args.slice(split)]
      .map((delta) =>
        event('response.function_call_arguments.delta', {
          type: 'response.function_call_arguments.delta',
          item_id: item.id,
          output_index: 0,
          delta,
        }),
      )
      .join('') +
    event('response.function_call_arguments.done', {
      type: 'response.function_call_arguments.done',
      item_id: item.id,
      output_index: 0,
      arguments: args,
    }) +
    event('response.output_item.done', {
      type: 'response.output_item.done',
      output_index: 0,
      item,
    }) +
    (finish
      ? event('response.completed', {
          type: 'response.completed',
          response: {
            id: 'read-response',
            object: 'response',
            created_at: 1,
            model: 'test',
            status: 'completed',
            output: [item],
            usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30 },
          },
        })
      : '')
  );
}
