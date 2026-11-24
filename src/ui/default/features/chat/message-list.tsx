import { ConversationCommandChip } from './conversation-command-chip';
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ArrowDown,
  Bot,
  Check,
  CircleAlert,
  Copy,
  GitBranch,
  MessageSquareQuote,
  TextQuote,
  UserRound,
  type LucideIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Bubble, BubbleContent } from '../../components/ui/bubble';
import { Button } from '../../components/ui/button';
import { Skeleton } from '../../components/ui/skeleton';
import type { ChatMessage, ChatApi } from '../../../../shared/contracts/chat';
import type { FileReference } from '../../../../shared/file-reference';
import { AssistantMessage } from './assistant-message';
import { UserMessageContent } from './user-message-content';
import { AttachmentList } from './composer-attachments';
import { preloadAssistantMarkdown } from './assistant-markdown';
import { completedMessageActions } from './message-events';
import { SpeechButton } from '../speech/speech-button';
import { ConversationTurnNavigator } from './conversation-turn-navigator';
import { modelRequestLabel, type RequestDetailsIdentity } from './model-request-feedback';
import { ContextCompactionNotice } from './context-compaction-feedback';
import { FileChangeTurn } from './file-change-turn';
import type { FileChangeCardApi, FileChangeCardCache } from './use-file-change-card';
import type { FileChangeDetailsIdentity } from './file-change-details';
import { CommandNavigationContext, commandExecutionId } from './tools/command-view-context';

interface MessageListProps {
  variant?: 'conversation' | 'subagent';
  fileChangeServices: FileChangeCardApi;
  onOpenChanges: (identity: FileChangeDetailsIdentity) => void;
  onOpenFileReference?: ((reference: FileReference, sessionId: string) => void) | undefined;
  onOpenRequestDetails: (identity: RequestDetailsIdentity) => void;
  messages: ChatMessage[];
  getToolResult: ChatApi['getToolResult'];
  reasoningPreferences: Map<string, boolean>;
  userAvatarUrl: string | null;
  assistantAvatarUrl: string | null;
  isLoading: boolean;
  isLoadingOlder: boolean;
  hasOlder: boolean;
  isRunning: boolean;
  error: string | null;
  /** 从已完成的助手消息分出新会话；未提供时不显示分支操作。 */
  onBranch?: (messageId: string) => void;
  /** 就已完成的消息在侧边对话中追问；未提供时不显示。 */
  onAskSide?: (message: ChatMessage) => void;
  /** 把已完成的助手回答放入主输入框草稿；未提供时不显示。 */
  onQuote?: (message: ChatMessage) => void;
  /** 用户消息气泡上方的附注，例如侧聊一轮引用的主聊消息。 */
  messageNote?: (message: ChatMessage) => ReactNode;
  onLoadOlder: () => void;
  onClearError: () => void;
}

const chatErrorKeys = {
  'knowledge-target-unavailable': 'knowledge.taskContext.unavailable',
  'knowledge-task-unavailable': 'knowledge.taskContext.taskUnavailable',
  'knowledge-context-unavailable': 'knowledge.taskContext.taskUnavailable',
  'image-model-unsupported': 'chat.tools.errors.image-model-unsupported',
  'image-reference-missing': 'chat.tools.errors.image-reference-missing',
  'image-file-changed': 'chat.tools.errors.image-file-changed',
  'image-request-limit': 'chat.tools.errors.image-request-limit',
  'image-dimensions-exceeded': 'chat.tools.errors.image-dimensions-exceeded',
  'invalid-reasoning-selection': 'chat.errors.invalidReasoning',
  'reasoning-save-failed': 'chat.errors.reasoningSaveFailed',
  'permission-save-failed': 'chat.errors.permissionSaveFailed',
  'workspace-invalid': 'chat.errors.workspaceInvalid',
  'sidebar-save-failed': 'chat.sidebarSaveFailed',
  'session-busy': 'chat.errors.sessionBusy',
  'tool-call-limit': 'chat.errors.toolLimit',
  'tool-result-unknown': 'chat.tools.errors.tool-result-unknown',
  'plugin-tool-required': 'chat.errors.pluginToolRequired',
  'plugin-tool-unavailable': 'chat.errors.pluginToolUnavailable',
  'tool-unavailable': 'chat.errors.toolUnavailable',
  'tools-unavailable': 'chat.errors.toolUnavailable',
  'tool-input-too-large': 'chat.errors.toolInputTooLarge',
  'model-timeout': 'chat.errors.modelTimeout',
  'model-request-failed': 'chat.errors.modelRequestFailed',
  'conversation-storage-failed': 'chat.errors.storageFailed',
  'context-compaction-failed': 'chat.errors.contextCompactionFailed',
  'context-compaction-limit': 'chat.errors.contextCompactionLimit',
  'context-history-too-large': 'chat.errors.contextHistoryTooLarge',
  'context-no-compressible-history': 'chat.errors.contextNoCompressibleHistory',
  'context-output-limit-too-large': 'chat.errors.contextOutputLimitTooLarge',
  'context-archive-context-budget': 'chat.errors.contextArchiveBudget',
  'context-archive-result-budget': 'chat.errors.contextArchiveBudget',
  'knowledge-context-budget-exhausted': 'chat.errors.contextArchiveBudget',
  'knowledge-context-window-exhausted': 'chat.errors.contextArchiveBudget',
  'context-archive-unavailable': 'chat.errors.contextArchiveUnavailable',
  'run-state-unconfirmed': 'chat.errors.runUnconfirmed',
  'model-output-too-large': 'chat.errors.outputTooLarge',
  'model-output-limit': 'chat.errors.outputLimit',
  'model-empty-response': 'chat.errors.emptyResponse',
  'model-output-blocked': 'chat.errors.outputBlocked',
  'model-output-limit-unknown': 'chat.errors.outputLimitUnknown',
  'messages-load-failed': 'chat.errors.messagesLoadFailed',
  'chat-service-unavailable': 'chat.errors.serviceUnavailable',
} as const;

// 代码块、推理详情等内层滚动区先消费自己的向上滚动，不改变主时间线的跟随意图。
function consumesUpwardScroll(target: EventTarget | null, viewport: HTMLElement) {
  for (
    let element = target instanceof Element ? target : null;
    element && element !== viewport;
    element = element.parentElement
  ) {
    if (
      element.scrollTop > 0 &&
      element.scrollHeight > element.clientHeight &&
      /auto|scroll/.test(getComputedStyle(element).overflowY)
    )
      return true;
  }
  return false;
}

export function MessageList({
  variant = 'conversation',
  fileChangeServices,
  onOpenChanges,
  onOpenFileReference,
  messages: allMessages,
  onOpenRequestDetails,
  getToolResult,
  reasoningPreferences,
  userAvatarUrl,
  assistantAvatarUrl,
  isLoading,
  isLoadingOlder,
  hasOlder,
  isRunning,
  error,
  onBranch,
  onAskSide,
  onQuote,
  messageNote,
  onLoadOlder,
  onClearError,
}: MessageListProps) {
  const { t } = useTranslation('shell');
  const messages = useMemo(
    () =>
      allMessages.filter(
        (message) =>
          message.command?.command !== 'compact' ||
          message.command.modelVisible ||
          message.content.trim() ||
          message.contextCompaction,
      ),
    [allMessages],
  );
  const commandNavigation = useContext(CommandNavigationContext);
  const navigatedCommand = useRef<string | null>(null);
  useEffect(() => {
    // 欢迎页阶段预取代码；历史仍按会话分页读取，不提前载入消息。
    void preloadAssistantMarkdown().catch(() => {});
  }, []);
  const scrollElementRef = useRef<HTMLDivElement>(null);
  const shouldStickToBottom = useRef(true);
  const returningToLatest = useRef(false);
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  const [hasNewContent, setHasNewContent] = useState(false);
  const lastScroll = useRef({ top: 0, height: 0, client: 0 });
  const lastTail = useRef<ChatMessage | null>(null);
  const loadOlderLocked = useRef(false);
  const toolPreferences = useRef(new Map<string, boolean>());
  const processPreferences = useRef(new Map<string, boolean>());
  const fileChangePreferences = useRef(new Map<string, boolean>());
  const fileChangeCache = useRef<FileChangeCardCache>(new Map());
  const messageCount = useRef(messages.length);
  messageCount.current = messages.length;
  const scrollSession = useRef<string | null>(null);
  const virtualizer = useVirtualizer({
    count: messages.length,
    getScrollElement: () => scrollElementRef.current,
    estimateSize: (index) => (messages[index]?.role === 'user' ? 76 : 152),
    getItemKey: (index) => messages[index]?.messageId ?? index,
    overscan: 8,
    // 复用末端锚定统一处理流式行增长、异步布局和旧页前插，不再手动叠加高度差。
    anchorTo: 'end',
    followOnAppend: shouldStickToBottom.current,
    scrollEndThreshold: 2,
    // 行位置和占位高度交给库直接更新；可见范围不变时，分栏测高不重渲染消息树。
    directDomUpdates: true,
  });
  const onFileChangeLayout = useCallback(
    (element: HTMLElement) => {
      const row = element.closest<HTMLElement>('.chat-message-row');
      if (row) virtualizer.measureElement(row);
    },
    [virtualizer],
  );

  const pauseFollowing = useCallback(() => {
    const element = scrollElementRef.current;
    if (!element || element.scrollTop <= 0) return;
    shouldStickToBottom.current = false;
    returningToLatest.current = false;
    // 中断正在进行的回底平滑滚动；后续补偿仍由虚拟列表处理。
    virtualizer.scrollToOffset(element.scrollTop);
    setAwayFromBottom(true);
  }, [virtualizer]);

  const onScroll = useCallback(() => {
    const element = scrollElementRef.current;
    if (!element) return;
    const distanceToBottom = element.scrollHeight - element.clientHeight - element.scrollTop;
    const previous = lastScroll.current;
    const atBottom = distanceToBottom <= 2;
    if (atBottom) {
      shouldStickToBottom.current = true;
      returningToLatest.current = false;
      setHasNewContent(false);
    } else if (
      element.scrollTop < previous.top - 1 &&
      element.scrollHeight === previous.height &&
      element.clientHeight === previous.client
    ) {
      // 覆盖滚动条拖动和文本选择滚动；测高导致的位置补偿不视为主动上翻。
      shouldStickToBottom.current = false;
      returningToLatest.current = false;
      virtualizer.scrollToOffset(element.scrollTop);
    }
    setAwayFromBottom(!atBottom && !returningToLatest.current);
    lastScroll.current = {
      top: element.scrollTop,
      height: element.scrollHeight,
      client: element.clientHeight,
    };
    if (element.scrollTop < 96 && hasOlder && !isLoadingOlder && !loadOlderLocked.current) {
      loadOlderLocked.current = true;
      onLoadOlder();
    }
  }, [hasOlder, isLoadingOlder, onLoadOlder, virtualizer]);

  useEffect(() => {
    if (!isLoadingOlder) loadOlderLocked.current = false;
  }, [isLoadingOlder]);

  useLayoutEffect(() => {
    const element = scrollElementRef.current;
    if (!element) return;
    const sessionId = messages[0]?.sessionId ?? null;
    if (scrollSession.current !== sessionId) {
      scrollSession.current = sessionId;
      loadOlderLocked.current = false;
      shouldStickToBottom.current = true;
      returningToLatest.current = false;
      lastTail.current = null;
      setAwayFromBottom(false);
      setHasNewContent(false);
      if (messages.length > 0) virtualizer.scrollToEnd();
    }
    const tail = messages.at(-1) ?? null;
    // 流式投影每次替换尾消息；持久 revision 不会随每个文本片段增加。
    if (tail !== lastTail.current && !shouldStickToBottom.current) {
      setHasNewContent(true);
    }
    lastTail.current = tail;
  }, [messages, virtualizer]);

  useEffect(() => {
    const element = scrollElementRef.current;
    if (!element) return;
    // 输入框增高或窗口缩放改变视口时，保留之前的跟随意图。
    const observer = new ResizeObserver(() => {
      if (shouldStickToBottom.current && !returningToLatest.current && messageCount.current > 0)
        virtualizer.scrollToEnd();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [virtualizer]);

  const returnToLatest = () => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    shouldStickToBottom.current = true;
    returningToLatest.current = true;
    setAwayFromBottom(false);
    setHasNewContent(false);
    virtualizer.scrollToEnd({
      behavior: reducedMotion ? 'auto' : 'smooth',
    });
    // 瞬时回底后马上上翻可能合并为一个滚动事件，先记录实际底部作为方向基线。
    if (reducedMotion) onScroll();
    scrollElementRef.current?.focus({ preventScroll: true });
  };

  const virtualItems = virtualizer.getVirtualItems();
  const getVisibleMessages = useCallback(() => virtualizer.getVirtualItems(), [virtualizer]);
  const jumpToMessage = useCallback(
    (messageId: string) => {
      const index = messages.findIndex((message) => message.messageId === messageId);
      if (index < 0) return;
      shouldStickToBottom.current = false;
      returningToLatest.current = false;
      // 动态行高由现有虚拟列表测量并校正，不用估算整段对话的百分比位置。
      virtualizer.scrollToIndex(index, { align: 'start', behavior: 'auto' });
    },
    [messages, virtualizer],
  );
  const commandMatches = commandNavigation
    ? messages.flatMap((message) =>
        message.parts
          .filter(
            (part) => part.tool && commandExecutionId(part.tool) === commandNavigation.executionId,
          )
          .map((part) => ({ message, part })),
      )
    : [];
  const commandTarget =
    commandMatches.find(({ part }) => part.tool?.name === 'shell') ??
    (!hasOlder ? commandMatches[0] : undefined);
  useEffect(() => {
    if (
      !commandNavigation ||
      variant !== 'conversation' ||
      isLoading ||
      (messages.length && messages[0]?.sessionId !== commandNavigation.sessionId)
    )
      return;
    if (commandTarget) {
      if (navigatedCommand.current !== commandNavigation.requestId) {
        navigatedCommand.current = commandNavigation.requestId;
        jumpToMessage(commandTarget.message.messageId);
      }
    } else if (error || (!hasOlder && !isLoadingOlder)) commandNavigation.fail();
    else if (!isLoadingOlder && !loadOlderLocked.current) {
      loadOlderLocked.current = true;
      onLoadOlder();
    }
  }, [
    commandNavigation,
    commandTarget,
    variant,
    isLoading,
    messages,
    hasOlder,
    isLoadingOlder,
    error,
    onLoadOlder,
    jumpToMessage,
  ]);

  return (
    <section
      aria-busy={isLoading}
      aria-label={t(variant === 'subagent' ? 'subagents.report' : 'chat.conversation')}
      className="chat-conversation"
    >
      <ConversationTurnNavigator
        messages={messages}
        isRunning={isRunning}
        scrollElementRef={scrollElementRef}
        getVisibleMessages={getVisibleMessages}
        onJump={jumpToMessage}
      />
      <div
        className="chat-scroll"
        onScroll={onScroll}
        onWheel={(event) => {
          if (
            event.deltaY < 0 &&
            !event.ctrlKey &&
            !consumesUpwardScroll(event.target, event.currentTarget)
          )
            pauseFollowing();
        }}
        onKeyDown={(event) => {
          if (
            !event.altKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            ['ArrowUp', 'PageUp', 'Home', ...(event.shiftKey ? [' '] : [])].includes(event.key) &&
            !(
              event.target instanceof Element &&
              event.target.closest('input, textarea, button, a, [contenteditable="true"]')
            ) &&
            !consumesUpwardScroll(event.target, event.currentTarget)
          )
            pauseFollowing();
        }}
        tabIndex={0}
        ref={scrollElementRef}
      >
        <div className="chat-virtual-space" ref={virtualizer.containerRef}>
          {hasOlder && messages.length > 0 && virtualItems[0]?.index === 0 && (
            <div
              className="chat-load-older"
              style={{ transform: `translateY(${virtualItems[0]?.start ?? 0}px)` }}
            >
              <button
                disabled={isLoadingOlder}
                onClick={() => {
                  if (loadOlderLocked.current) return;
                  loadOlderLocked.current = true;
                  onLoadOlder();
                }}
                type="button"
              >
                {isLoadingOlder ? t('chat.messagesLoading') : t('chat.loadOlder')}
              </button>
            </div>
          )}
          {virtualItems.map((item) => {
            const message = messages[item.index];
            if (!message) return null;
            const isAssistant = message.role === 'assistant';
            const isStreaming = isAssistant && isRunning && message.status === 'partial';
            const isLocalCompaction =
              message.command?.command === 'compact' && !message.command.modelVisible;
            const compactionNotice =
              isAssistant && (message.contextCompaction || isLocalCompaction) ? (
                <ContextCompactionNotice
                  state={message.contextCompaction}
                  messageStatus={message.status}
                  result={message.content}
                />
              ) : null;
            const actions =
              message.source === 'command-notification' || message.command?.modelVisible === false
                ? null
                : completedMessageActions(message);
            return (
              <article
                aria-label={t(
                  variant === 'subagent'
                    ? isAssistant
                      ? 'subagents.report'
                      : 'subagents.assignment'
                    : isAssistant
                      ? 'chat.assistant'
                      : 'chat.you',
                )}
                className="chat-message-row"
                data-index={item.index}
                data-message-id={message.messageId}
                data-run-id={message.runId}
                data-role={
                  message.source === 'command-notification' ? 'notification' : message.role
                }
                key={item.key}
                ref={virtualizer.measureElement}
              >
                <div className="chat-message-body">
                  {message.source === 'command-notification' ? (
                    <div className="chat-tool-note" role="status">
                      后台任务已结束，模型正在处理结果
                    </div>
                  ) : isAssistant && message.command?.modelVisible === false ? (
                    (compactionNotice ?? (
                      <div className="conversation-command-result" role="status">
                        <ConversationCommandChip command={message.command.command} />
                        <span>{message.content}</span>
                      </div>
                    ))
                  ) : isAssistant ? (
                    <>
                      {compactionNotice}
                      <CommandNavigationContext.Provider
                        value={
                          commandTarget?.message.messageId === message.messageId &&
                          commandNavigation
                            ? {
                                ...commandNavigation,
                                messageId: message.messageId,
                                partId: commandTarget.part.partId,
                              }
                            : null
                        }
                      >
                        <AssistantMessage
                          onOpenFileReference={onOpenFileReference}
                          avatarUrl={assistantAvatarUrl}
                          key={message.messageId}
                          message={message}
                          isStreaming={isStreaming}
                          getToolResult={getToolResult}
                          reasoningPreferences={reasoningPreferences}
                          toolPreferences={toolPreferences.current}
                          processPreferences={processPreferences.current}
                        />
                      </CommandNavigationContext.Provider>
                      {isStreaming &&
                        message.contextCompaction?.status !== 'running' &&
                        !message.parts.some((part) => part.kind === 'tool' || part.text.trim()) && (
                          <div className="chat-assistant-content">
                            <span className="chat-thinking">
                              <span className="chat-thinking-dot" />
                              {t('chat.generating')}
                            </span>
                          </div>
                        )}
                      {message.status === 'interrupted' &&
                        !message.parts.some((part) => part.state === 'truncated') && (
                          <div className="chat-message-interrupted">
                            {message.modelRequest &&
                            ['failed', 'timeout', 'interrupted', 'cancelled'].includes(
                              message.modelRequest.state,
                            )
                              ? modelRequestLabel(message.modelRequest, t)
                              : t('chat.runInterrupted')}
                          </div>
                        )}
                      {message.modelRequest &&
                        (message.status === 'interrupted' || message.modelRequest.attempt > 1) && (
                          <button
                            type="button"
                            className="model-request-history"
                            onClick={() =>
                              onOpenRequestDetails({
                                sessionId: message.sessionId,
                                runId: message.runId,
                              })
                            }
                          >
                            {t('chat.modelRequest.details')}
                          </button>
                        )}
                    </>
                  ) : variant === 'subagent' ? (
                    <details className="subagent-assignment">
                      <summary>
                        <Bot aria-hidden="true" className="size-icon-sm" />
                        {t('subagents.assignment')}
                      </summary>
                      <div className="chat-message-bubble">{message.content}</div>
                    </details>
                  ) : (
                    <>
                      {messageNote?.(message)}
                      {message.command && (
                        <ConversationCommandChip command={message.command.command} />
                      )}
                      <div className="chat-message-user">
                        <Bubble align="end" variant="default">
                          <BubbleContent className="chat-message-bubble overflow-visible rounded-2xl">
                            <UserMessageContent
                              content={message.content}
                              {...(message.inputContext
                                ? { inputContext: message.inputContext }
                                : {})}
                            />
                            {message.attachments?.length ? (
                              <AttachmentList
                                attachments={message.attachments}
                                scopeFor={(attachment) => ({
                                  scope: 'message',
                                  sessionId: message.sessionId,
                                  messageId: message.messageId,
                                  attachmentId: attachment.attachmentId,
                                })}
                              />
                            ) : null}
                          </BubbleContent>
                        </Bubble>
                        <span aria-hidden="true" className="chat-message-avatar">
                          {userAvatarUrl ? (
                            <img alt="" draggable={false} src={userAvatarUrl} />
                          ) : (
                            <UserRound className="size-icon-md" strokeWidth={1.7} />
                          )}
                        </span>
                      </div>
                    </>
                  )}
                  {actions && (
                    <MessageActions
                      extraActions={[
                        ...(onAskSide && message.status === 'complete'
                          ? [
                              {
                                key: 'ask-side',
                                label: t('chat.sideChat.ask'),
                                Icon: MessageSquareQuote,
                                onClick: () => onAskSide(message),
                              },
                            ]
                          : []),
                        ...(onQuote && isAssistant && message.status === 'complete'
                          ? [
                              {
                                key: 'quote',
                                label: t('chat.sideChat.quote'),
                                Icon: TextQuote,
                                onClick: () => onQuote(message),
                              },
                            ]
                          : []),
                        ...(onBranch && isAssistant && message.status === 'complete'
                          ? [
                              {
                                key: 'branch',
                                label: t('chat.branch.action'),
                                Icon: GitBranch,
                                onClick: () => onBranch(message.messageId),
                              },
                            ]
                          : []),
                      ]}
                      allowSpeech={variant !== 'subagent'}
                      sessionId={message.sessionId}
                      messageId={message.messageId}
                      isUser={!isAssistant}
                      content={actions.content}
                      completedAt={actions.completedAt}
                    />
                  )}
                  {/* 改动卡片代表本轮最终结果，消息转为终态后才挂载；运行中可在审查面板看实时改动。 */}
                  {isAssistant &&
                    message.source !== 'command-notification' &&
                    message.status !== 'partial' && (
                      <FileChangeTurn
                        services={fileChangeServices}
                        message={message}
                        cache={fileChangeCache.current}
                        preferences={fileChangePreferences.current}
                        onOpen={onOpenChanges}
                        onLayout={onFileChangeLayout}
                      />
                    )}
                </div>
              </article>
            );
          })}
        </div>
      </div>
      {isLoading && messages.length === 0 && (
        <div aria-hidden="true" className="chat-message-skeleton">
          <div className="chat-message-body grid gap-8">
            <Skeleton className="h-10 w-2/5 justify-self-end rounded-xl" />
            <div className="grid w-4/5 gap-2.5">
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-11/12" />
              <Skeleton className="h-3 w-3/5" />
            </div>
          </div>
        </div>
      )}
      {awayFromBottom && messages.length > 0 && (
        <Button
          className="chat-scroll-latest"
          variant="secondary"
          size="sm"
          onClick={returnToLatest}
        >
          <ArrowDown aria-hidden="true" />
          {t(hasNewContent ? 'chat.newContentBelow' : 'chat.returnToLatest')}
        </Button>
      )}
      {error && (
        <div className="chat-error" role="alert">
          <CircleAlert aria-hidden="true" className="size-icon-sm" />
          <span>
            {t(
              error in chatErrorKeys
                ? chatErrorKeys[error as keyof typeof chatErrorKeys]
                : 'chat.requestFailed',
            )}
          </span>
          <button aria-label={t('chat.dismissError')} onClick={onClearError} type="button">
            ×
          </button>
        </div>
      )}
    </section>
  );
}

function MessageActions({
  allowSpeech,
  sessionId,
  messageId,
  isUser,
  content,
  completedAt,
  extraActions,
}: {
  extraActions: { key: string; label: string; Icon: LucideIcon; onClick: () => void }[];
  allowSpeech: boolean;
  sessionId: string;
  messageId: string;
  isUser: boolean;
  content: string;
  completedAt: number;
}) {
  const { t, i18n } = useTranslation('shell');
  const [copied, setCopied] = useState(false);
  const copyResetTimeout = useRef<number | null>(null);
  const date = new Date(completedAt);
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const time = new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
  const fullDateTime = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);

  useEffect(
    () => () => {
      if (copyResetTimeout.current !== null) window.clearTimeout(copyResetTimeout.current);
    },
    [],
  );

  const copyMessage = async () => {
    if (!content.trim()) return;
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      if (copyResetTimeout.current !== null) window.clearTimeout(copyResetTimeout.current);
      copyResetTimeout.current = window.setTimeout(() => setCopied(false), 1_500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className={`chat-message-actions${isUser ? ' chat-message-actions--user' : ''}`}>
      {!isUser && allowSpeech && (
        <SpeechButton sessionId={sessionId} messageId={messageId} text={content} />
      )}
      <button
        aria-label={t(copied ? 'chat.messageCopied' : 'chat.copyMessage')}
        className="chat-message-copy"
        disabled={!content.trim()}
        onClick={() => void copyMessage()}
        title={t(copied ? 'chat.messageCopied' : 'chat.copyMessage')}
        type="button"
      >
        {copied ? (
          <Check aria-hidden="true" className="size-icon-sm" />
        ) : (
          <Copy aria-hidden="true" className="size-icon-sm" />
        )}
      </button>
      {extraActions.map(({ key, label, Icon, onClick }) => (
        <button
          aria-label={label}
          className="chat-message-copy"
          key={key}
          onClick={onClick}
          title={label}
          type="button"
        >
          <Icon aria-hidden="true" className="size-icon-sm" />
        </button>
      ))}
      <time dateTime={date.toISOString()} title={fullDateTime}>
        {time}
      </time>
    </div>
  );
}
