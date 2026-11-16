import type { ModelMessage } from 'ai';
import type { ModelBinding } from './model-factory.ts';

/**
 * 在稳定前缀的最后一条消息上放置缓存断点。
 * `end` 是候选断点的上界（运行时后缀起点或首个被本次请求改写的位置），
 * 只保证断点不落在每步都变的内容上，不保证之前的内容与上次请求一致。
 */
export function withPromptCacheBreakpoint(
  messages: readonly ModelMessage[],
  binding: Pick<ModelBinding, 'promptCache'>,
  end: number,
): readonly ModelMessage[] {
  if (binding.promptCache !== 'anthropic-breakpoints') return messages;
  const index = Math.min(end, messages.length) - 1;
  if (index < 0) return messages;
  const target = messages[index]!;
  // 空内容没有可承载标记的块，SDK 会忽略或报错；保持请求不变。
  if (typeof target.content === 'string' ? !target.content : !target.content.length)
    return messages;
  const marked = {
    ...target,
    providerOptions: {
      ...target.providerOptions,
      anthropic: {
        ...target.providerOptions?.['anthropic'],
        cacheControl: { type: 'ephemeral' },
      },
    },
  } as ModelMessage;
  return messages.map((message, position) => (position === index ? marked : message));
}
