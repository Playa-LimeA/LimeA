import type { SenderProps } from '@ant-design/x';
import {
  inputContextOffset,
  type MessageInputContext,
} from '../../../../shared/contracts/message-input-context.ts';
import { annotationMessageTitles } from './annotation-message-title.ts';
import { pluginPromptBlocks } from '../../../../shared/plugin-prompt.ts';
import { skillMentions } from '../../../../shared/skill-mention.ts';

export type ComposerSlots = NonNullable<SenderProps['slotConfig']>;
export const annotationSlotPrefix = 'image-annotation-';
export const promptSlotPrefix = 'plugin-prompt-';
export const skillSlotPrefix = 'skill-mention-';
export const isComposerBlockKey = (key?: string) =>
  Boolean(
    key?.startsWith(annotationSlotPrefix) ||
    key?.startsWith(promptSlotPrefix) ||
    key?.startsWith(skillSlotPrefix),
  );

export function composerDisplayBlocks(value: string, context?: MessageInputContext) {
  const offset = context ? inputContextOffset(value, context) : undefined;
  const candidates = [
    ...skillMentions(value).map((mention) => ({ ...mention, kind: 'skill' as const })),
    ...pluginPromptBlocks(value).map((block) => ({ ...block, kind: 'prompt' as const })),
    ...annotationMessageTitles(value).map((title) => ({
      kind: 'annotation' as const,
      title,
      start: title.start,
      end: title.entries.at(-1)!.end,
    })),
  ].sort((a, b) => a.start - b.start || b.end - a.end);
  let end = -1;
  return candidates.filter((block) => {
    if (block.start < end) return false;
    end = block.end;
    if (offset === undefined) return true;
    const ranges =
      block.kind === 'annotation'
        ? [{ start: block.start, end: block.title.entries[0]!.start }, ...block.title.entries]
        : [block];
    return !ranges.some(({ start, end }) => offset > start && offset < end);
  });
}

export function composerDraftBlocks(value: string, context?: MessageInputContext) {
  const offset = context ? inputContextOffset(value, context) : undefined;
  return composerDisplayBlocks(value, context)
    .filter(({ start, end }) => offset === undefined || offset <= start || offset >= end)
    .map((block) => ({
      ...block,
      value: value.slice(block.start, block.end),
    }));
}

/** 只折叠完整清单；知识库标签在清单内部时保留可编辑原文。 */
export function annotationDraftBlocks(value: string, context?: MessageInputContext) {
  const offset = context ? inputContextOffset(value, context) : undefined;
  return annotationMessageTitles(value)
    .map((title) => ({ start: title.start, end: title.entries.at(-1)!.end }))
    .filter(({ start, end }) => offset === undefined || offset <= start || offset >= end)
    .map((range) => ({ ...range, value: value.slice(range.start, range.end) }));
}

/** Sender 原生槽的展示文本与序列化文本不同，偏移必须按序列化结果累计。 */
export function composerSlotText(slot: ComposerSlots[number]): string {
  if (slot.formatResult) return slot.formatResult('value' in slot ? slot.value : undefined);
  return slot.type === 'text' ? (slot.value ?? '') : '';
}

export function composerTaskOffset(slots: ComposerSlots, taskKey: string): number | undefined {
  let offset = 0;
  for (const slot of slots) {
    if (slot.key === taskKey) return offset;
    offset += composerSlotText(slot).length;
  }
  return undefined;
}
