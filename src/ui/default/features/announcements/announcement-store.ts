import { useSyncExternalStore } from 'react';
import type {
  AnnouncementApi,
  AnnouncementSnapshot,
} from '../../../../shared/contracts/announcements';

export interface AnnouncementViewState {
  snapshot: AnnouncementSnapshot | undefined;
  transportFailed: boolean;
  refreshPending: boolean;
}

export function selectAnnouncementMarkdown(
  content: AnnouncementSnapshot['content'],
  english: boolean,
) {
  if (!content) return undefined;
  const language = english && content.markdown['en-US'].trim() ? 'en-US' : 'zh-CN';
  const text = content.markdown[language];
  return text.trim() ? { language, text } : undefined;
}

function createAnnouncementStore(services: AnnouncementApi) {
  const listeners = new Set<() => void>();
  let view: AnnouncementViewState = {
    snapshot: undefined,
    transportFailed: false,
    refreshPending: false,
  };
  let disconnect: (() => void) | undefined;

  function publish(next: AnnouncementViewState) {
    view = next;
    for (const listener of listeners) listener();
  }

  function accept(snapshot: AnnouncementSnapshot) {
    const previous = view.snapshot;
    if (previous && snapshot.revision < previous.revision) return;
    if (previous && snapshot.revision === previous.revision && !view.transportFailed) return;
    publish({ ...view, snapshot, transportFailed: false });
  }

  function connect(): () => void {
    let active = true;
    let received = false;
    const unsubscribe = services.onAnnouncementStateChanged((snapshot) => {
      if (!active) return;
      received = true;
      accept(snapshot);
    });
    void services.getAnnouncementState().then(
      (snapshot) => {
        if (active) accept(snapshot);
      },
      () => {
        if (active && !received) publish({ ...view, transportFailed: true });
      },
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }

  return {
    getSnapshot: () => view,
    subscribe(listener: () => void) {
      listeners.add(listener);
      disconnect ??= connect();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          disconnect?.();
          disconnect = undefined;
        }
      };
    },
    async refresh() {
      if (view.refreshPending) return;
      publish({ ...view, refreshPending: true, transportFailed: false });
      try {
        accept(await services.refreshAnnouncements());
      } catch {
        publish({ ...view, transportFailed: true });
      } finally {
        publish({ ...view, refreshPending: false });
      }
    },
    async acknowledge(noticeRevision: number) {
      try {
        accept(await services.acknowledgeAnnouncements(noticeRevision));
      } catch {
        // 保留未读状态，重新打开弹窗时可以再次确认。
      }
    },
  };
}

const stores = new WeakMap<AnnouncementApi, ReturnType<typeof createAnnouncementStore>>();

export function getAnnouncementStore(services: AnnouncementApi) {
  let store = stores.get(services);
  if (!store) {
    store = createAnnouncementStore(services);
    stores.set(services, store);
  }
  return store;
}

export function useAnnouncements(services: AnnouncementApi) {
  const store = getAnnouncementStore(services);
  const view = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return { view, refresh: store.refresh, acknowledge: store.acknowledge };
}
