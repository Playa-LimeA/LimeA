import type { AgentDetail } from '../../../../shared/contracts/subagents';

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

/** Catch up across every intervening page when the window was hidden for several followups. */
export async function refreshAgentDetail(
  read: (before?: NonNullable<AgentDetail['nextCursor']>) => Promise<AgentDetail>,
  previous: AgentDetail | null,
): Promise<AgentDetail> {
  const latest = await read();
  const newest = previous?.messages.at(-1)?.sequence;
  let page = latest;
  while (newest !== undefined && page.nextCursor && (page.messages[0]?.sequence ?? 0) > newest) {
    page = await read(page.nextCursor);
    latest.messages = mergeAgentMessages(page.messages, latest.messages);
  }
  return latest;
}
