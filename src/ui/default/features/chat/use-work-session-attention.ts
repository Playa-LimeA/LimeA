import { useEffect, useRef, useState } from 'react';
import type { DesktopApi, StartupState } from '../../../../shared/contracts/app.ts';
import type {
  ChatSession,
  WorkSessionAttention,
  WorkSessionAttentionKind,
} from '../../../../shared/contracts/chat.ts';

type AttentionServices = Pick<
  DesktopApi,
  | 'onChatEvent'
  | 'getStartupState'
  | 'onStartupStateChanged'
  | 'onWindowStateChanged'
  | 'listWorkSessionAttention'
>;

type AttentionBySession = ReadonlyMap<string, readonly WorkSessionAttentionKind[]>;
type SessionListEntry = Pick<ChatSession, 'sessionId'>;
const noAttention: AttentionBySession = new Map();

export function getMissingAttentionSessions(
  attentionIds: Iterable<string>,
  sessions: readonly SessionListEntry[],
  archivedSessions: readonly SessionListEntry[],
  previous: ReadonlySet<string>,
) {
  const missing = new Set(attentionIds);
  if (missing.size) {
    for (const { sessionId } of sessions) missing.delete(sessionId);
    for (const { sessionId } of archivedSessions) missing.delete(sessionId);
  }
  const shouldRefresh = [...missing].some((sessionId) => !previous.has(sessionId));
  return { missing, shouldRefresh };
}

export function subscribeWorkSessionAttention(
  services: AttentionServices,
  publish: (items: WorkSessionAttention[]) => void,
) {
  let disposed = false;
  let startup: StartupState | null = null;
  let loading = false;
  let dirty = false;
  let windowHidden = false;

  const refresh = async () => {
    if (disposed || startup?.phase !== 'shell-ready' || loading || !dirty) return;
    loading = true;
    dirty = false;
    try {
      const items = await services.listWorkSessionAttention();
      if (!disposed && startup.phase === 'shell-ready' && !dirty) publish(items);
    } catch {
      if (!disposed && startup.phase === 'shell-ready' && !dirty) publish([]);
    } finally {
      loading = false;
      if (dirty) void refresh();
    }
  };

  const invalidate = () => {
    if (disposed || startup?.phase !== 'shell-ready' || dirty) return;
    dirty = true;
    if (!loading) queueMicrotask(() => void refresh());
  };

  const acceptStartup = (next: StartupState) => {
    if (disposed || (startup && next.revision < startup.revision)) return;
    const wasReady = startup?.phase === 'shell-ready';
    startup = next;
    if (next.phase === 'shell-ready') {
      if (!wasReady) invalidate();
    } else {
      dirty = false;
      if (wasReady) publish([]);
    }
  };

  const unsubscribeChat = services.onChatEvent((event) => {
    if (event.type === 'work-session-attention-changed') invalidate();
  });
  const unsubscribeStartup = services.onStartupStateChanged(acceptStartup);
  const unsubscribeWindow = services.onWindowStateChanged((state) => {
    const wasHidden = windowHidden;
    windowHidden = state.isVisible === false;
    if (wasHidden && !windowHidden) invalidate();
  });
  void services
    .getStartupState()
    .then(acceptStartup)
    .catch(() => {});

  return {
    invalidate,
    disconnect() {
      disposed = true;
      unsubscribeChat();
      unsubscribeStartup();
      unsubscribeWindow();
    },
  };
}

export function useWorkSessionAttention(
  services: AttentionServices,
  enabled: boolean,
  {
    sessions,
    archivedSessions,
    listReady,
    refreshSessions,
  }: {
    sessions: readonly SessionListEntry[];
    archivedSessions: readonly SessionListEntry[];
    listReady: boolean;
    refreshSessions: () => Promise<void>;
  },
) {
  const [attention, setAttention] = useState<AttentionBySession>(noAttention);
  const missingSessions = useRef(new Set<string>());
  useEffect(() => {
    setAttention(noAttention);
    if (!enabled) return;
    const { invalidate, disconnect } = subscribeWorkSessionAttention(services, (items) => {
      setAttention(
        items.length
          ? new Map(items.map(({ sessionId, kinds }) => [sessionId, kinds]))
          : noAttention,
      );
    });
    const onReturn = () => {
      if (document.visibilityState === 'visible') invalidate();
    };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      disconnect();
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [enabled, services]);
  useEffect(() => {
    if (!enabled || !listReady) {
      missingSessions.current.clear();
      return;
    }
    const { missing, shouldRefresh } = getMissingAttentionSessions(
      attention.keys(),
      sessions,
      archivedSessions,
      missingSessions.current,
    );
    if (!shouldRefresh && missing.size === missingSessions.current.size) return;
    missingSessions.current = missing;
    // 一批未载入项共享一次首页刷新。读取失败后留待后续刷新机会。
    if (shouldRefresh)
      void refreshSessions().catch(() => {
        if (missingSessions.current === missing) missingSessions.current = new Set();
      });
  }, [attention, enabled, listReady, sessions, archivedSessions, refreshSessions]);
  return enabled ? attention : noAttention;
}
