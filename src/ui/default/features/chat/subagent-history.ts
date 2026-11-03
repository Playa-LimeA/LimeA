import type { AgentDetail } from '../../../../shared/contracts/subagents';
import type { ChatMessage, ChatMessageCursor, ChatPage } from '../../../../shared/contracts/chat';

export function mergeAgentMessages(...pages: AgentDetail['messages'][]): AgentDetail['messages'] {
  const messages = new Map<string, AgentDetail['messages'][number]>();
  for (const page of pages)
    for (const message of page) {
      const previous = messages.get(message.messageId);
      if (!previous || message.revision >= previous.revision)
        messages.set(message.messageId, message);
    }
  return [...messages.values()].sort((a, b) => a.sequence - b.sequence);
}

/** 收起期间可能积累多轮追加任务，补齐缺页并保留已加载的历史游标。 */
export async function restoreAgentHistory(
  latest: ChatPage<ChatMessage, ChatMessageCursor>,
  previous: ChatPage<ChatMessage, ChatMessageCursor>,
  read: (before: ChatMessageCursor) => Promise<ChatPage<ChatMessage, ChatMessageCursor>>,
  isCurrent = () => true,
): Promise<ChatPage<ChatMessage, ChatMessageCursor>> {
  const newest = previous.items.at(-1)?.sequence;
  let page = latest;
  let items = latest.items;
  while (
    isCurrent() &&
    newest !== undefined &&
    page.nextCursor &&
    (page.items[0]?.sequence ?? 0) > newest
  ) {
    page = await read(page.nextCursor);
    items = mergeAgentMessages(page.items, items);
  }
  return previous.items.length
    ? {
        ...latest,
        items: mergeAgentMessages(previous.items, items),
        nextCursor: previous.nextCursor,
      }
    : latest;
}
