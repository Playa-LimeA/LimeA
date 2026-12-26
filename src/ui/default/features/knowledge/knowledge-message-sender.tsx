import {
  ConversationCommandChip,
  conversationCommandIcons,
} from '../chat/conversation-command-chip';
import { Sparkle } from 'lucide-react';
import type { SkillsApi } from '../../../../shared/contracts/skills';
import { serializeComposerMention } from '../../../../shared/composer-mention';
import { PluginCatalogContext } from '../../../../plugins/renderer/tool-presentation';
import type { ConversationMode } from '../../../../shared/contracts/conversation-mode';
import { composerPluginOptions } from '../chat/composer-plugins';
import { ComposerAddMenu } from '../chat/composer-add-menu';
import { ComposerMentionChip, ComposerPluginIcon } from '../chat/composer-mention-chip';
import { useComposerSkills } from '../chat/use-composer-skills';
import type { ComposerSuggestion } from '../chat/use-next-message-suggestion';
import {
  COMMAND_SLOT_KEY,
  composerSlashQuery,
  filterComposerCommands,
  type ComposerCommandOption,
  type ComposerMenuOption,
  type SlashQuery,
} from '../chat/composer-command';
import type { ConversationCommandId } from '../../../../shared/contracts/conversation-commands';
import { useTranslation } from 'react-i18next';
import { Popover, PopoverAnchor, PopoverContent } from '../../components/ui/popover';
import { Sender, type SenderProps } from '@ant-design/x';
import {
  Fragment,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ComponentRef,
  type ReactNode,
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
  mentionSlotPrefix,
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

function slotsFor(
  value: string,
  context?: MessageInputContext,
  command?: ConversationCommandId,
  removeCommand?: () => void,
  removeMention?: (key: string) => void,
): Slots {
  const offset = context ? inputContextOffset(value, context) : undefined;
  const slots: Slots[number][] = command
    ? [
        {
          type: 'custom',
          key: COMMAND_SLOT_KEY,
          formatResult: () => '',
          customRender: () => (
            <ConversationCommandChip command={command} onRemove={removeCommand} />
          ),
        },
      ]
    : [];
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
    const isMention = block.kind === 'skill' || block.kind === 'plugin';
    const key = `${isMention ? mentionSlotPrefix : block.kind === 'prompt' ? promptSlotPrefix : annotationSlotPrefix}${crypto.randomUUID()}`;
    slots.push({
      type: 'custom',
      key,
      formatResult: () => block.value,
      customRender: () =>
        isMention ? (
          <ComposerMentionChip
            kind={block.kind}
            name={block.name}
            label={block.label}
            onRemove={() => removeMention?.(key)}
          />
        ) : (
          <span
            className="annotation-composer-block"
            onKeyDown={(event) => event.stopPropagation()}
          >
            <UserMessageContent content={block.value} />
          </span>
        ),
    });
    cursor = block.end;
  }
  appendText(value.length);
  return slots;
}

type SenderFooter = Extract<SenderProps['footer'], (...args: never[]) => ReactNode>;

type Props = Omit<SenderProps, 'footer' | 'prefix' | 'suffix'> & {
  skillsServices?: SkillsApi | undefined;
  skillsAllowed?: boolean;
  pluginMode?: ConversationMode | undefined;
  task?: Task | undefined;
  command?: ConversationCommandId | undefined;
  commandOptions?: readonly ComposerCommandOption[] | undefined;
  focusRequest?: string | undefined;
  suggestion?: ComposerSuggestion;
  onRestoreDraft(value: ComposerHistoryValue): void;
  onPickAttachment?: (() => void) | undefined;
  stopMenuLabel?: string | undefined;
  renderToolbar(addMenu: ReactNode, actions: Parameters<SenderFooter>[1]): ReactNode;
};

/** 知识库与标注草稿复用 Sender 原生插槽，其他草稿保留普通文本输入。 */
export function KnowledgeMessageSender({
  task,
  command,
  commandOptions = [],
  skillsServices,
  skillsAllowed = false,
  pluginMode,
  onRestoreDraft,
  focusRequest,
  suggestion,
  onPickAttachment,
  stopMenuLabel,
  renderToolbar,
  ...props
}: Props) {
  const { t } = useTranslation('shell');
  const suggestionDescriptionId = useId();
  const [menu, setMenu] = useState<{ query: SlashQuery } | null>(null);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [activeOption, setActiveOption] = useState(0);
  const composing = useRef(false);
  const menuElement = useRef<HTMLDivElement>(null);
  const sender = useRef<ComponentRef<typeof Sender>>(null);
  const restoreCursor = useRef<ComposerSelection | null>(null);
  const value = props.value ?? '';
  const disabled = Boolean(props.disabled || props.readOnly);
  const menuOpen = !disabled && (Boolean(menu) || addMenuOpen);
  const skills = useComposerSkills(skillsServices, menuOpen);
  const {
    plugins,
    failed: pluginReadFailed,
    refresh: refreshPlugins,
  } = useContext(PluginCatalogContext);
  const pluginMenuOpen = Boolean(menuOpen && pluginMode && command !== 'side-chat');
  useEffect(() => {
    if (pluginMenuOpen) void refreshPlugins();
  }, [pluginMenuOpen, refreshPlugins]);
  useEffect(() => {
    if (disabled) {
      setMenu(null);
      setAddMenuOpen(false);
    }
  }, [disabled]);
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
  const inline = Boolean(command) || Boolean(task) || composerDraftBlocks(value).length > 0;
  const suggestionText =
    !inline && !disabled && !menuOpen && value === '' ? suggestion?.text : null;
  const history = useComposerHistory({
    value,
    command,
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
  const selectedMentions = composerDraftBlocks(value, task?.context).filter(
    (block) => block.kind === 'skill' || block.kind === 'plugin',
  );
  const allOptions: ComposerMenuOption[] = [
    ...commandOptions.map((option) => ({ ...option, kind: 'command' as const })),
    ...skills.skills.map((skill) => ({
      id: `skill:${skill.name}`,
      kind: 'skill' as const,
      name: skill.name,
      label: skill.displayName ?? skill.name,
      description: skill.modelInvocable
        ? skill.description
        : t('chat.skillMentions.manualDescription', { description: skill.description }),
      disabled: skills.failed
        ? t('chat.skillMentions.loadFailed')
        : !skillsAllowed
          ? t('chat.skillMentions.modeUnavailable')
          : command === 'side-chat'
            ? t('chat.skillMentions.sideChatUnavailable')
            : !skill.enabled
              ? t('chat.skillMentions.disabled')
              : !skill.userInvocable
                ? t('chat.skillMentions.hidden')
                : undefined,
    })),
    ...composerPluginOptions(plugins, pluginMenuOpen ? pluginMode : undefined),
  ];
  const choices = filterComposerCommands(allOptions, menu?.query?.query ?? '');
  const activeIndex =
    choices[activeOption] && !choices[activeOption]?.disabled
      ? activeOption
      : Math.max(
          0,
          choices.findIndex((option) => !option.disabled),
        );
  useEffect(() => {
    menuElement.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, choices.length]);
  function replaceRange(start: number, end: number, replacement: string) {
    const next = value.slice(0, start) + replacement + value.slice(end);
    const context = task?.context;
    const offset = context ? inputContextOffset(value, context) : undefined;
    history.replace(
      {
        value: next,
        command,
        inputContext:
          context && offset !== undefined
            ? {
                ...context,
                textOffset:
                  offset >= end
                    ? offset + replacement.length - (end - start)
                    : Math.min(offset, start),
              }
            : undefined,
      },
      { selection: { start: start + replacement.length, end: start + replacement.length } },
    );
  }
  function chooseOption(option: ComposerMenuOption, query?: SlashQuery) {
    if (option.disabled || disabled || composing.current) return false;
    // 添加首个标签时 Sender 会重挂载工具栏；新触发器应从关闭状态开始。
    if (!query) setAddMenuOpen(false);
    if (option.kind === 'command') {
      const next = query ? value.slice(0, query.start) + value.slice(query.end) : value;
      history.replace({ value: next, inputContext: task?.context, command: option.id });
    } else {
      const alreadySelected = selectedMentions.some(
        (item) => item.kind === option.kind && item.name === option.name,
      );
      const mention = alreadySelected
        ? ''
        : serializeComposerMention(option.kind, option.name, option.label);
      if (query) replaceRange(query.start, query.end, mention ? `${mention} ` : '');
      else if (mention) {
        const separator = value && !/\s$/.test(value) ? ' ' : '';
        const appended = `${separator}${mention} `;
        // 未闭合的代码块会吞掉草稿末尾的引用，将标签放在正文前保留原文。
        const visible = composerDraftBlocks(value + appended).some(
          (block) => block.start === value.length + separator.length && block.value === mention,
        );
        if (visible) replaceRange(value.length, value.length, appended);
        else replaceRange(0, 0, `${mention}\n\n`);
      }
    }
    requestAnimationFrame(focusEditor);
    return true;
  }
  function focusEditor() {
    sender.current?.inputElement?.focus({ preventScroll: true });
  }
  const choose = (id: string) => {
    const option = choices.find((option) => option.id === id);
    const query = readSlashQuery();
    if (option && query && chooseOption(option, query)) setMenu(null);
  };
  const removeCommand = () =>
    history.replace({ value, inputContext: task?.context, command: undefined });
  const removeMention = (start: number, end: number) => {
    const block = selectedMentions.find((item) => item.start === start && item.end === end);
    if (block) replaceRange(block.start, block.end, '');
  };
  function readSlashQuery() {
    const editor = sender.current?.inputElement;
    if (!editor) return null;
    const current = sender.current!.getValue();
    const cursor =
      editor instanceof HTMLTextAreaElement
        ? editor.selectionStart
        : readComposerSelection(editor, current.slotConfig)?.start;
    return cursor == null ? null : composerSlashQuery(current.value, cursor);
  }
  function refreshMenu() {
    if (addMenuOpen || disabled || sender.current?.inputElement !== document.activeElement) return;
    const query = readSlashQuery();
    setMenu(query ? { query } : null);
    setActiveOption(
      Math.max(
        0,
        filterComposerCommands(allOptions, query?.query ?? '').findIndex(
          (option) => !option.disabled,
        ),
      ),
    );
  }
  const addMenu = (
    <ComposerAddMenu
      open={addMenuOpen}
      disabled={disabled}
      options={allOptions}
      status={{
        ...(skills.loading
          ? { skill: { label: t('skills.loading') } }
          : skills.failed
            ? { skill: { label: t('chat.skillMentions.retry'), retry: skills.retry } }
            : {}),
        ...(pluginMenuOpen && pluginReadFailed
          ? {
              plugin: { label: t('chat.pluginMentions.retry'), retry: () => void refreshPlugins() },
            }
          : {}),
      }}
      onChoose={chooseOption}
      onRestoreFocus={focusEditor}
      onPickAttachment={onPickAttachment}
      stopLabel={stopMenuLabel}
      onStop={props.onCancel}
      onOpenChange={(open) => {
        if (open && (disabled || composing.current)) return;
        if (open) {
          suggestion?.dismiss();
          setMenu(null);
        }
        setAddMenuOpen(open);
      }}
    />
  );
  const footer: SenderFooter = (_actions, info) =>
    renderToolbar(
      <>
        {addMenu}
        {suggestionText && (
          <span id={suggestionDescriptionId} className="next-message-suggestion-hint">
            <span className="sr-only">{suggestionText}</span>
            <kbd>Tab</kbd> {t('chat.nextMessageSuggestion.use')}
          </span>
        )}
      </>,
      info,
    );
  return (
    <Popover
      open={Boolean(menu)}
      onOpenChange={(open) => {
        if (!open) setMenu(null);
      }}
    >
      <PopoverAnchor asChild>
        <div
          ref={history.scope}
          className="composer-history-scope"
          onBeforeInputCapture={(event) => {
            if (sender.current?.inputElement?.contains(event.target as Node)) suggestion?.dismiss();
          }}
          onCompositionStartCapture={(event) => {
            if (sender.current?.inputElement?.contains(event.target as Node)) {
              suggestion?.dismiss();
              composing.current = true;
            }
          }}
          onCompositionEndCapture={(event) => {
            if (!sender.current?.inputElement?.contains(event.target as Node)) return;
            composing.current = false;
            requestAnimationFrame(() => refreshMenu());
          }}
          onKeyUpCapture={(event) => {
            if (
              composing.current ||
              event.nativeEvent.isComposing ||
              event.ctrlKey ||
              event.metaKey ||
              event.altKey ||
              (event.key.length !== 1 && event.key !== 'Backspace')
            )
              return;
            const editor = sender.current?.inputElement;
            if (
              !editor ||
              props.readOnly ||
              props.disabled ||
              !editor.contains(event.target as Node)
            )
              return;
            refreshMenu();
          }}
          onKeyDownCapture={(event) => {
            if (addMenuOpen) return;
            const editor = sender.current?.inputElement;
            if (!editor?.contains(event.target as Node) || props.disabled || props.readOnly) return;
            if (
              event.target instanceof Element &&
              event.target.closest('.conversation-command-chip-remove')
            )
              return;
            if (
              composing.current ||
              event.nativeEvent.isComposing ||
              event.nativeEvent.keyCode === 229
            ) {
              if (event.key === 'Enter') event.stopPropagation();
              return;
            }
            if (!menu) {
              if (
                suggestion &&
                !event.defaultPrevented &&
                editor instanceof HTMLTextAreaElement &&
                editor === document.activeElement &&
                editor.value === '' &&
                !event.ctrlKey &&
                !event.metaKey &&
                !event.altKey &&
                !event.shiftKey &&
                !event.repeat
              ) {
                if (event.key === 'Escape') {
                  suggestion.dismiss();
                  if (suggestionText) {
                    event.preventDefault();
                    event.stopPropagation();
                    return;
                  }
                } else if (event.key === 'Tab' && suggestionText) {
                  const accepted = suggestion.accept();
                  if (accepted) {
                    event.preventDefault();
                    event.stopPropagation();
                    // 受控草稿替换不会进入浏览器的原生撤销栈。
                    history.replace({ value: accepted }, { trackPlainText: true });
                    return;
                  }
                }
              }
              if (command && event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                event.stopPropagation();
                props.onSubmit?.(value);
                return;
              }
              if (command && event.key === 'Backspace') {
                const selection = readComposerSelection(
                  editor,
                  sender.current!.getValue().slotConfig,
                );
                if (selection?.start === 0 && selection.end === 0) {
                  event.preventDefault();
                  event.stopPropagation();
                  removeCommand();
                }
              }
              return;
            }
            if (['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(event.key)) {
              event.preventDefault();
              event.stopPropagation();
              if (event.key === 'Escape') setMenu(null);
              else if (event.key === 'Enter') {
                const option = choices[activeIndex];
                if (option) choose(option.id);
              } else
                setActiveOption(() => {
                  const direction = event.key === 'ArrowDown' ? 1 : -1;
                  for (let offset = 1; offset <= choices.length; offset++) {
                    const candidate =
                      (activeIndex + offset * direction + choices.length) % choices.length;
                    if (!choices[candidate]?.disabled) return candidate;
                  }
                  return activeIndex;
                });
            }
          }}
          onBlurCapture={(event) => {
            const editor = sender.current?.inputElement;
            if (editor?.contains(event.target as Node) && !editor.contains(event.relatedTarget))
              suggestion?.hide();
            if (
              !sender.current?.inputElement?.contains(event.relatedTarget as Node | null) &&
              !menuElement.current?.contains(event.relatedTarget as Node | null)
            )
              setMenu(null);
          }}
        >
          {menu && (
            <PopoverContent
              ref={menuElement}
              className="conversation-command-menu"
              side="top"
              sideOffset={8}
              onOpenAutoFocus={(event) => event.preventDefault()}
              onCloseAutoFocus={(event) => event.preventDefault()}
              onInteractOutside={(event) => {
                if (sender.current?.inputElement?.contains(event.target as Node))
                  event.preventDefault();
              }}
              role="listbox"
              aria-label={t('chat.skillMentions.menu')}
            >
              {choices.map((option, index) => {
                const Icon =
                  option.kind === 'command' ? conversationCommandIcons[option.id] : Sparkle;
                return (
                  <Fragment key={option.id}>
                    {(index === 0 || choices[index - 1]?.kind !== option.kind) && (
                      <div className="conversation-command-menu-heading">
                        {t(
                          option.kind === 'command'
                            ? 'chat.conversationCommands.menu'
                            : option.kind === 'skill'
                              ? 'settings.skills'
                              : 'settings.plugins',
                        )}
                      </div>
                    )}
                    <button
                      key={option.id}
                      type="button"
                      role="option"
                      aria-selected={index === activeIndex}
                      aria-disabled={Boolean(option.disabled)}
                      title={`${option.kind === 'command' ? option.label : option.name}：${option.disabled ?? option.description}`}
                      className="conversation-command-option"
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => setActiveOption(index)}
                      onClick={() => choose(option.id)}
                    >
                      {option.kind === 'plugin' ? (
                        <ComposerPluginIcon name={option.name} className="size-icon-md" />
                      ) : (
                        <Icon aria-hidden="true" className="size-icon-md" />
                      )}
                      <span>{option.label}</span>
                      <small>{option.disabled ?? option.description}</small>
                    </button>
                  </Fragment>
                );
              })}
              {skillsServices && (skills.loading || skills.failed) && (
                <div className="conversation-command-empty" role="status">
                  {skills.loading ? (
                    t('skills.loading')
                  ) : (
                    <button
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={skills.retry}
                    >
                      {t('chat.skillMentions.retry')}
                    </button>
                  )}
                </div>
              )}
              {pluginMenuOpen && pluginReadFailed && (
                <div className="conversation-command-empty" role="status">
                  <button
                    type="button"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => void refreshPlugins()}
                  >
                    {t('chat.pluginMentions.retry')}
                  </button>
                </div>
              )}
              {!choices.length &&
                !skills.loading &&
                !skills.failed &&
                !(pluginMenuOpen && pluginReadFailed) && (
                  <p className="conversation-command-empty">
                    {t('chat.conversationCommands.noMatch')}
                  </p>
                )}
            </PopoverContent>
          )}
          {inline ? (
            <InlineSender
              {...props}
              footer={footer}
              suffix={false}
              onChange={history.change}
              task={task}
              command={command}
              removeCommand={removeCommand}
              removeMention={removeMention}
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
              aria-label={props.placeholder}
              aria-describedby={suggestionText ? suggestionDescriptionId : undefined}
              placeholder={suggestionText ?? props.placeholder}
              footer={footer}
              suffix={false}
              ref={sender}
              onChange={(next, event, slots, skill) => {
                suggestion?.dismiss();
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
      </PopoverAnchor>
    </Popover>
  );
}

function InlineSender({
  task,
  command,
  removeCommand,
  removeMention,
  sender,
  restoreCursor,
  replayRevision,
  onBeforeEdit,
  onRemove,
  ...props
}: SenderProps & {
  task: Task | undefined;
  command: ConversationCommandId | undefined;
  removeCommand: () => void;
  removeMention: (start: number, end: number) => void;
  sender: RefObject<ComponentRef<typeof Sender> | null>;
  restoreCursor: RefObject<ComposerSelection | null>;
  replayRevision: number;
  onBeforeEdit(): void;
  onRemove(offset: number): void;
}) {
  const value = props.value ?? '';
  const context = task?.context;
  const removeCommandRef = useRef(removeCommand);
  removeCommandRef.current = removeCommand;
  const removeMentionRef = useRef(removeMention);
  removeMentionRef.current = removeMention;
  const removeMentionSlot = useCallback(
    (key: string) => {
      const current = sender.current?.getValue();
      if (!current || props.readOnly || props.disabled) return;
      let start = 0;
      for (const slot of current.slotConfig) {
        const length = composerSlotText(slot).length;
        if (slot.key === key) {
          removeMentionRef.current(start, start + length);
          return;
        }
        start += length;
      }
    },
    [props.disabled, props.readOnly, sender],
  );
  const [slots, setSlots] = useState(() =>
    slotsFor(value, context, command, () => removeCommandRef.current(), removeMentionSlot),
  );
  const [sameValueEdits, recheckSlots] = useState(0);
  const previousReplay = useRef(replayRevision);
  const previousCommand = useRef(command);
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
      current.slotConfig.some((slot) => slot.key === COMMAND_SLOT_KEY) === Boolean(command) &&
      (!command ||
        current.slotConfig.find((slot) => slot.type !== 'text' || slot.value)?.key ===
          COMMAND_SLOT_KEY) &&
      previousCommand.current === command &&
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
    previousCommand.current = command;
    setSlots(
      slotsFor(value, context, command, () => removeCommandRef.current(), removeMentionSlot),
    );
  }, [
    value,
    context,
    command,
    sender,
    restoreCursor,
    replayRevision,
    sameValueEdits,
    removeMentionSlot,
  ]);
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
          if (!editor?.contains(event.target as Node)) return;
          const range = composerSelectionRange(editor);
          if (!range || range.collapsed) return;
          event.preventDefault();
          event.stopPropagation();
          event.clipboardData.setData(
            'text/plain',
            serializeComposerRange(range, sender.current!.getValue().slotConfig, true),
          );
        }}
        onCutCapture={(event) => {
          const editor = sender.current?.inputElement;
          if (!editor?.contains(event.target as Node)) return;
          const range = composerSelectionRange(editor);
          if (!range || range.collapsed) return;
          event.preventDefault();
          event.stopPropagation();
          event.clipboardData.setData(
            'text/plain',
            serializeComposerRange(range, sender.current!.getValue().slotConfig, true),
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
            if (
              next !== value ||
              Boolean(command) !== Boolean(nextSlots?.some((slot) => slot.key === COMMAND_SLOT_KEY))
            )
              props.onChange?.(next, event, nextSlots, skill);
            else recheckSlots((revision) => revision + 1);
            const nextConfig = nextSlots ?? [];
            const selection = editor ? readComposerSelection(editor, nextConfig) : null;
            if (!task && !command && !composerDraftBlocks(next).length)
              restoreCursor.current = selection;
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
