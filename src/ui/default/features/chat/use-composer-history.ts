import { useLayoutEffect, useReducer, useRef, type ComponentRef, type RefObject } from 'react';
import type { Sender, SenderProps } from '@ant-design/x';
import type { MessageInputContext } from '../../../../shared/contracts/message-input-context';
import { COMMAND_SLOT_KEY } from './composer-command';
import { composerTaskOffset, type ComposerSlots } from './composer-annotation';
import { readComposerSelection, type ComposerSelection } from './composer-selection';
import {
  ComposerHistory,
  sameComposerValue,
  type ComposerCheckpoint,
  type ComposerHistoryValue,
} from './composer-history';

type Props = {
  value: string;
  command?: ComposerHistoryValue['command'];
  inputContext?: MessageInputContext | undefined;
  sender: RefObject<ComponentRef<typeof Sender> | null>;
  restoreCursor: RefObject<ComposerSelection | null>;
  readOnly?: boolean | undefined;
  disabled?: boolean | undefined;
  onChange: SenderProps['onChange'];
  onRestoreDraft(value: ComposerHistoryValue): void;
};

/** 历史归属外层草稿组件，textarea 与行内槽之间切换不会卸载它。 */
export function useComposerHistory({
  value,
  command,
  inputContext,
  sender,
  restoreCursor,
  readOnly,
  disabled,
  onChange,
  onRestoreDraft,
}: Props) {
  const scope = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const compositionId = useRef(0);
  const pending = useRef<ComposerHistoryValue | null>(null);
  const [revision, replayed] = useReducer((current: number) => current + 1, 0);
  const history = useRef<ComposerHistory | null>(null);
  if (!history.current) {
    history.current = new ComposerHistory({
      value,
      command,
      inputContext,
      selection: { start: value.length, end: value.length },
    });
  }

  function snapshot(next: string, slots?: ComposerSlots): ComposerCheckpoint {
    const offset = slots && inputContext ? composerTaskOffset(slots, 'knowledge-task') : undefined;
    const context =
      slots && inputContext
        ? offset === undefined
          ? undefined
          : { ...inputContext, textOffset: offset }
        : inputContext;
    const editor = sender.current?.inputElement;
    const selection =
      editor instanceof HTMLTextAreaElement
        ? { start: editor.selectionStart, end: editor.selectionEnd }
        : editor
          ? readComposerSelection(editor, slots ?? sender.current!.getValue().slotConfig)
          : null;
    return {
      value: next,
      command: slots
        ? slots.some((slot) => slot.key === COMMAND_SLOT_KEY)
          ? command
          : undefined
        : command,
      inputContext: context,
      selection: selection ?? { start: next.length, end: next.length },
    };
  }

  function prepare(group?: string) {
    const current = sender.current?.getValue();
    history.current!.prepare(snapshot(current?.value ?? value, current?.slotConfig), group);
  }

  function move(direction: -1 | 1) {
    if (readOnly || disabled || composing.current || !history.current!.enabled) return false;
    const checkpoint = history.current!.move(direction) ?? history.current!.current;
    pending.current = checkpoint;
    restoreCursor.current = checkpoint.selection;
    onRestoreDraft({
      value: checkpoint.value,
      inputContext: checkpoint.inputContext,
      command: checkpoint.command,
    });
    replayed();
    return true;
  }

  // 外部清空（发送成功或显式清空）清理历史；本地剪切删空有 pending 标记，仍可撤销。
  useLayoutEffect(() => {
    const checkpoint: ComposerCheckpoint = {
      value,
      command,
      inputContext,
      selection: { start: value.length, end: value.length },
    };
    if (pending.current && sameComposerValue(pending.current, checkpoint)) {
      pending.current = null;
      return;
    }
    if (sameComposerValue(history.current!.current, checkpoint)) return;
    pending.current = null;
    if (!value && !command && (history.current!.current.value || history.current!.current.command))
      history.current!.reset(checkpoint);
    else history.current!.record(checkpoint);
  }, [value, inputContext, command]);

  // React 的合成 beforeinput 不覆盖所有 historyUndo/historyRedo，监听真实编辑事件。
  useLayoutEffect(() => {
    const root = scope.current;
    if (!root) return;
    const inEditor = (target: EventTarget | null) => {
      const editor = sender.current?.inputElement;
      return (
        editor &&
        target instanceof Node &&
        editor.contains(target) &&
        (target === editor ||
          !(
            target instanceof Element &&
            target.closest('button, input, textarea, [contenteditable="false"]')
          ))
      );
    };
    const keydown = (event: KeyboardEvent) => {
      if (!inEditor(event.target) || event.isComposing || composing.current) return;
      const key = event.key.toLowerCase();
      const direction =
        !event.altKey && (event.ctrlKey || event.metaKey)
          ? key === 'z'
            ? event.shiftKey
              ? 1
              : -1
            : key === 'y'
              ? 1
              : undefined
          : undefined;
      if (direction !== undefined && move(direction)) {
        event.preventDefault();
        event.stopPropagation();
      } else {
        // 撤销后的选区恢复不能覆盖用户紧接着按下的全选、导航或输入。
        restoreCursor.current = null;
      }
    };
    const edit = (event: InputEvent) => {
      if (!inEditor(event.target) || readOnly || disabled) return;
      const direction =
        event.inputType === 'historyUndo' ? -1 : event.inputType === 'historyRedo' ? 1 : undefined;
      if (direction !== undefined) {
        if (event.type === 'beforeinput' && !event.cancelable) return;
        if (move(direction)) {
          event.preventDefault();
          event.stopPropagation();
        }
      } else if (event.type === 'beforeinput') {
        const group = composing.current
          ? `composition-${compositionId.current}`
          : ['insertText', 'deleteContentBackward', 'deleteContentForward'].includes(
                event.inputType,
              )
            ? event.inputType
            : undefined;
        prepare(group);
      }
    };
    const start = (event: Event) => {
      if (!inEditor(event.target)) return;
      composing.current = true;
      compositionId.current++;
      prepare(`composition-${compositionId.current}`);
    };
    const end = (event: Event) => {
      if (inEditor(event.target)) composing.current = false;
    };
    root.addEventListener('keydown', keydown, true);
    root.addEventListener('beforeinput', edit, true);
    root.addEventListener('input', edit, true);
    root.addEventListener('compositionstart', start, true);
    root.addEventListener('compositionend', end, true);
    return () => {
      root.removeEventListener('keydown', keydown, true);
      root.removeEventListener('beforeinput', edit, true);
      root.removeEventListener('input', edit, true);
      root.removeEventListener('compositionstart', start, true);
      root.removeEventListener('compositionend', end, true);
    };
  });

  const change: NonNullable<SenderProps['onChange']> = (next, event, slots, skill) => {
    const checkpoint = snapshot(next, slots);
    history.current!.record(checkpoint);
    pending.current = checkpoint;
    if (checkpoint.command !== command) onRestoreDraft(checkpoint);
    else onChange?.(next, event, slots, skill);
  };
  function replace(
    next: ComposerHistoryValue,
    {
      selection = { start: next.value.length, end: next.value.length },
      trackPlainText = false,
    }: { selection?: ComposerSelection; trackPlainText?: boolean } = {},
  ) {
    prepare();
    const checkpoint = { ...next, selection };
    history.current!.record(checkpoint, { trackPlainText });
    pending.current = checkpoint;
    restoreCursor.current = checkpoint.selection;
    onRestoreDraft(next);
    replayed();
  }
  return { scope, revision, prepare: () => prepare(), change, replace };
}
