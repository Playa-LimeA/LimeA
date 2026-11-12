import type { ModelMessage } from 'ai';
import type { ContextAdditions, PrepareModelContext } from '../../harness/ports/model-driver.ts';
import type { ToolDefinition } from '../../harness/ports/tool.ts';
import type { ToolPromptLanguage } from '../../shared/contracts/tools/tool-prompt-language.ts';
import { estimateRequestBreakdown } from './context-breakdown.ts';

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
      messages: [...input.messages, ...extra.appendedMessages],
      instructions: input.instructions + extra.instructionSuffix,
      breakdown,
      receipt: extra.receipt,
    };
  } catch {
    input.signal.throwIfAborted();
    return { messages: input.messages, instructions: input.instructions };
  }
}
