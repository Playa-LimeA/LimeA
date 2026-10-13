import { useCallback, useEffect, useRef, useState } from 'react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type {
  ChatMessage,
  ChatMessageCursor,
  ChatModelOption,
  ChatSession,
  ModelServiceVendor,
  ModelSettingsView,
} from '../../../../shared/contracts/chat';
import { ConversationViewSubscription } from './message-events';

const MESSAGE_PAGE_SIZE = 32;

export function useChatWorkspace(services: DesktopApi) {
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [modelOptions, setModelOptions] = useState<ChatModelOption[]>([]);
  const [modelServices, setModelServices] = useState<ModelServiceVendor[]>([]);
  const [modelSettings, setModelSettings] = useState<ModelSettingsView>({
    configured: false,
    offeringId: null,
    baseURL: null,
    settings: {},
    activeProfileId: null,
    profiles: [],
  });
  const [olderCursor, setOlderCursor] = useState<ChatMessageCursor | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMessages, setIsLoadingMessages] = useState(false);
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);
  const [isChoosingWorkspace, setIsChoosingWorkspace] = useState(false);
  const choosingWorkspace = useRef(false);
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [runningBySession, setRunningBySession] = useState<Record<string, string>>({});
  const activeSessionRef = useRef<string | null>(null);
  const subscriptionRef = useRef<ConversationViewSubscription | null>(null);
  const generation = useRef(0);
  const mounted = useRef(true);
  const sending = useRef(false);
  const olderRequest = useRef<ConversationViewSubscription | null>(null);
  const [reasoningPreferences] = useState(() => new Map<string, boolean>());
  const recoverRef = useRef<(sessionId: string) => Promise<void>>(async () => {});

  const refreshSessions = useCallback(async () => {
    const page = await services.listSessions({ limit: 100 });
    if (mounted.current) setSessions(page.items);
  }, [services]);

  const setRunning = useCallback((sessionId: string, runId: string | null) => {
    setRunningBySession((previous) => {
      const next = { ...previous };
      if (runId) next[sessionId] = runId;
      else delete next[sessionId];
      return next;
    });
  }, []);

  const closeSubscription = useCallback(() => {
    generation.current += 1;
    const previous = subscriptionRef.current;
    subscriptionRef.current = null;
    olderRequest.current = null;
    if (mounted.current) setIsLoadingOlder(false);
    if (previous) {
      previous.close();
      void services.closeConversation(previous.subscriptionId).catch(() => {});
    }
  }, [services]);

  const openSession = useCallback(
    async (sessionId: string, clear: boolean) => {
      closeSubscription();
      const currentGeneration = generation.current;
      activeSessionRef.current = sessionId;
      setActiveSessionId(sessionId);
      setIsLoadingMessages(true);
      setOlderCursor(null);
      if (clear) setMessages([]);
      const subscriptionId = crypto.randomUUID();
      const isCurrent = (): boolean =>
        mounted.current &&
        generation.current === currentGeneration &&
        activeSessionRef.current === sessionId;
      const subscription = new ConversationViewSubscription(sessionId, subscriptionId, {
        onSnapshot(snapshot, currentMessages) {
          if (!isCurrent()) return;
          setMessages(currentMessages);
          setOlderCursor(snapshot.messages.nextCursor);
          setRunning(sessionId, snapshot.activeRun?.runId ?? null);
          if (snapshot.errorCode)
            setError(
              snapshot.errorCode === 'conversation-storage-failed'
                ? 'run-state-unconfirmed'
                : snapshot.errorCode,
            );
          setIsLoadingMessages(false);
        },
        onChange(currentMessages, frame) {
          if (!isCurrent()) return;
          setMessages(currentMessages);
          if (frame.status !== 'partial') {
            setRunning(sessionId, null);
            if (frame.errorCode)
              setError(
                frame.errorCode === 'conversation-storage-failed'
                  ? 'run-state-unconfirmed'
                  : frame.errorCode,
              );
            void refreshSessions().catch(() => {});
          }
        },
        onInvalidate(code) {
          if (!isCurrent()) return;
          if (code === 'messages-load-failed') {
            subscriptionRef.current = null;
            void services.closeConversation(subscriptionId).catch(() => {});
            setIsLoadingMessages(false);
            setError(code);
            return;
          }
          // 恢复仅重开展示订阅，绝不开始或重放模型运行。
          void recoverRef.current(sessionId);
        },
      });
      subscriptionRef.current = subscription;
      await subscription.load(
        services.openConversation({
          sessionId,
          subscriptionId,
          limit: MESSAGE_PAGE_SIZE,
        }),
      );
      if (!isCurrent()) {
        subscription.close();
        // close 可能先于迟到的 open 回复；再次关闭清理刚登记的订阅。
        void services.closeConversation(subscriptionId).catch(() => {});
      }
    },
    [closeSubscription, refreshSessions, services, setRunning],
  );
  useEffect(() => {
    recoverRef.current = (sessionId) => openSession(sessionId, false);
  }, [openSession]);

  useEffect(() => {
    mounted.current = true;
    let disposed = false;
    let loading = false;
    const loadWorkspace = (): void => {
      if (disposed || loading) return;
      loading = true;
      void Promise.all([
        services.listSessions({ limit: 100 }),
        services.listChatModels(),
        services.getModelSettings(),
        services.listModelServices(),
      ])
        .then(([sessionPage, options, settings, catalog]) => {
          if (disposed) return;
          setSessions(sessionPage.items);
          setModelOptions(options);
          setModelSettings(settings);
          setModelServices(catalog);
          setIsLoading(false);
        })
        .catch(() => {
          if (!disposed) {
            setError('chat-service-unavailable');
            setIsLoading(false);
          }
        })
        .finally(() => {
          loading = false;
        });
    };
    const onStartupState = (state: Awaited<ReturnType<DesktopApi['getStartupState']>>): void => {
      if (state.phase === 'shell-ready') loadWorkspace();
      else if (state.phase === 'failed' || state.phase === 'quitting') {
        setError('chat-service-unavailable');
        setIsLoading(false);
        closeSubscription();
      }
    };
    // 先装事件监听，再通过 openConversation 原子获取订阅与快照。
    const unsubscribeChat = services.onChatEvent((event) => {
      if (event.type === 'message-stream') subscriptionRef.current?.receive(event);
    });
    const unsubscribeStartup = services.onStartupStateChanged(onStartupState);
    void services
      .getStartupState()
      .then(onStartupState)
      .catch(() => {
        if (!disposed) {
          setError('chat-service-unavailable');
          setIsLoading(false);
        }
      });
    return () => {
      disposed = true;
      mounted.current = false;
      closeSubscription();
      unsubscribeChat();
      unsubscribeStartup();
    };
  }, [closeSubscription, services]);

  const selectSession = useCallback(
    async (sessionId: string) => {
      if (activeSessionRef.current === sessionId && subscriptionRef.current) return;
      setError(null);
      await openSession(sessionId, true);
    },
    [openSession],
  );

  const startNewSession = useCallback(() => {
    closeSubscription();
    activeSessionRef.current = null;
    setActiveSessionId(null);
    setMessages([]);
    setOlderCursor(null);
    setIsLoadingMessages(false);
    setError(null);
  }, [closeSubscription]);

  const chooseWorkspace = useCallback(async () => {
    const target = activeSessionRef.current;
    if (choosingWorkspace.current || sending.current || (target && runningBySession[target]))
      return;
    choosingWorkspace.current = true;
    setIsChoosingWorkspace(true);
    const captured = generation.current;
    try {
      const session = await services.chooseWorkspace(target);
      if (!session || !mounted.current) return;
      setSessions((previous) => [
        session,
        ...previous.filter((item) => item.sessionId !== session.sessionId),
      ]);
      if (generation.current === captured && !target) await openSession(session.sessionId, true);
    } catch (cause) {
      if (mounted.current && generation.current === captured)
        setError(
          cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string'
            ? cause.code
            : 'workspace-invalid',
        );
    } finally {
      choosingWorkspace.current = false;
      if (mounted.current) setIsChoosingWorkspace(false);
    }
  }, [services, openSession, runningBySession]);

  const loadOlderMessages = useCallback(async () => {
    const subscription = subscriptionRef.current;
    if (!subscription || !olderCursor || olderRequest.current) return;
    olderRequest.current = subscription;
    setIsLoadingOlder(true);
    try {
      const page = await services.listMessages({
        sessionId: subscription.sessionId,
        limit: MESSAGE_PAGE_SIZE,
        before: olderCursor,
      });
      if (subscriptionRef.current !== subscription) return;
      const next = subscription.prepend(page.items);
      if (next) setMessages(next);
      setOlderCursor(page.nextCursor);
    } catch {
      if (subscriptionRef.current === subscription) setError('messages-load-failed');
    } finally {
      if (olderRequest.current === subscription) {
        olderRequest.current = null;
        if (mounted.current) setIsLoadingOlder(false);
      }
    }
  }, [olderCursor, services]);

  const sendMessage = useCallback(
    async (content: string, reasoningLevel?: string) => {
      const text = content.trim();
      const targetSession = activeSessionRef.current;
      if (
        !text ||
        choosingWorkspace.current ||
        sending.current ||
        (targetSession && runningBySession[targetSession])
      )
        return false;
      sending.current = true;
      setIsSending(true);
      setError(null);
      closeSubscription();
      const requestGeneration = generation.current;
      try {
        const result = await services.startRun({
          sessionId: targetSession,
          requestKey: crypto.randomUUID(),
          content: text,
          ...(reasoningLevel === undefined ? {} : { reasoningLevel }),
        });
        if (!mounted.current) return true;
        setSessions((previous) => [
          result.session,
          ...previous.filter((session) => session.sessionId !== result.session.sessionId),
        ]);
        setRunning(
          result.session.sessionId,
          result.run.status === 'running' ? result.run.runId : null,
        );
        // 用户可能在请求期间切换会话；迟到回复不把界面拉回旧会话。
        if (generation.current !== requestGeneration) return true;
        setMessages((previous) => [
          ...previous.filter((message) => message.sessionId === result.session.sessionId),
          result.inputMessage,
          result.outputMessage,
        ]);
        await openSession(result.session.sessionId, false);
        return true;
      } catch (cause) {
        if (mounted.current && generation.current === requestGeneration) {
          const code =
            cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string'
              ? cause.code
              : cause instanceof Error
                ? cause.message
                : 'chat-request-failed';
          setError(code);
          if (targetSession) await openSession(targetSession, false);
        }
        return false;
      } finally {
        sending.current = false;
        if (mounted.current) setIsSending(false);
      }
    },
    [closeSubscription, openSession, runningBySession, services, setRunning],
  );

  const stopRun = useCallback(async () => {
    if (!activeSessionId) return;
    const runId = runningBySession[activeSessionId];
    if (!runId) return;
    try {
      await services.cancelRun(runId);
    } catch {
      setError('run-stop-failed');
    }
  }, [activeSessionId, runningBySession, services]);

  const updateModelSettings = useCallback(
    (value: ModelSettingsView) => setModelSettings(value),
    [],
  );

  return {
    sessions,
    activeSessionId,
    activeSession: sessions.find((session) => session.sessionId === activeSessionId) ?? null,
    messages,
    reasoningPreferences,
    modelOptions,
    modelServices,
    modelSettings,
    olderCursor,
    isLoading,
    isLoadingMessages,
    isLoadingOlder,
    isSending,
    isChoosingWorkspace,
    chooseWorkspace,
    isRunning: activeSessionId ? Boolean(runningBySession[activeSessionId]) : false,
    activeRunId: activeSessionId ? (runningBySession[activeSessionId] ?? null) : null,
    error,
    clearError: () => setError(null),
    selectSession,
    startNewSession,
    loadOlderMessages,
    sendMessage,
    stopRun,
    updateModelSettings,
  };
}
