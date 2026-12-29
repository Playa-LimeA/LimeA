import type { ActiveConversationMode } from '../../../../shared/conversation-modes';
import {
  BLANK_CHARACTER_ID,
  type CharacterSummary,
  type ConversationCharacter,
} from '../../../../shared/contracts/character-library';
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
import { preloadAssistantMarkdown } from './assistant-markdown';
import { StreamingBoundaryStore } from '../../components/ai-elements/streaming-timeline/boundary-store';
import { useWorkspaceChoice } from './use-workspace-choice';
import { useSessionCharacterAvatars } from './use-session-character-avatars';
import type { PermissionMode } from '../../../../shared/contracts/workspaces';
import type { NextMessageSuggestionTarget } from './use-next-message-suggestion';

const MESSAGE_PAGE_SIZE = 32;
const LAST_USED_CHARACTER_KEY = 'limea.last-used-character';

function readLastUsedCharacter(available?: readonly CharacterSummary[]): string {
  try {
    const saved = localStorage.getItem(LAST_USED_CHARACTER_KEY);
    if (saved && (!available || available.some((character) => character.characterId === saved)))
      return saved;
  } catch {
    // 本地界面偏好不可读时，仍可使用空白助手发起对话。
  }
  return BLANK_CHARACTER_ID;
}

function rememberLastUsedCharacter(characterId: string): void {
  try {
    localStorage.setItem(LAST_USED_CHARACTER_KEY, characterId);
  } catch {
    // 偏好写入失败不能把已经接纳的发送报告为失败。
  }
}

export function useChatWorkspace(
  services: DesktopApi,
  conversationMode: ActiveConversationMode = 'work',
  active = true,
  conversationVisible = true,
) {
  const readingConversation = active && conversationVisible;
  const readingRef = useRef(readingConversation);
  readingRef.current = readingConversation;
  const nativeWindowVisible = useRef(false);
  const [characters, setCharacters] = useState<CharacterSummary[]>([]);
  const [characterId, setCharacterId] = useState(() => readLastUsedCharacter());
  const [characterBinding, setCharacterBinding] = useState<ConversationCharacter | null>(null);
  const characterSession = useRef<string | null>(null);
  const [characterGeneration, setCharacterGeneration] = useState(0);
  const workspaceChoice = useWorkspaceChoice(services, conversationMode);
  const choiceRef = useRef(workspaceChoice);
  useEffect(() => {
    choiceRef.current = workspaceChoice;
  }, [workspaceChoice]);
  const [isSavingPermission, setIsSavingPermission] = useState(false);
  const savingPermission = useRef(false);
  const savingReasoning = useRef(false);
  const pendingReasoning = useRef<{ sessionId: string; level: string } | null>(null);
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [archivedSessions, setArchivedSessions] = useState<ChatSession[]>([]);
  const sessionCharacterAvatars = useSessionCharacterAvatars(
    services,
    sessions,
    archivedSessions,
    characters,
  );
  const sessionsRef = useRef(sessions);
  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [suggestionTarget, setSuggestionTarget] = useState<NextMessageSuggestionTarget | null>(
    null,
  );
  const suggestionActivity = useRef(0);
  const markSuggestionActivity = useCallback(() => {
    suggestionActivity.current++;
    setSuggestionTarget(null);
  }, []);
  const isNativeWindowVisible = useCallback(() => nativeWindowVisible.current, []);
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
  const activeSessionRef = useRef<string | null>(null);
  const subscriptionRef = useRef<ConversationViewSubscription | null>(null);
  const readableSession = useRef<string | null>(null);
  const pendingReads = useRef(new Map<string, symbol>());
  const listRequests = useRef({ active: 0, archived: 0 });
  // 侧栏写入会废弃旧列表回执，需要补读尚未同步的列表变化。
  const pendingSessionListRefresh = useRef(false);
  const generation = useRef(0);
  const mounted = useRef(true);
  const sending = useRef(false);
  const submittingDraftId = useRef<string | null>(null);
  const olderRequest = useRef<ConversationViewSubscription | null>(null);
  const [reasoningPreferences] = useState(() => new Map<string, boolean>());
  const [streamingBoundaryStore] = useState(() => new StreamingBoundaryStore());
  const recoverRef = useRef<(sessionId: string) => Promise<void>>(async () => {});

  useEffect(() => {
    let alive = true;
    void services
      .characterLibrary({ type: 'list' })
      .then((value) => {
        if (!alive) return;
        setCharacters(value);
        setCharacterId((current) =>
          value.some((character) => character.characterId === current)
            ? current
            : BLANK_CHARACTER_ID,
        );
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [services]);
  useEffect(() => {
    let alive = true;
    if (characterSession.current !== activeSessionId) {
      setCharacterBinding(null);
      characterSession.current = activeSessionId;
    }
    if (activeSessionId)
      void services
        .characterLibrary({ type: 'binding', sessionId: activeSessionId })
        .then((value) => {
          if (alive) setCharacterBinding(value);
        })
        .catch(() => {});
    return () => {
      alive = false;
    };
  }, [services, activeSessionId, characterGeneration, runningBySession]);
  const applyPendingReads = useCallback(
    (items: ChatSession[]) =>
      items.map((item) =>
        item.isUnread && pendingReads.current.has(item.sessionId)
          ? { ...item, isUnread: false }
          : item,
      ),
    [],
  );
  const refreshSessionList = useCallback(
    async (archived: boolean) => {
      const list = archived ? 'archived' : 'active';
      const request = ++listRequests.current[list];
      const page = await services.listSessions({
        limit: 100,
        conversationMode,
        ...(archived ? { archived: true } : {}),
      });
      if (!mounted.current || listRequests.current[list] !== request) return;
      if (!archived) pendingSessionListRefresh.current = false;
      const updateList = archived ? setArchivedSessions : setSessions;
      updateList(applyPendingReads(page.items));
    },
    [services, conversationMode, applyPendingReads],
  );
  const refreshSessions = useCallback(() => refreshSessionList(false), [refreshSessionList]);
  const refreshArchivedSessions = useCallback(() => refreshSessionList(true), [refreshSessionList]);
  const invalidateSessions = useCallback(() => {
    pendingSessionListRefresh.current = true;
    return refreshSessions();
  }, [refreshSessions]);
  const refreshCharacters = useCallback(async () => {
    const value = await services.characterLibrary({ type: 'list' });
    if (!mounted.current) return;
    setCharacters(value);
    setCharacterId((current) =>
      value.some((c) => c.characterId === current) ? current : BLANK_CHARACTER_ID,
    );
    setCharacterGeneration((v) => v + 1);
    await Promise.all([refreshSessions(), refreshArchivedSessions()]);
  }, [services, refreshSessions, refreshArchivedSessions]);
  const markSessionRead = useCallback(
    async (sessionId: string) => {
      if (
        !mounted.current ||
        !readingRef.current ||
        !nativeWindowVisible.current ||
        readableSession.current !== sessionId ||
        document.hidden ||
        !document.hasFocus()
      )
        return;
      const request = Symbol();
      pendingReads.current.set(sessionId, request);
      try {
        const session = await services.updateSessionSidebar({ sessionId, unread: false });
        if (!mounted.current || pendingReads.current.get(sessionId) !== request) return;
        // 已读回执只更新未读位。更早发出的列表查询可能已经读到了旧未读位。
        listRequests.current.active += 1;
        listRequests.current.archived += 1;
        const updateUnread = (previous: ChatSession[]) =>
          previous.map((item) =>
            item.sessionId === sessionId ? { ...item, isUnread: session.isUnread ?? false } : item,
          );
        setSessions(updateUnread);
        setArchivedSessions(updateUnread);
        if (pendingSessionListRefresh.current) void refreshSessions().catch(() => {});
      } catch {
        // 打开对话不因未读标记保存失败而失败；下一次刷新会从数据库恢复状态。
      } finally {
        if (pendingReads.current.get(sessionId) === request) pendingReads.current.delete(sessionId);
      }
    },
    [services, refreshSessions],
  );
  const refreshFinishedSession = useCallback(
    async (sessionId: string, confirmed: boolean) => {
      if (confirmed) await markSessionRead(sessionId);
      await refreshSessions();
    },
    [markSessionRead, refreshSessions],
  );

  useEffect(() => {
    if (!readingConversation) return;
    let disposed = false;
    let receivedWindowState = false;
    const readOnReturn = () => {
      const sessionId = readableSession.current;
      if (sessionId) void markSessionRead(sessionId);
    };
    // 隐藏原生窗口时，页面有时仍报告可见。以宿主通知为准，并忽略迟到的初次查询。
    const updateWindowVisibility = (visible: boolean) => {
      if (nativeWindowVisible.current === visible) return;
      nativeWindowVisible.current = visible;
      if (visible) readOnReturn();
      else setSuggestionTarget(null);
    };
    const unsubscribe = services.onWindowStateChanged((state) => {
      receivedWindowState = true;
      updateWindowVisibility(state.isVisible !== false);
    });
    void services
      .getWindowState()
      .then((state) => {
        if (!disposed && !receivedWindowState) updateWindowVisibility(state.isVisible !== false);
      })
      .catch(() => {});
    window.addEventListener('focus', readOnReturn);
    document.addEventListener('visibilitychange', readOnReturn);
    return () => {
      disposed = true;
      nativeWindowVisible.current = false;
      unsubscribe();
      window.removeEventListener('focus', readOnReturn);
      document.removeEventListener('visibilitychange', readOnReturn);
    };
  }, [readingConversation, markSessionRead, services]);

  const setRunning = useCallback((sessionId: string, runId: string | null) => {
    setRunningBySession((previous) => {
      if ((previous[sessionId] ?? null) === runId) return previous;
      const next = { ...previous };
      if (runId) next[sessionId] = runId;
      else delete next[sessionId];
      return next;
    });
  }, []);

  const closeSubscription = useCallback(() => {
    generation.current += 1;
    readableSession.current = null;
    const previous = subscriptionRef.current;
    subscriptionRef.current = null;
    olderRequest.current = null;
    if (mounted.current) {
      setIsLoadingOlder(false);
      setSuggestionTarget(null);
    }
    if (previous) {
      previous.close();
      void services.closeConversation(previous.subscriptionId).catch(() => {});
    }
  }, [services]);

  const openSession = useCallback(
    async (
      sessionId: string,
      clear: boolean,
      suggestionRun?: { runId: string; outputMessageId: string; activity: number },
      options?: { newlyStartedRunId?: string },
    ) => {
      closeSubscription();
      const currentGeneration = generation.current;
      if (clear || activeSessionRef.current !== sessionId) streamingBoundaryStore.clear();
      else streamingBoundaryStore.clearSession(sessionId);
      activeSessionRef.current = sessionId;
      setActiveSessionId(sessionId);
      const session = sessionsRef.current.find((item) => item.sessionId === sessionId);
      choiceRef.current.open(sessionId, session);
      const openedDraft = choiceRef.current.current.current;
      let offeredSuggestion = false;
      const offerSuggestion = (message: ChatMessage | undefined) => {
        if (
          !suggestionRun ||
          offeredSuggestion ||
          message?.status !== 'complete' ||
          message.messageId !== suggestionRun.outputMessageId ||
          message.runId !== suggestionRun.runId
        )
          return;
        offeredSuggestion = true;
        if (
          readingRef.current &&
          nativeWindowVisible.current &&
          document.hasFocus() &&
          !document.hidden &&
          suggestionActivity.current === suggestionRun.activity &&
          choiceRef.current.current.current === openedDraft &&
          openedDraft.content === '' &&
          !openedDraft.command &&
          !openedDraft.inputContext
        )
          setSuggestionTarget({ sessionId, runId: suggestionRun.runId });
      };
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
          if (snapshot.activeRun) {
            streamingBoundaryStore.recordSnapshot(currentMessages, options?.newlyStartedRunId);
          } else {
            streamingBoundaryStore.clearSession(sessionId);
          }
          setMessages(currentMessages);
          setOlderCursor(snapshot.messages.nextCursor);
          setRunning(sessionId, snapshot.activeRun?.runId ?? null);
          if (snapshot.errorCode !== 'conversation-storage-failed') {
            readableSession.current = sessionId;
            void markSessionRead(sessionId);
          }
          if (snapshot.errorCode)
            setError(
              snapshot.errorCode === 'conversation-storage-failed'
                ? 'run-state-unconfirmed'
                : snapshot.errorCode,
            );
          if (!snapshot.errorCode && !snapshot.activeRun && suggestionRun)
            offerSuggestion(
              currentMessages.find((item) => item.messageId === suggestionRun.outputMessageId),
            );
          setIsLoadingMessages(false);
        },
        onChange(currentMessages, frame) {
          if (!isCurrent()) return;
          if (frame.status !== 'partial') streamingBoundaryStore.clearSession(sessionId);
          setMessages(currentMessages);
          if (frame.status !== 'partial') {
            setRunning(sessionId, null);
            const confirmed = frame.errorCode !== 'conversation-storage-failed';
            readableSession.current = confirmed ? sessionId : null;
            if (frame.errorCode)
              setError(
                frame.errorCode === 'conversation-storage-failed'
                  ? 'run-state-unconfirmed'
                  : frame.errorCode,
              );
            if (!frame.errorCode && frame.status === 'complete')
              offerSuggestion(currentMessages.find((item) => item.messageId === frame.messageId));
            void refreshFinishedSession(sessionId, confirmed).catch(() => {});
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
        // 并行准备首屏代码和权威快照，避免数据抵达后再进入正文异步占位。
        Promise.all([
          services.openConversation({
            conversationMode,
            sessionId,
            subscriptionId,
            limit: MESSAGE_PAGE_SIZE,
          }),
          preloadAssistantMarkdown(),
        ]).then(([snapshot]) => snapshot),
      );
      if (!isCurrent()) {
        subscription.close();
        // close 可能先于迟到的 open 回复；再次关闭清理刚登记的订阅。
        void services.closeConversation(subscriptionId).catch(() => {});
      }
    },
    [
      closeSubscription,
      markSessionRead,
      refreshFinishedSession,
      services,
      setRunning,
      streamingBoundaryStore,
      conversationMode,
    ],
  );
  useEffect(() => {
    recoverRef.current = (sessionId) => openSession(sessionId, false);
  }, [openSession]);

  useEffect(() => {
    mounted.current = true;
    const pendingSessionReads = pendingReads.current;
    let disposed = false;
    let loading = false;
    const loadWorkspace = (): void => {
      if (disposed || loading) return;
      loading = true;
      const draftId = choiceRef.current.current.current.id;
      const sessionRequest = ++listRequests.current.active;
      const archivedRequest = ++listRequests.current.archived;
      void Promise.all([
        services.listSessions({ limit: 100, conversationMode }),
        services.listChatModels(),
        services.getModelSettings(),
        services.listModelServices(),
        services.getWorkspaces(conversationMode),
        services.listSessions({ limit: 100, archived: true, conversationMode }),
      ])
        .then(([sessionPage, options, settings, catalog, workspaceChoices, archivedPage]) => {
          if (disposed) return;
          if (sessionRequest === listRequests.current.active) {
            pendingSessionListRefresh.current = false;
            setSessions(applyPendingReads(sessionPage.items));
          } else void refreshSessions().catch(() => {});
          if (archivedRequest === listRequests.current.archived)
            setArchivedSessions(applyPendingReads(archivedPage.items));
          else void refreshArchivedSessions().catch(() => {});
          setModelOptions(options);
          setModelSettings(settings);
          setModelServices(catalog);
          choiceRef.current.applySelection(workspaceChoices, draftId);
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
      else if (event.type === 'run-finished') {
        setRunningBySession((previous) => {
          if (previous[event.sessionId] !== event.runId) return previous;
          const next = { ...previous };
          delete next[event.sessionId];
          return next;
        });
        void refreshFinishedSession(event.sessionId, true).catch(() => {});
      } else if (
        event.type === 'session-title-changed' &&
        event.conversationMode === conversationMode
      ) {
        void invalidateSessions().catch(() => {});
      }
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
      pendingSessionReads.clear();
      closeSubscription();
      unsubscribeChat();
      unsubscribeStartup();
    };
  }, [
    closeSubscription,
    applyPendingReads,
    invalidateSessions,
    refreshFinishedSession,
    refreshSessions,
    refreshArchivedSessions,
    services,
    conversationMode,
  ]);

  // 首次加载由启动流程负责；重新显示时刷新其他模式可能修改的全局配置。
  const wasActive = useRef(active);
  useEffect(() => {
    const reactivated = active && !wasActive.current;
    wasActive.current = active;
    if (!reactivated) return;
    let current = true;
    void Promise.all([
      services.getModelSettings(),
      services.listChatModels(),
      services.listModelServices(),
      services.getWorkspaces(conversationMode),
    ])
      .then(([settings, models, catalog, selection]) => {
        if (!current) return;
        setModelSettings(settings);
        setModelOptions(models);
        setModelServices(catalog);
        choiceRef.current.applySelection(selection);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [active, services, conversationMode]);

  const modelSyncSequenceRef = useRef(0);
  const refreshModelCatalog = useCallback(async () => {
    const seq = ++modelSyncSequenceRef.current;
    const [settings, models, catalog] = await Promise.all([
      services.getModelSettings(),
      services.listChatModels(),
      services.listModelServices(),
    ]);
    if (seq !== modelSyncSequenceRef.current) return;
    setModelSettings(settings);
    setModelOptions(models);
    setModelServices(catalog);
  }, [services]);

  useEffect(() => {
    if (!services.onModelProvidersChanged) return;
    let disposed = false;
    const unsubscribe = services.onModelProvidersChanged(() => {
      const seq = ++modelSyncSequenceRef.current;
      void Promise.all([
        services.getModelSettings(),
        services.listChatModels(),
        services.listModelServices(),
      ])
        .then(([settings, models, catalog]) => {
          if (disposed || seq !== modelSyncSequenceRef.current) return;
          setModelSettings(settings);
          setModelOptions(models);
          setModelServices(catalog);
        })
        .catch(() => {});
    });
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [services]);

  const selectSession = useCallback(
    async (sessionId: string) => {
      // 已加载列表先快速拒绝跨模式；未加载的定时任务会话由后台核验归属。
      const known = [...sessions, ...archivedSessions].find(
        (session) => session.sessionId === sessionId,
      );
      if (known && (known.conversationMode ?? 'work') !== conversationMode) return;
      if (activeSessionRef.current === sessionId && subscriptionRef.current) return;
      setError(null);
      await openSession(sessionId, true);
    },
    [openSession, sessions, archivedSessions, conversationMode],
  );

  const updateSessionSidebar = useCallback(
    async (input: {
      sessionId: string;
      pinned?: boolean;
      title?: string;
      archived?: boolean;
      unread?: boolean;
    }) => {
      if (input.unread !== undefined) pendingReads.current.delete(input.sessionId);
      const session = await services.updateSessionSidebar(input);
      if (input.archived !== undefined) {
        await Promise.all([refreshSessions(), refreshArchivedSessions()]);
      } else {
        listRequests.current.active += 1;
        listRequests.current.archived += 1;
        const applyPatch = (previous: ChatSession[]) =>
          previous.map((item) =>
            item.sessionId === session.sessionId
              ? {
                  ...item,
                  ...(input.title === undefined ? {} : { title: session.title }),
                  ...(input.pinned === undefined ? {} : { pinnedAt: session.pinnedAt ?? null }),
                  ...(input.unread === undefined ? {} : { isUnread: session.isUnread ?? false }),
                }
              : item,
          );
        setSessions(applyPatch);
        setArchivedSessions(applyPatch);
        if (pendingSessionListRefresh.current) void refreshSessions().catch(() => {});
      }
      return session;
    },
    [refreshArchivedSessions, refreshSessions, services],
  );

  const startNewSession = useCallback(
    async (restoreProject = true) => {
      setCharacterId(readLastUsedCharacter(characters.length ? characters : undefined));
      setCharacterBinding(null);
      closeSubscription();
      streamingBoundaryStore.clear();
      activeSessionRef.current = null;
      setActiveSessionId(null);
      setMessages([]);
      setOlderCursor(null);
      setError(null);
      choiceRef.current.startNew(restoreProject);
      const draftId = choiceRef.current.current.current.id;
      const captured = generation.current;
      setIsLoadingMessages(true);
      try {
        const selection = await services.getWorkspaces(conversationMode);
        if (!mounted.current || captured !== generation.current) return;
        choiceRef.current.applySelection(selection, draftId);
        setIsLoadingMessages(false);
      } catch {
        if (mounted.current && captured === generation.current) {
          // 失败也要解除加载状态，否则 sendMessage 的守卫会一直拒绝发送。
          setIsLoadingMessages(false);
          setError('chat-service-unavailable');
        }
      }
    },
    [characters, closeSubscription, services, streamingBoundaryStore, conversationMode],
  );

  const setPermission = useCallback(
    async (mode: PermissionMode) => {
      if (savingPermission.current || sending.current) return;
      const target = activeSessionRef.current;
      const draftId = choiceRef.current.current.current.id;
      if (!target || !sessions.find((session) => session.sessionId === target)?.workspaceBoundAt) {
        choiceRef.current.setMode(mode);
        return;
      }
      savingPermission.current = true;
      setIsSavingPermission(true);
      try {
        const session = await services.setPermission({ sessionId: target, mode });
        setSessions((previous) =>
          previous.map((item) =>
            item.sessionId === session.sessionId
              ? { ...item, permissionMode: session.permissionMode ?? mode }
              : item,
          ),
        );
        choiceRef.current.update(draftId, { mode });
      } catch {
        if (activeSessionRef.current === target) setError('permission-save-failed');
      } finally {
        savingPermission.current = false;
        if (mounted.current) setIsSavingPermission(false);
      }
    },
    [services, sessions],
  );

  // 思考档位是会话级活值：绑定会话即时保存（轮中切换在下一个模型步骤生效），
  // 未绑定会话由工作区本地的临时选择持有，随下次提交固化。
  // 滑块拖动会连续触发变更：保存采用「最后一次生效」，在途期间的新值排队补存，
  // 不能静默丢弃，否则会话固化的档位与界面显示不一致。
  const setReasoningLevel = useCallback(
    async (level: string) => {
      if (sending.current || !level) return;
      const target = activeSessionRef.current;
      if (!target || !sessions.find((session) => session.sessionId === target)?.workspaceBoundAt)
        return;
      // 短路必须同时看在途待存值：保存未落库时会话里仍是旧值，只比已存值会在
      // 「拖走又拖回原值」时把最终档位丢在队列外（显示与生效不一致）。
      if (pendingReasoning.current?.level === level) return;
      if (
        pendingReasoning.current === null &&
        sessions.find((session) => session.sessionId === target)?.reasoningLevel === level
      )
        return;
      // 待存值携带目标会话：保存循环按 pending 自己的目标写入，切会话后新会话
      // 的档位不会写进旧会话；被更新的目标覆盖即在途 pending 视为用户已放弃。
      pendingReasoning.current = { sessionId: target, level };
      if (savingReasoning.current) return;
      savingReasoning.current = true;
      try {
        while (pendingReasoning.current !== null) {
          const next = pendingReasoning.current;
          pendingReasoning.current = null;
          try {
            const session = await services.setReasoningLevel({
              sessionId: next.sessionId,
              level: next.level,
            });
            setSessions((previous) =>
              previous.map((item) =>
                item.sessionId === session.sessionId
                  ? { ...item, reasoningLevel: session.reasoningLevel ?? null }
                  : item,
              ),
            );
          } catch {
            pendingReasoning.current = null;
            if (activeSessionRef.current === next.sessionId) setError('reasoning-save-failed');
            return;
          }
        }
      } finally {
        savingReasoning.current = false;
      }
    },
    [services, sessions],
  );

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
    async (
      content: string,
      reasoningLevel?: string,
      pluginTool?: string,
      requestKey?: string,
      options?: {
        computerTicket?: string;
        preserveDraft?: boolean;
        externalExecution?: boolean;
        /** 已就绪的附件草稿；正文为空时也可以发送。 */
        attachments?: { attachmentDraftId: string; attachmentIds: string[] } | undefined;
      },
    ) => {
      const text = content.trim();
      const externalExecution = options?.externalExecution === true;
      const attachments = externalExecution ? undefined : options?.attachments;
      const targetSession = activeSessionRef.current;
      const selectedDraft = choiceRef.current.current.current;
      const boundSession = sessions.find((session) => session.sessionId === targetSession);
      if (
        (!text && !attachments?.attachmentIds.length) ||
        (externalExecution && (!targetSession || conversationMode !== 'work')) ||
        selectedDraft.workspaceRequest ||
        isLoadingMessages ||
        sending.current ||
        savingPermission.current ||
        (targetSession && runningBySession[targetSession])
      )
        return false;
      const suggestionActivityAtSend = suggestionActivity.current;
      sending.current = true;
      submittingDraftId.current = selectedDraft.id;
      setIsSending(true);
      setError(null);
      closeSubscription();
      const requestGeneration = generation.current;
      try {
        const result = await services.startRun({
          ...(options?.computerTicket ? { computerTicket: options.computerTicket } : {}),
          conversationMode,
          ...(pluginTool ? { pluginTool } : {}),
          sessionId: targetSession,
          ...(!targetSession ? { characterId } : {}),
          requestKey: requestKey ?? crypto.randomUUID(),
          content: text,
          ...(attachments ?? {}),
          ...(!externalExecution &&
          !pluginTool &&
          !requestKey &&
          !options?.preserveDraft &&
          selectedDraft.inputContext
            ? { inputContext: trimInputContext(content, selectedDraft.inputContext) }
            : {}),
          ...(externalExecution
            ? { permissionMode: 'full' as const }
            : boundSession?.workspaceBoundAt != null
              ? { permissionMode: boundSession.permissionMode ?? 'request' }
              : {
                  workspaceId: (
                    selectedDraft.workspace ?? choiceRef.current.selection?.defaultWorkspace
                  )?.workspaceId,
                  ...(selectedDraft.workspace?.revision === undefined
                    ? {}
                    : { projectRevision: selectedDraft.workspace.revision }),
                  permissionMode: selectedDraft.mode,
                }),
          ...(externalExecution || reasoningLevel === undefined ? {} : { reasoningLevel }),
        });
        // 记住实际受理的会话角色；浏览卡片、打开旧会话和后台任务不更新这个界面偏好。
        if (!externalExecution)
          rememberLastUsedCharacter(result.session.characterId ?? BLANK_CHARACTER_ID);
        if (!mounted.current) return true;
        if (
          generation.current === requestGeneration &&
          !externalExecution &&
          !pluginTool &&
          !requestKey &&
          !options?.preserveDraft
        )
          choiceRef.current.rememberUsedProject(result.session.workspaceId);
        const suggestionRun =
          !externalExecution &&
          !pluginTool &&
          !requestKey &&
          !options?.preserveDraft &&
          !selectedDraft.command &&
          !selectedDraft.inputContext &&
          !attachments?.attachmentIds.length &&
          choiceRef.current.current.current === selectedDraft
            ? {
                runId: result.run.runId,
                outputMessageId: result.run.outputMessageId,
                activity: suggestionActivityAtSend,
              }
            : undefined;
        if (!pluginTool && !options?.preserveDraft && selectedDraft.content.trim() === text)
          choiceRef.current.clearSubmittedDraft(selectedDraft);
        choiceRef.current.update(selectedDraft.id, { accepted: true });
        setSessions((previous) => {
          const current = previous.find(
            (session) => session.sessionId === result.session.sessionId,
          );
          // 首发回执可能晚于标题刷新或手动改名，保留已显示的新标题。
          const session =
            current && current.title !== boundSession?.title
              ? { ...result.session, title: current.title }
              : result.session;
          return [session, ...previous.filter((item) => item.sessionId !== session.sessionId)];
        });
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
        await openSession(result.session.sessionId, false, suggestionRun, {
          newlyStartedRunId: result.run.runId,
        });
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
        submittingDraftId.current = null;
        if (mounted.current) setIsSending(false);
      }
    },
    [
      closeSubscription,
      openSession,
      runningBySession,
      conversationMode,
      characterId,
      services,
      setRunning,
      sessions,
      isLoadingMessages,
    ],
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

  const currentCharacter = activeSessionId
    ? characterSession.current === activeSessionId
      ? characterBinding?.character
      : null
    : characters.find((character) => character.characterId === characterId);
  const activeCharacter =
    currentCharacter?.characterId === BLANK_CHARACTER_ID ? null : currentCharacter;

  return {
    activeCharacterId: activeCharacter?.characterId ?? null,
    activeCharacterName: activeCharacter?.name ?? null,
    activeCharacterAvatar: activeCharacter?.avatar ?? null,
    characters,
    sessionCharacterAvatars,
    characterId,
    setCharacterId,
    characterBinding,
    refreshCharacters,
    selectedCharacter: characters.find((c) => c.characterId === characterId) ?? null,
    updateDefaultPermission: (mode: PermissionMode) =>
      choiceRef.current.setDefaultPermission(
        mode,
        choiceRef.current.current.current.id !== submittingDraftId.current,
      ),
    setWorkspaceError: () => setError('workspace-invalid'),
    setSidebarError: () => setError('sidebar-save-failed'),
    workspaceChoice,
    isSavingPermission,
    setPermission,
    setReasoningLevel,
    sessions,
    archivedSessions,
    activeSessionId,
    activeSession: sessions.find((session) => session.sessionId === activeSessionId) ?? null,
    runningBySession,
    messages,
    suggestionTarget,
    markSuggestionActivity,
    isNativeWindowVisible,
    reasoningPreferences,
    streamingBoundaryStore,
    modelOptions,
    modelServices,
    modelSettings,
    refreshModelCatalog,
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
    updateSessionSidebar,
    invalidateSessions,
    refreshSessions,
    refreshArchivedSessions,
    refreshConversation: useCallback(async () => {
      // 手动发送即将自己刷新订阅。队列通知不能抢先改变本次发送的会话代次。
      if (!sending.current && activeSessionRef.current)
        await openSession(activeSessionRef.current, false);
    }, [openSession]),
    startNewSession,
    loadOlderMessages,
    sendMessage,
    stopRun,
    updateModelSettings,
  };
}
import { trimInputContext } from '../../../../shared/contracts/message-input-context';
