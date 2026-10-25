import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Bot, Check, CircleAlert, Copy, UserRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ChatMessage, ChatApi } from '../../../../shared/contracts/chat';
import type { FileReference } from '../../../../shared/file-reference';
import { AssistantMessage } from './assistant-message';
import { preloadAssistantMarkdown } from './assistant-markdown';
import { completedMessageActions } from './message-events';
import { SpeechButton } from '../speech/speech-button';
import { ConversationTurnNavigator } from './conversation-turn-navigator';
import { modelRequestLabel, type RequestDetailsIdentity } from './model-request-feedback';
import { FileChangeTurn } from './file-change-turn';
import type { FileChangeCardApi, FileChangeCardCache } from './use-file-change-card';
import type { FileChangeDetailsIdentity } from './file-change-details';

interface MessageListProps {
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
  onLoadOlder: () => void;
  onClearError: () => void;
}

const chatErrorKeys = {
  'image-model-unsupported': 'chat.tools.errors.image-model-unsupported',
  'image-reference-missing': 'chat.tools.errors.image-reference-missing',
  'image-file-changed': 'chat.tools.errors.image-file-changed',
  'image-request-limit': 'chat.tools.errors.image-request-limit',
  'image-dimensions-exceeded': 'chat.tools.errors.image-dimensions-exceeded',
  'invalid-reasoning-selection': 'chat.errors.invalidReasoning',
  'workspace-invalid': 'chat.errors.workspaceInvalid',
  'sidebar-save-failed': 'chat.sidebarSaveFailed',
  'session-busy': 'chat.errors.sessionBusy',
  'tool-call-limit': 'chat.errors.toolLimit',
  'tool-unavailable': 'chat.errors.toolUnavailable',
  'tools-unavailable': 'chat.errors.toolUnavailable',
  'tool-input-too-large': 'chat.errors.toolInputTooLarge',
  'model-timeout': 'chat.errors.modelTimeout',
  'model-request-failed': 'chat.errors.modelRequestFailed',
  'conversation-storage-failed': 'chat.errors.storageFailed',
  'run-state-unconfirmed': 'chat.errors.runUnconfirmed',
  'model-output-too-large': 'chat.errors.outputTooLarge',
  'messages-load-failed': 'chat.errors.messagesLoadFailed',
  'chat-service-unavailable': 'chat.errors.serviceUnavailable',
} as const;

export function MessageList({
  fileChangeServices,
  onOpenChanges,
  onOpenFileReference,
  messages,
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
  onLoadOlder,
  onClearError,
}: MessageListProps) {
  const { t } = useTranslation('shell');
  useEffect(() => {
    // 欢迎页阶段预取代码；历史仍按会话分页读取，不提前载入消息。
    void preloadAssistantMarkdown().catch(() => {});
  }, []);
  const scrollElementRef = useRef<HTMLDivElement>(null);
  const shouldStickToBottom = useRef(true);
  const preservedScroll = useRef<{ messageId: string; scrollTop: number } | null>(null);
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
    // 行位置和占位高度交给库直接更新；可见范围不变时，分栏测高不重渲染消息树。
    directDomUpdates: true,
  });
  const onFileChangeLayout = useCallback(
    (element: HTMLElement) => {
      const row = element.closest<HTMLElement>('.chat-message-row');
      if (row) virtualizer.measureElement(row);
      // 卡片异步出现时仍遵守用户的贴底意图，阅读历史时不把视口拉回末尾。
      if (shouldStickToBottom.current && messageCount.current > 0)
        virtualizer.scrollToIndex(messageCount.current - 1, { align: 'end' });
    },
    [virtualizer],
  );

  const onScroll = useCallback(() => {
    const element = scrollElementRef.current;
    if (!element) return;
    const distanceToBottom = element.scrollHeight - element.clientHeight - element.scrollTop;
    shouldStickToBottom.current = distanceToBottom < 96;
    if (element.scrollTop < 96 && hasOlder && !isLoadingOlder && !loadOlderLocked.current) {
      loadOlderLocked.current = true;
      const first = messages[0];
      if (first)
        preservedScroll.current = { messageId: first.messageId, scrollTop: element.scrollTop };
      onLoadOlder();
    }
  }, [hasOlder, isLoadingOlder, messages, onLoadOlder]);

  useEffect(() => {
    if (!isLoadingOlder) loadOlderLocked.current = false;
  }, [isLoadingOlder]);

  useLayoutEffect(() => {
    const element = scrollElementRef.current;
    if (!element) return;
    const sessionId = messages[0]?.sessionId ?? null;
    if (scrollSession.current !== sessionId) {
      scrollSession.current = sessionId;
      preservedScroll.current = null;
      loadOlderLocked.current = false;
      shouldStickToBottom.current = true;
    }
    if (preservedScroll.current !== null) {
      const anchor = preservedScroll.current;
      const index = messages.findIndex((message) => message.messageId === anchor.messageId);
      if (index > 0) {
        const offset = virtualizer.getOffsetForIndex(index, 'start')?.[0] ?? 0;
        element.scrollTop = anchor.scrollTop + offset;
        preservedScroll.current = null;
      } else if (!isLoadingOlder) preservedScroll.current = null;
    } else if (shouldStickToBottom.current && messages.length > 0) {
      virtualizer.scrollToIndex(messages.length - 1, { align: 'end' });
    }
  }, [isLoadingOlder, messages, virtualizer]);

  const virtualItems = virtualizer.getVirtualItems();
  const getVisibleMessages = useCallback(() => virtualizer.getVirtualItems(), [virtualizer]);
  const jumpToMessage = useCallback(
    (messageId: string) => {
      const index = messages.findIndex((message) => message.messageId === messageId);
      if (index < 0) return;
      shouldStickToBottom.current = false;
      preservedScroll.current = null;
      // 动态行高由现有虚拟列表测量并校正，不用估算整段对话的百分比位置。
      virtualizer.scrollToIndex(index, { align: 'start', behavior: 'auto' });
    },
    [messages, virtualizer],
  );

  return (
    <section
      aria-busy={isLoading}
      aria-label={t('chat.conversation')}
      className="chat-conversation"
    >
      <ConversationTurnNavigator
        messages={messages}
        isRunning={isRunning}
        scrollElementRef={scrollElementRef}
        getVisibleMessages={getVisibleMessages}
        onJump={jumpToMessage}
      />
      <div className="chat-scroll" onScroll={onScroll} ref={scrollElementRef}>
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
                  const first = messages[0];
                  if (first)
                    preservedScroll.current = {
                      messageId: first.messageId,
                      scrollTop: scrollElementRef.current?.scrollTop ?? 0,
                    };
                  onLoadOlder();
                }}
                type="button"
              >
                {isLoadingOlder ? t('chat.messagesLoading') : t('chat.loadOlder')}
              </button>
            </div>
          )}
          {isLoading && messages.length === 0 ? null : messages.length === 0 ? (
            <div className="chat-empty">
              <span aria-hidden="true" className="chat-empty-mark">
                <Bot className="size-icon-lg" strokeWidth={1.5} />
              </span>
              <h1>{t('chat.emptyTitle')}</h1>
              <p>{t('chat.emptyDescription')}</p>
            </div>
          ) : (
            virtualItems.map((item) => {
              const message = messages[item.index];
              if (!message) return null;
              const isAssistant = message.role === 'assistant';
              const isStreaming = isAssistant && isRunning && message.status === 'partial';
              const actions =
                message.source === 'command-notification' ? null : completedMessageActions(message);
              return (
                <article
                  aria-label={isAssistant ? t('chat.assistant') : t('chat.you')}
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
                    ) : isAssistant ? (
                      <>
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
                        {isStreaming &&
                          !message.parts.some(
                            (part) => part.kind === 'tool' || part.text.trim(),
                          ) && (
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
                          (message.status === 'interrupted' ||
                            message.modelRequest.attempt > 1) && (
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
                    ) : (
                      <div className="chat-message-user">
                        <div className="chat-message-bubble">{message.content}</div>
                        <span aria-hidden="true" className="chat-message-avatar">
                          {userAvatarUrl ? (
                            <img alt="" draggable={false} src={userAvatarUrl} />
                          ) : (
                            <UserRound className="size-icon-md" strokeWidth={1.7} />
                          )}
                        </span>
                      </div>
                    )}
                    {actions && (
                      <MessageActions
                        sessionId={message.sessionId}
                        messageId={message.messageId}
                        isUser={!isAssistant}
                        content={actions.content}
                        completedAt={actions.completedAt}
                      />
                    )}
                    {isAssistant && message.source !== 'command-notification' && (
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
            })
          )}
        </div>
      </div>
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
  sessionId,
  messageId,
  isUser,
  content,
  completedAt,
}: {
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
      {!isUser && <SpeechButton sessionId={sessionId} messageId={messageId} text={content} />}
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
      <time dateTime={date.toISOString()} title={fullDateTime}>
        {time}
      </time>
    </div>
  );
}
