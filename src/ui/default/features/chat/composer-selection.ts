import { COMMAND_SLOT_KEY } from './composer-command.ts';
import {
  annotationSlotPrefix,
  promptSlotPrefix,
  mentionSlotPrefix,
  composerSlotText,
  type ComposerSlots,
} from './composer-annotation.ts';

export interface ComposerSelection {
  start: number;
  end: number;
}

/** 不可编辑标注块作为整体复制、剪切；浮层和其他输入框的选区不介入。 */
export function composerSelectionRange(editor: HTMLElement): Range | null {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0).cloneRange();
  if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer)) return null;
  if (!range.collapsed) {
    for (const slot of editor.querySelectorAll(
      `[data-slot-key^="${annotationSlotPrefix}"], [data-slot-key^="${promptSlotPrefix}"], [data-slot-key^="${mentionSlotPrefix}"], [data-slot-key="${COMMAND_SLOT_KEY}"]`,
    )) {
      if (!range.intersectsNode(slot)) continue;
      if (slot.contains(range.startContainer)) range.setStartBefore(slot);
      if (slot.contains(range.endContainer)) range.setEndAfter(slot);
    }
  }
  return range;
}

export function serializeComposerRange(
  range: Range,
  slots: ComposerSlots,
  clipboard = false,
): string {
  const fragment = range.cloneContents();
  const byKey = new Map(slots.map((slot) => [slot.key, slot]));
  for (const element of fragment.querySelectorAll<HTMLElement>('[data-slot-key]')) {
    const slot = byKey.get(element.dataset.slotKey);
    if (slot)
      element.replaceWith(
        document.createTextNode(
          clipboard && slot.key === COMMAND_SLOT_KEY
            ? (element.textContent?.trim() ?? '')
            : composerSlotText(slot),
        ),
      );
  }
  return fragment.textContent ?? '';
}

export function readComposerSelection(
  editor: HTMLElement,
  slots: ComposerSlots,
): ComposerSelection | null {
  const range = composerSelectionRange(editor);
  if (!range) return null;
  const prefix = document.createRange();
  prefix.selectNodeContents(editor);
  prefix.setEnd(range.startContainer, range.startOffset);
  const start = serializeComposerRange(prefix, slots).length;
  prefix.setEnd(range.endContainer, range.endOffset);
  return { start, end: serializeComposerRange(prefix, slots).length };
}

/** 只借助原生 Range 恢复选区；落在不可编辑标注原文内部时落到该块末端。 */
export function restoreComposerSelection(
  editor: HTMLElement,
  slots: ComposerSlots,
  selection: ComposerSelection,
) {
  const byKey = new Map(slots.map((slot) => [slot.key, slot]));
  function position(offset: number): [Node, number] {
    let cursor = 0;
    for (const node of editor.childNodes) {
      const slot = node instanceof HTMLElement ? byKey.get(node.dataset.slotKey) : undefined;
      if (slot?.key === COMMAND_SLOT_KEY) {
        if (offset === 0)
          return [editor, Array.prototype.indexOf.call(editor.childNodes, node) + 1];
        continue;
      }
      const length = slot ? composerSlotText(slot).length : (node.textContent?.length ?? 0);
      if (offset <= cursor + length) {
        if (node.nodeType === Node.TEXT_NODE) return [node, Math.max(0, offset - cursor)];
        const index = Array.prototype.indexOf.call(editor.childNodes, node) as number;
        return [editor, index + (offset > cursor ? 1 : 0)];
      }
      cursor += length;
    }
    return [editor, editor.childNodes.length];
  }
  const range = document.createRange();
  range.setStart(...position(selection.start));
  range.setEnd(...position(selection.end));
  editor.focus({ preventScroll: true });
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
}
