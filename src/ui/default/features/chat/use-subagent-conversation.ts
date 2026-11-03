import { useCallback, useEffect, useRef, useState } from 'react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { ChatMessage, ChatMessageCursor } from '../../../../shared/contracts/chat';
import { ConversationViewSubscription } from './message-events';
import { restoreAgentHistory } from './subagent-history';

/** 复用主会话的快照与增量协议；卸载只释放展示订阅，绝不停止或重放运行。 */
export function useSubagentConversation(
  services: DesktopApi,
  sessionId: string | null,
  active: boolean,
  runId: string | null,
) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [cursor, setCursor] = useState<ChatMessageCursor | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const subscriptionRef = useRef<ConversationViewSubscription | null>(null);
  const olderRequest = useRef<ConversationViewSubscription | null>(null);
  const retained = useRef<{ messages: ChatMessage[]; cursor: ChatMessageCursor | null }>({
    messages: [],
    cursor: null,
  });
  const retry = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    if (!sessionId || !active) return;
    let disposed = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const subscriptionId = crypto.randomUUID();
    const subscription = new ConversationViewSubscription(sessionId, subscriptionId, {
      onSnapshot(snapshot, items) {
        if (disposed) return;
        retained.current = { messages: items, cursor: snapshot.messages.nextCursor };
        setMessages(items);
        setCursor(snapshot.messages.nextCursor);
        setRunning(Boolean(snapshot.activeRun));
        setError(snapshot.errorCode ?? null);
        setLoading(false);
      },
      onChange(items, frame) {
        if (disposed) return;
        retained.current.messages = items;
        setMessages(items);
        setRunning(frame.status === 'partial');
        if (frame.errorCode) setError(frame.errorCode);
      },
      onInvalidate(code) {
        if (disposed) return;
        setLoading(false);
        setError(code);
        void services.closeConversation(subscriptionId).catch(() => {});
        if (code !== 'messages-load-failed') retryTimer = setTimeout(retry, 1000);
      },
    });
    subscriptionRef.current = subscription;
    setLoading(true);
    setLoadingOlder(false);
    const off = services.onChatEvent((event) => {
      if (event.type === 'message-stream') subscription.receive(event);
    });
    const load = async () => {
      const snapshot = await services.openConversation({
        sessionId,
        subscriptionId,
        conversationMode: 'work',
        limit: 30,
      });
      if (disposed) {
        await services.closeConversation(subscriptionId).catch(() => {});
        return snapshot;
      }
      // 收起期间可能积累多轮追加任务，补齐缺页后才交给共享投影器处理缓冲增量。
      const previous = retained.current;
      snapshot.messages = await restoreAgentHistory(
        snapshot.messages,
        { items: previous.messages, nextCursor: previous.cursor },
        (before) => services.listMessages({ sessionId, before, limit: 30 }),
        () => !disposed,
      );
      return snapshot;
    };
    void subscription.load(load());
    return () => {
      disposed = true;
      clearTimeout(retryTimer);
      off();
      subscription.close();
      if (subscriptionRef.current === subscription) subscriptionRef.current = null;
      olderRequest.current = null;
      void services.closeConversation(subscriptionId).catch(() => {});
    };
  }, [services, sessionId, active, runId, revision, retry]);

  const loadOlder = useCallback(async () => {
    const subscription = subscriptionRef.current;
    if (!subscription || !cursor || olderRequest.current) return;
    olderRequest.current = subscription;
    setLoadingOlder(true);
    try {
      const page = await services.listMessages({
        sessionId: subscription.sessionId,
        before: cursor,
        limit: 30,
      });
      if (subscriptionRef.current !== subscription) return;
      const items = subscription.prepend(page.items);
      if (items) {
        retained.current = { messages: items, cursor: page.nextCursor };
        setMessages(items);
        setCursor(page.nextCursor);
        setError(null);
      }
    } catch {
      if (subscriptionRef.current === subscription) setError('messages-load-failed');
    } finally {
      if (olderRequest.current === subscription) {
        olderRequest.current = null;
        setLoadingOlder(false);
      }
    }
  }, [services, cursor]);
  return {
    messages,
    loading,
    loadingOlder,
    running,
    error,
    hasOlder: Boolean(cursor),
    loadOlder,
    retry,
    clearError: () => setError(null),
  };
}
