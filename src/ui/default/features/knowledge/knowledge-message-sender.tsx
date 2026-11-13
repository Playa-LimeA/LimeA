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

function slotsFor(value: string, context: MessageInputContext): Slots {
  const offset = inputContextOffset(value, context);
  return [
    { type: 'text', value: value.slice(0, offset) },
    { type: 'custom', key: taskKey, formatResult: () => '', customRender: () => <InlineTask /> },
    { type: 'text', value: value.slice(offset) },
  ];
}

function taskOffset(slots: Slots): number | undefined {
  let offset = 0;
  for (const slot of slots) {
    if (slot.key === taskKey) return offset;
    if (slot.type === 'text') offset += slot.value?.length ?? 0;
  }
  return undefined;
}

type Props = SenderProps & {
  task?: Task | undefined;
};

/** 保留普通 Sender 文本输入；知识库草稿才启用组件库原生的行内插槽。 */
export function KnowledgeMessageSender({ task, ...props }: Props) {
  const sender = useRef<ComponentRef<typeof Sender>>(null);
  const restoreCursor = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (task || restoreCursor.current === null) return;
    const input = sender.current?.inputElement;
    if (input instanceof HTMLTextAreaElement) {
      input.focus();
      input.setSelectionRange(restoreCursor.current, restoreCursor.current);
    }
    restoreCursor.current = null;
  }, [task]);
  return task ? (
    <InlineSender
      {...props}
      task={task}
      sender={sender}
      onRemove={(offset) => {
        restoreCursor.current = offset;
        task.controls?.onRemove();
      }}
    />
  ) : (
    <Sender {...props} ref={sender} />
  );
}

function InlineSender({
  task,
  sender,
  onRemove,
  ...props
}: SenderProps & {
  task: Task;
  sender: RefObject<ComponentRef<typeof Sender> | null>;
  onRemove(offset: number): void;
}) {
  const value = props.value ?? '';
  const [slots, setSlots] = useState(() => slotsFor(value, task.context));
  function insertText(text: string) {
    sender.current?.insert([{ type: 'text', value: text }]);
  }
  // slotConfig 是初始化配置。只同步外部替换，不用每次按键重建编辑器和选区。
  useEffect(() => {
    const current = sender.current?.getValue();
    if (
      !current ||
      (current.value === value &&
        taskOffset(current.slotConfig) === inputContextOffset(value, task.context))
    )
      return;
    setSlots(slotsFor(value, task.context));
  }, [value, task.context, sender]);
  return (
    <InlineTaskContext.Provider
      value={{
        ...task,
        ...(task.controls
          ? {
              controls: {
                ...task.controls,
                onRemove: () => onRemove(inputContextOffset(value, task.context)),
              },
            }
          : {}),
      }}
    >
      <div
        className="knowledge-message-sender"
        onPasteCapture={(event) => {
          const text = event.clipboardData.getData('text/plain');
          if (!text || !sender.current?.inputElement?.contains(event.target as Node)) return;
          event.preventDefault();
          event.stopPropagation();
          if (props.readOnly || props.disabled) return;
          // 组件库默认粘贴会把换行转成块节点，破坏插槽位置信息。
          // 仍用其原生 insert，确保正文与换行都是文本节点。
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
            const offset = taskOffset(nextSlots ?? []);
            if (offset === undefined) {
              let cursor = Math.min(inputContextOffset(value, task.context), next.length);
              const selection = window.getSelection();
              if (selection?.focusNode && editor?.contains(selection.focusNode)) {
                const range = document.createRange();
                range.selectNodeContents(editor);
                range.setEnd(selection.focusNode, selection.focusOffset);
                cursor = range.toString().length;
              }
              onRemove(cursor);
            } else if (offset !== inputContextOffset(next, task.context))
              task.controls?.onChange({ ...task.context, textOffset: offset });
          }}
        />
      </div>
    </InlineTaskContext.Provider>
  );
}
