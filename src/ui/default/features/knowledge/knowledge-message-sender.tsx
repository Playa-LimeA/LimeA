import { Sender, type SenderProps } from '@ant-design/x';
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ComponentRef,
  type RefObject,
} from 'react';
import {
  inputContextOffset,
  type MessageInputContext,
} from '../../../../shared/contracts/message-input-context';
import { KnowledgeInputContext } from './knowledge-input-context';
import { UserMessageContent } from '../chat/user-message-content';
import {
  composerDraftBlocks,
  annotationSlotPrefix,
  promptSlotPrefix,
  isComposerBlockKey,
  composerSlotText,
  composerTaskOffset,
} from '../chat/composer-annotation';
import {
  composerSelectionRange,
  readComposerSelection,
  restoreComposerSelection,
  serializeComposerRange,
  type ComposerSelection,
} from '../chat/composer-selection';
import { useComposerHistory } from '../chat/use-composer-history';
import type { ComposerHistoryValue } from '../chat/composer-history';

type Slots = NonNullable<SenderProps['slotConfig']>;
type Task = ComponentProps<typeof KnowledgeInputContext>;
const InlineTaskContext = createContext<Task | null>(null);
const taskKey = 'knowledge-task';

function InlineTask() {
  const task = useContext(InlineTaskContext);
  // 浮层也经 React 冒泡，任务按钮的 Enter 不应触发发送。
  return (
    task && (
      <span onKeyDown={(event) => event.stopPropagation()}>
        <KnowledgeInputContext {...task} />
      </span>
    )
  );
}

function slotsFor(value: string, context?: MessageInputContext): Slots {
  const offset = context ? inputContextOffset(value, context) : undefined;
  const slots: Slots[number][] = [];
  let cursor = 0;
  let taskInserted = false;
  function appendText(end: number) {
    if (offset !== undefined && !taskInserted && offset >= cursor && offset <= end) {
      slots.push(
        { type: 'text', value: value.slice(cursor, offset) },
        {
          type: 'custom',
          key: taskKey,
          formatResult: () => '',
          customRender: () => <InlineTask />,
        },
        { type: 'text', value: value.slice(offset, end) },
      );
      taskInserted = true;
    } else slots.push({ type: 'text', value: value.slice(cursor, end) });
    cursor = end;
  }
  for (const block of composerDraftBlocks(value, context)) {
    appendText(block.start);
    slots.push({
      type: 'custom',
      key: `${block.kind === 'prompt' ? promptSlotPrefix : annotationSlotPrefix}${crypto.randomUUID()}`,
      formatResult: () => block.value,
      customRender: () => (
        <span className="annotation-composer-block" onKeyDown={(event) => event.stopPropagation()}>
          <UserMessageContent content={block.value} />
        </span>
      ),
    });
    cursor = block.end;
  }
  appendText(value.length);
  return slots;
}

type Props = SenderProps & {
  task?: Task | undefined;
  focusRequest?: string | undefined;
  onRestoreDraft(value: ComposerHistoryValue): void;
};

/** 知识库与标注草稿复用 Sender 原生插槽，其他草稿保留普通文本输入。 */
export function KnowledgeMessageSender({ task, onRestoreDraft, focusRequest, ...props }: Props) {
  const sender = useRef<ComponentRef<typeof Sender>>(null);
  const restoreCursor = useRef<ComposerSelection | null>(null);
  const value = props.value ?? '';
  const handledFocus = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!focusRequest || handledFocus.current === focusRequest) return;
    const frame = requestAnimationFrame(() => {
      const editor = sender.current?.inputElement;
      if (!editor || props.disabled || props.readOnly) return;
      handledFocus.current = focusRequest;
      restoreCursor.current = null;
      editor.focus();
      const end = sender.current!.getValue().value.length;
      if (editor instanceof HTMLTextAreaElement) editor.setSelectionRange(end, end);
      else
        restoreComposerSelection(editor, sender.current!.getValue().slotConfig, {
          start: end,
          end,
        });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRequest, props.disabled, props.readOnly, value]);
  const inline = Boolean(task) || composerDraftBlocks(value).length > 0;
  const history = useComposerHistory({
    value,
    inputContext: task?.context,
    sender,
    restoreCursor,
    readOnly: props.readOnly,
    disabled: props.disabled,
    onChange: props.onChange,
    onRestoreDraft,
  });
  useLayoutEffect(() => {
    if (restoreCursor.current === null) return;
    const selection = restoreCursor.current;
    const input = sender.current?.inputElement;
    if (input instanceof HTMLTextAreaElement) {
      input.focus();
      input.setSelectionRange(selection.start, selection.end);
      restoreCursor.current = null;
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (restoreCursor.current === selection && input && sender.current?.inputElement === input) {
        restoreComposerSelection(input, sender.current.getValue().slotConfig, selection);
        restoreCursor.current = null;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [inline, task, value, history.revision]);
  return (
    <div ref={history.scope} className="composer-history-scope">
      {inline ? (
        <InlineSender
          {...props}
          onChange={history.change}
          task={task}
          sender={sender}
          restoreCursor={restoreCursor}
          replayRevision={history.revision}
          onBeforeEdit={history.prepare}
          onRemove={(offset) => {
            restoreCursor.current = { start: offset, end: offset };
            task?.controls?.onRemove();
          }}
        />
      ) : (
        <Sender
          {...props}
          ref={sender}
          onChange={(next, event, slots, skill) => {
            const input = sender.current?.inputElement;
            if (
              composerDraftBlocks(next).length > 0 &&
              input instanceof HTMLTextAreaElement &&
              input === document.activeElement
            ) {
              restoreCursor.current = { start: input.selectionStart, end: input.selectionEnd };
            }
            history.change(next, event, slots, skill);
          }}
        />
      )}
    </div>
  );
}

function InlineSender({
  task,
  sender,
  restoreCursor,
  replayRevision,
  onBeforeEdit,
  onRemove,
  ...props
}: SenderProps & {
  task: Task | undefined;
  sender: RefObject<ComponentRef<typeof Sender> | null>;
  restoreCursor: RefObject<ComposerSelection | null>;
  replayRevision: number;
  onBeforeEdit(): void;
  onRemove(offset: number): void;
}) {
  const value = props.value ?? '';
  const context = task?.context;
  const [slots, setSlots] = useState(() => slotsFor(value, context));
  const [sameValueEdits, recheckSlots] = useState(0);
  const previousReplay = useRef(replayRevision);
  function insertText(text: string) {
    const editor = sender.current?.inputElement;
    if (!editor || props.readOnly || props.disabled) return;
    onBeforeEdit();
    const range = composerSelectionRange(editor) ?? document.createRange();
    if (!editor.contains(range.startContainer)) {
      range.selectNodeContents(editor);
      range.collapse(false);
    }
    // Sender.insert 会短暂优先使用失焦前的旧选区。只对这条已知路径用标准
    // Range 插入单个文本节点，再交回 Sender 的 input/序列化流程。
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    range.setStart(node, text.length);
    range.collapse(true);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    editor.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }),
    );
  }
  // slotConfig 是初始化配置。只同步外部替换，不用每次按键重建编辑器和选区。
  useEffect(() => {
    const replay = previousReplay.current !== replayRevision;
    previousReplay.current = replayRevision;
    const current = sender.current?.getValue();
    if (!current) return;
    const annotationValues = current.slotConfig
      .filter((slot) => isComposerBlockKey(slot.key))
      .map(composerSlotText);
    const blocks = composerDraftBlocks(value, context);
    if (
      !replay &&
      current.value === value &&
      composerTaskOffset(current.slotConfig, taskKey) ===
        (context ? inputContextOffset(value, context) : undefined) &&
      blocks.length === annotationValues.length &&
      blocks.every((block, index) => block.value === annotationValues[index])
    )
      return;
    const editor = sender.current?.inputElement;
    if (!restoreCursor.current && editor && document.activeElement === editor) {
      restoreCursor.current = readComposerSelection(editor, current.slotConfig);
    }
    setSlots(slotsFor(value, context));
  }, [value, context, sender, restoreCursor, replayRevision, sameValueEdits]);
  useLayoutEffect(() => {
    const selection = restoreCursor.current;
    if (!selection) return;
    const frame = requestAnimationFrame(() => {
      if (restoreCursor.current !== selection) return;
      const editor = sender.current?.inputElement;
      if (editor && !(editor instanceof HTMLTextAreaElement)) {
        restoreComposerSelection(editor, sender.current!.getValue().slotConfig, selection);
        restoreCursor.current = null;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [slots, sender, restoreCursor]);
  return (
    <InlineTaskContext.Provider
      value={
        task
          ? {
              ...task,
              ...(task.controls
                ? {
                    controls: {
                      ...task.controls,
                      onRemove: () => onRemove(inputContextOffset(value, task.context)),
                    },
                  }
                : {}),
            }
          : null
      }
    >
      <div
        className="knowledge-message-sender"
        onCopyCapture={(event) => {
          const editor = sender.current?.inputElement;
          if (!editor) return;
          const range = composerSelectionRange(editor);
          if (!range || range.collapsed) return;
          event.preventDefault();
          event.stopPropagation();
          event.clipboardData.setData(
            'text/plain',
            serializeComposerRange(range, sender.current!.getValue().slotConfig),
          );
        }}
        onCutCapture={(event) => {
          const editor = sender.current?.inputElement;
          if (!editor) return;
          const range = composerSelectionRange(editor);
          if (!range || range.collapsed) return;
          event.preventDefault();
          event.stopPropagation();
          event.clipboardData.setData(
            'text/plain',
            serializeComposerRange(range, sender.current!.getValue().slotConfig),
          );
          if (props.readOnly || props.disabled) return;
          window.getSelection()?.removeAllRanges();
          window.getSelection()?.addRange(range);
          insertText('');
        }}
        onPasteCapture={(event) => {
          const text = event.clipboardData.getData('text/plain');
          if (!text || !sender.current?.inputElement?.contains(event.target as Node)) return;
          event.preventDefault();
          event.stopPropagation();
          if (props.readOnly || props.disabled) return;
          // 组件库默认粘贴会把换行转成块节点，破坏插槽位置信息。
          // 只插入文本节点，正文与换行均不转成块元素。
          insertText(text.replace(/\r\n?/g, '\n'));
        }}
      >
        <Sender
          {...props}
          ref={sender}
          slotConfig={slots}
          aria-multiline="true"
          aria-label={props.placeholder}
          readOnly={Boolean(props.readOnly || props.disabled)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return false;
            if (event.key === 'Enter' && event.shiftKey) {
              event.preventDefault();
              if (!props.readOnly && !props.disabled) insertText('\n');
              return false;
            }
            return props.onKeyDown?.(event);
          }}
          onChange={(next, event, nextSlots, skill) => {
            // Chromium 需要末尾占位换行才能把光标落在新行。Sender 每次输入前会
            // 清理 br；在读取正文后补回占位，不进入 getValue 的文本或任务位置。
            const editor = sender.current?.inputElement;
            if (next.endsWith('\n') && editor && editor.lastChild?.nodeName !== 'BR')
              editor.appendChild(document.createElement('br'));
            if (next !== value) props.onChange?.(next, event, nextSlots, skill);
            else recheckSlots((revision) => revision + 1);
            const nextConfig = nextSlots ?? [];
            const selection = editor ? readComposerSelection(editor, nextConfig) : null;
            if (!task && !composerDraftBlocks(next).length) restoreCursor.current = selection;
            if (!task) return;
            const offset = composerTaskOffset(nextConfig, taskKey);
            if (offset === undefined) {
              let cursor = Math.min(inputContextOffset(value, task.context), next.length);
              cursor = selection?.start ?? cursor;
              onRemove(cursor);
            } else if (offset !== inputContextOffset(next, task.context))
              task.controls?.onChange({ ...task.context, textOffset: offset });
          }}
        />
      </div>
    </InlineTaskContext.Provider>
  );
}
