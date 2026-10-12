import { useCallback, useEffect, useRef, useState } from 'react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type {
  ChatEvent,
  ChatMessage,
  ChatMessageCursor,
  ChatModelOption,
  ChatSession,
  ModelServiceVendor,
  ModelSettingsView,
} from '../../../../shared/contracts/chat';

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
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [runningBySession, setRunningBySession] = useState<Record<string, string>>({});
  const activeSessionRef = useRef(activeSessionId);
  const messageCache = useRef(new Map<string, ChatMessage[]>());
  const cursorCache = useRef(new Map<string, ChatMessageCursor | null>());
  const pendingEvents = useRef(new Map<string, ChatEvent[]>());
  activeSessionRef.current = activeSessionId;

  const refreshSessions = useCallback(async () => {
    const page = await services.listSessions({ limit: 100 });
    setSessions(page.items);
  }, [services]);

  const setRunning = useCallback((sessionId: string, runId: string | null) => {
    setRunningBySession((previous) => {
      const next = { ...previous };
      if (runId) next[sessionId] = runId;
      else delete next[sessionId];
      return next;
    });
  }, []);

  const applyKnownEvent = useCallback((event: ChatEvent, current: ChatMessage[]): ChatMessage[] => {
    if (event.type === 'output-delta') {
      return current.map((message) =>
        message.messageId === event.messageId
          ? {
              ...message,
              content: message.content + event.delta,
              preview: (message.content + event.delta).slice(0, 160),
              contentLength: message.contentLength + event.delta.length,
              updatedAt: Date.now(),
              status: 'partial',
            }
          : message,
      );
    }
    return current.map((message) =>
      message.messageId === event.messageId
        ? {
            ...message,
            status: event.status === 'completed' ? 'complete' : 'interrupted',
            updatedAt: Date.now(),
          }
        : message,
    );
  }, []);

  const applyEvent = useCallback(
    (event: ChatEvent): void => {
      if (event.type === 'run-finished') {
        setRunning(event.sessionId, null);
        if (event.status === 'failed') setError('model-response-failed');
        void refreshSessions().catch(() => {});
      }
      const current = messageCache.current.get(event.sessionId);
      if (!current?.some((message) => message.messageId === event.messageId)) {
        const pending = pendingEvents.current.get(event.messageId) ?? [];
        pending.push(event);
        pendingEvents.current.set(event.messageId, pending);
        return;
      }
      const next = applyKnownEvent(event, current);
      messageCache.current.set(event.sessionId, next);
      if (activeSessionRef.current === event.sessionId) setMessages(next);
    },
    [applyKnownEvent, refreshSessions, setRunning],
  );

  const drainPending = useCallback(
    (sessionId: string, initial: ChatMessage[]): ChatMessage[] => {
      let next = initial;
      for (const message of initial) {
        const pending = pendingEvents.current.get(message.messageId);
        if (!pending) continue;
        for (const event of pending) next = applyKnownEvent(event, next);
        pendingEvents.current.delete(message.messageId);
      }
      messageCache.current.set(sessionId, next);
      return next;
    },
    [applyKnownEvent],
  );

  useEffect(() => {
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
          if (disposed) return;
          setError('chat-service-unavailable');
          setIsLoading(false);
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
      }
    };
    const unsubscribeChat = services.onChatEvent(applyEvent);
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
      unsubscribeChat();
      unsubscribeStartup();
    };
  }, [applyEvent, services]);

  const selectSession = useCallback(
    async (sessionId: string) => {
      if (activeSessionRef.current === sessionId) return;
      setActiveSessionId(sessionId);
      setError(null);
      const cached = messageCache.current.get(sessionId);
      if (cached) {
        setMessages(cached);
        setOlderCursor(cursorCache.current.get(sessionId) ?? null);
        return;
      }
      setIsLoadingMessages(true);
      setMessages([]);
      try {
        const page = await services.listMessages({ sessionId, limit: MESSAGE_PAGE_SIZE });
        if (activeSessionRef.current !== sessionId) return;
        const loaded = drainPending(sessionId, page.items);
        setMessages(loaded);
        setOlderCursor(page.nextCursor);
        cursorCache.current.set(sessionId, page.nextCursor);
      } catch {
        if (activeSessionRef.current === sessionId) setError('messages-load-failed');
      } finally {
        if (activeSessionRef.current === sessionId) setIsLoadingMessages(false);
      }
    },
    [drainPending, services],
  );

  const startNewSession = useCallback(() => {
    setActiveSessionId(null);
    setMessages([]);
    setOlderCursor(null);
    setError(null);
  }, []);

  const loadOlderMessages = useCallback(async () => {
    if (!activeSessionId || !olderCursor || isLoadingOlder) return;
    const sessionId = activeSessionId;
    setIsLoadingOlder(true);
    try {
      const page = await services.listMessages({
        sessionId,
        limit: MESSAGE_PAGE_SIZE,
        before: olderCursor,
      });
      const current = messageCache.current.get(sessionId) ?? [];
      const known = new Set(current.map((message) => message.messageId));
      const older = page.items.filter((message) => !known.has(message.messageId));
      const next = drainPending(sessionId, [...older, ...current]);
      cursorCache.current.set(sessionId, page.nextCursor);
      if (activeSessionRef.current === sessionId) {
        setMessages(next);
        setOlderCursor(page.nextCursor);
      }
    } catch {
      setError('messages-load-failed');
    } finally {
      setIsLoadingOlder(false);
    }
  }, [activeSessionId, drainPending, isLoadingOlder, olderCursor, services]);

  const sendMessage = useCallback(
    async (content: string) => {
      const text = content.trim();
      if (!text || isSending || (activeSessionId && runningBySession[activeSessionId]))
        return false;
      setIsSending(true);
      setError(null);
      try {
        const result = await services.startRun({
          sessionId: activeSessionId,
          requestKey: crypto.randomUUID(),
          content: text,
        });
        setActiveSessionId(result.session.sessionId);
        const current = messageCache.current.get(result.session.sessionId) ?? [];
        const known = new Set(current.map((message) => message.messageId));
        const initial = [
          ...current,
          ...(known.has(result.inputMessage.messageId) ? [] : [result.inputMessage]),
          ...(known.has(result.outputMessage.messageId) ? [] : [result.outputMessage]),
        ];
        const next = drainPending(result.session.sessionId, initial);
        setMessages(next);
        setOlderCursor(cursorCache.current.get(result.session.sessionId) ?? null);
        const output = next.find((message) => message.messageId === result.outputMessage.messageId);
        setRunning(
          result.session.sessionId,
          result.run.status === 'running' && output?.status === 'partial' ? result.run.runId : null,
        );
        setSessions((previous) => [
          result.session,
          ...previous.filter((session) => session.sessionId !== result.session.sessionId),
        ]);
        return true;
      } catch (cause) {
        const code =
          cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string'
            ? cause.code
            : cause instanceof Error
              ? cause.message
              : 'chat-request-failed';
        setError(code);
        return false;
      } finally {
        setIsSending(false);
      }
    },
    [activeSessionId, drainPending, isSending, runningBySession, services, setRunning],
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
    modelOptions,
    modelServices,
    modelSettings,
    olderCursor,
    isLoading,
    isLoadingMessages,
    isLoadingOlder,
    isSending,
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
