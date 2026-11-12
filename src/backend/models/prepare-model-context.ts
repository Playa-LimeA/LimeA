import type { ModelMessage } from 'ai';
import type { ContextAdditions, PrepareModelContext } from '../../harness/ports/model-driver.ts';
import type { ToolDefinition } from '../../harness/ports/tool.ts';
import type { ToolPromptLanguage } from '../../shared/contracts/tools/tool-prompt-language.ts';
import { estimateRequestBreakdown } from './context-breakdown.ts';

type UserContent = Extract<ModelMessage, { role: 'user' }>['content'];
const userParts = (content: UserContent) =>
  typeof content === 'string' ? [{ type: 'text' as const, text: content }] : content;

/**
 * 外部参考并入最近一条用户消息的开头：用户的问题仍是该消息的最后部分，
 * 不新增排在问题或工具结果之后的用户消息，也不产生连续的用户消息。
 * 只改本次请求的副本，不改运行历史。
 */
export function placeReferencesBeforeQuestion(
  messages: readonly ModelMessage[],
  references: readonly ModelMessage[],
): ModelMessage[] {
  const parts = references.flatMap((message) =>
    message.role === 'user' ? userParts(message.content) : [],
  );
  if (!parts.length) return [...messages];
  const index = messages.findLastIndex((message) => message.role === 'user');
  if (index < 0) return [{ role: 'user', content: parts }, ...messages];
  const question = messages[index] as Extract<ModelMessage, { role: 'user' }>;
  return messages.map((message, position) =>
    position === index
      ? { ...question, content: [...parts, ...userParts(question.content)] }
      : message,
  );
}

/** Finalize optional data once, before entering the request retry loop. */
export async function finalizeModelContext(input: {
  prepare: PrepareModelContext;
  messages: readonly ModelMessage[];
  instructions: string;
  profileInstruction: string;
  tools: readonly ToolDefinition[];
  language: ToolPromptLanguage;
  skills: string | undefined;
  contextWindow: number | undefined;
  outputReserve: number;
  signal: AbortSignal;
}) {
  const baseSystem = input.skills
    ? input.instructions.slice(0, -input.skills.length).trimEnd()
    : input.instructions;
  const measurable = !input.messages.some(
    (m) =>
      Array.isArray(m.content) && m.content.some((p) => p.type === 'image' || p.type === 'file'),
  );
  const measure = (extra: ContextAdditions) =>
    estimateRequestBreakdown({
      messages: [...input.messages, ...extra.appendedMessages],
      tools: input.tools,
      language: input.language,
      system: baseSystem + extra.instructionSuffix,
      ...(input.skills ? { skills: input.skills } : {}),
    });
  try {
    const extra = await input.prepare({
      messages: input.messages,
      instructions: input.instructions,
      profileInstruction: input.profileInstruction,
      tools: input.tools,
      contextWindow: input.contextWindow ?? null,
      outputReserve: input.outputReserve,
      signal: input.signal,
      estimate: async (candidate) => {
        if (!measurable) return null;
        const estimate = await measure(candidate);
        return estimate ? Object.values(estimate).reduce((sum, n) => sum + n, 0) : null;
      },
    });
    input.signal.throwIfAborted();
    if (!extra.instructionSuffix && !extra.appendedMessages.length)
      return { messages: input.messages, instructions: input.instructions, receipt: extra.receipt };
    const breakdown = await measure(extra),
      total = breakdown ? Object.values(breakdown).reduce((sum, n) => sum + n, 0) : null;
    if (
      !measurable ||
      !input.contextWindow ||
      total === null ||
      total + input.outputReserve + 512 > input.contextWindow
    )
      return {
        messages: input.messages,
        instructions: input.instructions,
        receipt: {
          ...extra.receipt,
          omitted: [...extra.receipt.omitted, 'context-budget-rejected'],
        },
      };
    return {
      messages: placeReferencesBeforeQuestion(input.messages, extra.appendedMessages),
      instructions: input.instructions + extra.instructionSuffix,
      breakdown,
      receipt: extra.receipt,
    };
  } catch {
    input.signal.throwIfAborted();
    return { messages: input.messages, instructions: input.instructions };
  }
}
