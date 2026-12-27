import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUp, CircleAlert, MessageSquareQuote, RefreshCw, Square, X } from 'lucide-react';
import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { ChatMessage, ChatSideChat } from '../../../../shared/contracts/chat';
import type { ActiveConversationMode } from '../../../../shared/conversation-modes';
import { Button } from '../../components/ui/button';
import { Textarea } from '../../components/ui/textarea';
import { MessageList } from './message-list';
import { useSessionConversation } from './use-session-conversation';
import './side-chat.css';

/** 在主聊某条消息上发起的侧聊追问；面板据此显示选中消息，发送时带上它。 */
export interface SideChatFocus {
  messageId: string;
  excerpt: string;
  commandRequestKey?: string;
}

const excerptOf = (text: string) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > 60 ? `${line.slice(0, 60)}…` : line;
};

/**
 * 右栏“侧边对话”：围绕当前主会话追问的独立会话。面板随主会话重建，不会串入其他会话的记录；
 * 收起或切走标签只释放展示订阅，侧聊运行继续，停止只取消侧聊自己的运行。
 */
export function SideChatPanel({
  services,
  parentSessionId,
  conversationMode,
  active,
  focus,
  refreshRequest,
  onClearFocus,
  onInsertDraftText,
}: {
  services: DesktopApi;
  parentSessionId: string | null;
  conversationMode: ActiveConversationMode;
  active: boolean;
  focus: SideChatFocus | null;
  refreshRequest?: string | undefined;
  onClearFocus: () => void;
  onInsertDraftText?: ((text: string, sessionId: string) => boolean) | undefined;
}) {
  const { t } = useTranslation('shell');
  const [sideChat, setSideChat] = useState<ChatSideChat | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState(false);
  const [notice, setNotice] = useState<'quoted' | 'quoteFailed' | null>(null);
  const [revision, setRevision] = useState(0);
  // 发送失败后原样重试沿用同一请求键，后台按会话与请求键去重，不会重复提问。
  const pendingSend = useRef<{ key: string; text: string; focus: string | null } | null>(null);
  const reasoningPreferences = useRef(new Map<string, boolean>());
  const textarea = useRef<HTMLTextAreaElement>(null);
  const currentFocus = useRef(focus);
  currentFocus.current = focus;

  useEffect(() => {
    if (!parentSessionId || !active) return;
    let disposed = false;
    services
      .getSideChat(parentSessionId)
      .then((value) => {
        if (disposed) return;
        setSideChat(value);
        setLoadError(false);
      })
      .catch(() => {
        if (!disposed) setLoadError(true);
      });
    return () => {
      disposed = true;
    };
  }, [services, parentSessionId, active, revision, focus, refreshRequest]);

  const sideSessionId = sideChat?.sideSessionId ?? null;
  const conversation = useSessionConversation(services, sideSessionId, active, {
    conversationMode,
  });
  const running = conversation.running;
  const activeRunId = running
    ? (conversation.messages.findLast(
        (message) => message.role === 'assistant' && message.status === 'partial',
      )?.runId ?? null)
    : null;
  // 每轮的引用范围在运行准入时记下；新一轮出现时重读，标注其所关于的主聊消息。
  const latestRunId = conversation.messages.at(-1)?.runId;
  const refreshedRun = useRef<string | null>(null);
  useEffect(() => {
    if (
      !latestRunId ||
      !sideChat ||
      refreshedRun.current === latestRunId ||
      sideChat.turns.some((turn) => turn.runId === latestRunId)
    )
      return;
    refreshedRun.current = latestRunId;
    setRevision((value) => value + 1);
  }, [latestRunId, sideChat]);

  useEffect(() => {
    if (focus && active) textarea.current?.focus();
  }, [focus, active]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 2_000);
    return () => clearTimeout(timer);
  }, [notice]);

  const send = useCallback(async () => {
    const content = text.trim();
    if (!parentSessionId || sending || running || !content) return;
    const focusId = focus?.messageId ?? null;
    if (pendingSend.current?.text !== content || pendingSend.current.focus !== focusId)
      pendingSend.current = { key: crypto.randomUUID(), text: content, focus: focusId };
    setSending(true);
    setSendError(false);
    try {
      const result = await services.startSideChatRun({
        parentSessionId,
        requestKey: pendingSend.current.key,
        content,
        ...(focusId ? { focusMessageId: focusId } : {}),
      });
      pendingSend.current = null;
      setText('');
      if (currentFocus.current === focus) onClearFocus();
      if (!sideChat)
        setSideChat({
          parentSessionId,
          sideSessionId: result.session.sessionId,
          createdAt: result.session.createdAt,
          turns: [],
        });
      setRevision((value) => value + 1);
    } catch {
      setSendError(true);
    } finally {
      setSending(false);
    }
  }, [text, parentSessionId, sending, running, focus, services, onClearFocus, sideChat]);

  const quote = useCallback(
    (message: ChatMessage) => {
      if (!parentSessionId || !onInsertDraftText) return;
      setNotice(onInsertDraftText(message.content, parentSessionId) ? 'quoted' : 'quoteFailed');
    },
    [parentSessionId, onInsertDraftText],
  );
  const turnNote = useCallback(
    (message: ChatMessage) => {
      const turn = sideChat?.turns.find((entry) => entry.runId === message.runId);
      return turn?.focusExcerpt ? (
        <p className="side-chat-turn-focus">
          <ScrapbookIcon
            name="side-chat"
            fallback={MessageSquareQuote}
            aria-hidden="true"
            className="size-icon-sm"
          />
          {t('chat.sideChat.turnFocus', { excerpt: excerptOf(turn.focusExcerpt) })}
        </p>
      ) : null;
    },
    [sideChat, t],
  );

  if (!parentSessionId)
    return (
      <div className="side-chat side-chat--empty">
        <p>{t('chat.sideChat.unavailable')}</p>
      </div>
    );
  return (
    <section aria-label={t('chat.sideChat.label')} className="side-chat">
      {loadError && (
        <div className="side-chat-feedback" role="alert">
          <CircleAlert aria-hidden="true" className="size-icon-sm" />
          <span>{t('chat.sideChat.loadFailed')}</span>
          <Button size="sm" variant="ghost" onClick={() => setRevision((value) => value + 1)}>
            <ScrapbookIcon name="retry-reply" fallback={RefreshCw} />
            {t('files.retry')}
          </Button>
        </div>
      )}
      {sideSessionId ? (
        <MessageList
          messages={conversation.messages}
          fileChangeServices={services}
          onOpenChanges={() => {}}
          onOpenRequestDetails={() => {}}
          getToolResult={services.getToolResult}
          reasoningPreferences={reasoningPreferences.current}
          userAvatarUrl={null}
          assistantAvatarUrl={null}
          isLoading={conversation.loading}
          isLoadingOlder={conversation.loadingOlder}
          hasOlder={conversation.hasOlder}
          isRunning={active && running}
          error={conversation.error}
          onLoadOlder={() => void conversation.loadOlder()}
          onClearError={conversation.clearError}
          messageNote={turnNote}
          {...(onInsertDraftText ? { onQuote: quote } : {})}
        />
      ) : (
        <p className="side-chat-intro">{t('chat.sideChat.empty')}</p>
      )}
      {conversation.error && sideSessionId && (
        <Button className="side-chat-retry" variant="ghost" size="sm" onClick={conversation.retry}>
          <ScrapbookIcon name="retry-reply" fallback={RefreshCw} />
          {t('subagents.reconnect')}
        </Button>
      )}
      <form
        className="side-chat-composer"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        {focus && (
          <div className="side-chat-focus">
            <ScrapbookIcon
              name="side-chat"
              fallback={MessageSquareQuote}
              aria-hidden="true"
              className="size-icon-sm"
            />
            <span>{t('chat.sideChat.focus', { excerpt: focus.excerpt })}</span>
            <button
              type="button"
              aria-label={t('chat.sideChat.clearFocus')}
              title={t('chat.sideChat.clearFocus')}
              onClick={onClearFocus}
            >
              <X aria-hidden="true" className="size-icon-sm" />
            </button>
          </div>
        )}
        <div className="side-chat-input">
          <Textarea
            ref={textarea}
            aria-label={t('chat.sideChat.placeholder')}
            placeholder={t('chat.sideChat.placeholder')}
            value={text}
            maxLength={16000}
            disabled={sending}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing &&
                event.nativeEvent.keyCode !== 229
              ) {
                event.preventDefault();
                void send();
              }
            }}
          />
          {running && activeRunId ? (
            <Button
              type="button"
              size="icon-sm"
              variant="secondary"
              aria-label={t('chat.sideChat.stop')}
              title={t('chat.sideChat.stop')}
              onClick={() => void services.cancelRun(activeRunId).catch(() => {})}
            >
              <ScrapbookIcon name="stop-reply" fallback={Square} />
            </Button>
          ) : (
            <Button
              type="submit"
              size="icon-sm"
              disabled={sending || !text.trim()}
              aria-label={t('chat.sideChat.send')}
              title={t('chat.sideChat.send')}
            >
              <ScrapbookIcon name="send-message" fallback={ArrowUp} />
            </Button>
          )}
        </div>
        {sendError && (
          <p className="side-chat-feedback" role="alert">
            {t('chat.sideChat.failed')}
          </p>
        )}
        {notice && (
          <p className="side-chat-feedback" role="status">
            {t(`chat.sideChat.${notice}`)}
          </p>
        )}
      </form>
    </section>
  );
}

export { excerptOf as sideChatExcerpt };
