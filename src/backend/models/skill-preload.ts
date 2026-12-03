import type { ModelMessage } from 'ai';
import type {
  MaterializedSkillPreload,
  SkillPreloadMessage,
  SkillPreloadPlan,
} from '../../harness/ports/model-driver.ts';
import type { ToolPromptLanguage } from '../../shared/contracts/tools/tool-prompt-language.ts';
import { estimateRequestMessages } from './context-breakdown.ts';

const MODEL_WINDOW_MARGIN = 512;
const IMAGE_TOKEN_UPPER_ESTIMATE = 1600;

function imageTokens(messages: readonly ModelMessage[]): number {
  let total = 0;
  for (const message of messages) {
    if (message.role !== 'user' || typeof message.content === 'string') continue;
    for (const part of message.content) {
      if (part.type === 'image' || (part.type === 'file' && part.mediaType.startsWith('image/')))
        total += IMAGE_TOKEN_UPPER_ESTIMATE;
    }
  }
  return total;
}

function marked(message: SkillPreloadMessage): SkillPreloadMessage {
  return {
    ...message,
    providerOptions: {
      ...message.providerOptions,
      limea: { ...message.providerOptions?.['limea'], runtimeSkillContext: true },
    },
  };
}

function omissionMessage(count: number, language: ToolPromptLanguage): SkillPreloadMessage {
  return marked({
    role: 'user',
    content:
      language === 'zh-CN'
        ? `宿主技能状态：上下文预算不足或未知，已省略 ${count} 项用户点名技能的正文。`
        : `Host skill status: The context budget is insufficient or unknown, so ${count} selected skill bodies were omitted.`,
  });
}

/** Admit complete skill bodies in mention order after ordinary request context is complete. */
export async function prepareSkillPreload(input: {
  plan: SkillPreloadPlan;
  messages: readonly ModelMessage[];
  estimatedInput: number | undefined;
  contextWindow: number | undefined;
  outputReserve: number;
  language: ToolPromptLanguage;
  signal: AbortSignal;
}) {
  const { plan, contextWindow, estimatedInput, outputReserve, language, signal } = input;
  signal.throwIfAborted();
  const known = contextWindow !== undefined && estimatedInput !== undefined;
  const room = known
    ? contextWindow -
      estimatedInput -
      imageTokens(input.messages) -
      outputReserve -
      MODEL_WINDOW_MARGIN
    : 0;
  const messages: SkillPreloadMessage[] = [];
  const selected: MaterializedSkillPreload[] = [];
  let tokens = 0;
  const append = (message: SkillPreloadMessage) => {
    const next = marked(message);
    const cost = estimateRequestMessages([next]);
    if (tokens + cost > room) return false;
    messages.push(next);
    tokens += cost;
    return true;
  };
  const candidates = plan.candidates;
  const omissionCost = candidates.length
    ? estimateRequestMessages([omissionMessage(candidates.length, language)])
    : 0;
  for (const candidate of candidates) {
    const reserveNotice = selected.length < candidates.length - 1 ? omissionCost : 0;
    if (tokens + estimateRequestMessages([marked(candidate.preview)]) + reserveNotice > room) break;
    const materialized = await candidate.materialize(signal);
    signal.throwIfAborted();
    if (tokens + estimateRequestMessages([marked(materialized.message)]) + reserveNotice > room)
      break;
    append(materialized.message);
    selected.push(materialized);
  }
  if (selected.length < candidates.length) {
    const notice = omissionMessage(candidates.length - selected.length, language);
    if (!append(notice) && !selected.length) {
      // Even an unknown window needs a short status for the explicit user request.
      messages.push(notice);
      tokens += estimateRequestMessages([notice]);
    }
  }
  for (const notice of plan.notices) {
    if (!append(notice)) {
      if (!messages.length) {
        const status = marked(notice);
        messages.push(status);
        tokens += estimateRequestMessages([status]);
      }
      break;
    }
  }
  return { messages, selected, tokens };
}
