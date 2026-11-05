import { estimateContextTokens } from './context-usage.ts';
import { isKnowledgeTool } from './contracts/tools/knowledge.ts';

export interface KnowledgeBudgetMessage {
  readonly content: unknown;
  readonly role?: string;
}

export const KNOWLEDGE_WORKING_SET_BYTES = 96 * 1024;
export const KNOWLEDGE_GUIDANCE_PREFIX = 'Runtime knowledge guidance (not a new user request):\n';
const encoder = new TextEncoder();

/** Both public-library reads and private-history reads consume the same model working set. */
export const isBudgetedContextTool = (name: string): boolean =>
  isKnowledgeTool(name) || name === 'ContextArchive';

/** Count the actual projected model input, including metadata, errors, and large write arguments. */
export function knowledgeMessageBytes(messages: readonly KnowledgeBudgetMessage[]): number {
  let bytes = 0;
  for (const message of messages) {
    if (typeof message.content === 'string') {
      if (message.content.startsWith(KNOWLEDGE_GUIDANCE_PREFIX))
        bytes += encoder.encode(JSON.stringify(message)).byteLength;
      continue;
    }
    if (!Array.isArray(message.content)) continue;
    for (const value of message.content) {
      if (!value || typeof value !== 'object') continue;
      const part = value as Record<string, unknown>;
      if (
        (part.type === 'tool-call' || part.type === 'tool-result') &&
        typeof part.toolName === 'string' &&
        isBudgetedContextTool(part.toolName)
      )
        bytes += encoder.encode(JSON.stringify(part)).byteLength;
      else if (
        part.type === 'text' &&
        typeof part.text === 'string' &&
        part.text.startsWith(KNOWLEDGE_GUIDANCE_PREFIX)
      )
        bytes += encoder.encode(JSON.stringify(part)).byteLength;
    }
  }
  return bytes;
}

export interface KnowledgeMessageBudget {
  messages: readonly KnowledgeBudgetMessage[];
  contextWindow?: number | undefined;
  outputReserve?: number | undefined;
  observedTokens?: number | undefined;
  toolTokens?: number | undefined;
  instructionTokens?: number | undefined;
}

export function knowledgeInputLimit(contextWindow: number, outputReserve = 0): number {
  return Math.max(0, Math.floor(contextWindow * 0.9) - Math.max(0, outputReserve));
}

export function knowledgeEstimatedInput(input: KnowledgeMessageBudget): number {
  return Math.max(
    input.observedTokens ?? 0,
    estimateContextTokens(input.messages) +
      (input.toolTokens ?? 0) +
      (input.instructionTokens ?? 0),
  );
}

/** One available token buys at most one new byte; this deliberately reserves space conservatively. */
export function remainingKnowledgeBudgetBytes(input: KnowledgeMessageBudget): number {
  const workingSet = Math.max(
    0,
    KNOWLEDGE_WORKING_SET_BYTES - knowledgeMessageBytes(input.messages),
  );
  if (!input.contextWindow) return workingSet;
  const remaining = Math.max(
    0,
    knowledgeInputLimit(input.contextWindow, input.outputReserve) - knowledgeEstimatedInput(input),
  );
  return Math.min(workingSet, remaining);
}

/** Applied only when the final request actually contains knowledge material. */
export function knowledgeContextFailure(
  input: KnowledgeMessageBudget,
): 'knowledge-context-budget-exhausted' | 'knowledge-context-window-exhausted' | null {
  const bytes = knowledgeMessageBytes(input.messages);
  if (!bytes) return null;
  if (bytes > KNOWLEDGE_WORKING_SET_BYTES) return 'knowledge-context-budget-exhausted';
  if (
    input.contextWindow &&
    knowledgeEstimatedInput(input) >= knowledgeInputLimit(input.contextWindow, input.outputReserve)
  )
    return 'knowledge-context-window-exhausted';
  return null;
}
