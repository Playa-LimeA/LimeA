/** 本地模拟 Responses 原生搜索，可在返回搜索结果前暂停。 */
export function nativeSearchStream({ completeAfterText = false } = {}) {
  const event = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
  const search = { type: 'web_search_call', id: 'search-1', status: 'in_progress' };
  const message = {
    type: 'message',
    id: 'message-1',
    role: 'assistant',
    status: 'in_progress',
    content: [],
  };
  const searchResult = event({
    type: 'response.output_item.done',
    output_index: 0,
    item: { ...search, status: 'completed', action: { type: 'search', query: 'test' } },
  });
  return {
    started: [
      event({
        type: 'response.created',
        response: {
          id: 'response-1',
          created_at: 1,
          model: 'deepseek-v4-pro',
          status: 'in_progress',
          output: [],
        },
      }),
      event({ type: 'response.output_item.added', output_index: 0, item: search }),
    ].join(''),
    remaining: [
      ...(completeAfterText ? [] : [searchResult]),
      event({ type: 'response.output_item.added', output_index: 1, item: message }),
      event({
        type: 'response.output_text.delta',
        output_index: 1,
        item_id: message.id,
        content_index: 0,
        delta: '结果',
      }),
      event({
        type: 'response.output_text.annotation.added',
        output_index: 1,
        item_id: message.id,
        content_index: 0,
        annotation_index: 0,
        annotation: {
          type: 'url_citation',
          start_index: 0,
          end_index: 2,
          title: '官方来源',
          url: 'https://example.com/source',
        },
      }),
      event({
        type: 'response.output_item.done',
        output_index: 1,
        item: {
          ...message,
          status: 'completed',
          content: [{ type: 'output_text', text: '结果', annotations: [] }],
        },
      }),
      ...(completeAfterText ? [searchResult] : []),
      event({
        type: 'response.completed',
        response: {
          id: 'response-1',
          created_at: 1,
          model: 'deepseek-v4-pro',
          status: 'completed',
          incomplete_details: null,
          usage: {
            input_tokens: 2,
            output_tokens: 2,
            total_tokens: 4,
            input_tokens_details: { cached_tokens: 0 },
            output_tokens_details: { reasoning_tokens: 0 },
          },
        },
      }),
    ].join(''),
  };
}
