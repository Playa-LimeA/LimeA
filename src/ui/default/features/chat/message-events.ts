import type { ChatEvent, ChatMessage } from '../../../../shared/contracts/chat.ts';

/** 快照可能已包含提前到达的增量；偏移按 JS 字符串长度去重，不重复拼接正文。 */
export function applyMessageEvent(event: ChatEvent, current: ChatMessage[]): ChatMessage[] {
  return current.map((message) => {
    if (message.messageId !== event.messageId) return message;
    if (event.type === 'output-delta') {
      if (message.status !== 'partial' || event.offset > message.content.length) return message;
      const delta = event.delta.slice(Math.max(0, message.content.length - event.offset));
      if (!delta) return message;
      const content = message.content + delta;
      return {
        ...message,
        content,
        preview: content.slice(0, 160),
        contentLength: content.length,
        updatedAt: Date.now(),
      };
    }
    return {
      ...message,
      status:
        event.type === 'run-finished' && event.status === 'completed' ? 'complete' : 'interrupted',
      updatedAt: Date.now(),
    };
  });
}
