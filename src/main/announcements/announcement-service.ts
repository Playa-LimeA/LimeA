import type { AnnouncementSnapshot } from '../../shared/contracts/announcements.ts';
import { announcementNoticeRevisionSchema } from '../../shared/contracts/announcements.ts';
import type { CharacterMarketSource } from '../../shared/contracts/character-market.ts';
import type { AnnouncementCache, AnnouncementCacheEntry } from './announcement-cache.ts';
import { fetchAnnouncementFeed, isCurrentAnnouncementManifest } from './announcement-feed.ts';
import type { AnnouncementSources } from './announcement-sources.ts';

interface AnnouncementServiceOptions {
  sources: AnnouncementSources;
  readSource(): Promise<CharacterMarketSource>;
  cache: AnnouncementCache;
  fetcher?: typeof fetch;
  publish(snapshot: AnnouncementSnapshot): void;
  log?(error: unknown): void;
  now?(): number;
  checkIntervalMs?: number;
  requestTimeoutMs?: number;
}

interface ActiveCheck {
  controller: AbortController;
  completion: Promise<AnnouncementSnapshot>;
}

export function createAnnouncementService(options: AnnouncementServiceOptions) {
  const now = options.now ?? Date.now;
  const checkIntervalMs = options.checkIntervalMs ?? 60 * 60 * 1000;
  let snapshot: AnnouncementSnapshot = {
    revision: 0,
    phase: 'loading',
    source: null,
    unread: false,
  };
  let entry: AnnouncementCacheEntry | null = null;
  let source: CharacterMarketSource | null = null;
  let requestedSource: CharacterMarketSource | null = null;
  let sourceGeneration = 0;
  let initialized = false;
  let startup: Promise<AnnouncementSnapshot> | undefined;
  let resolvingSource: Promise<AnnouncementSnapshot> | undefined;
  let switchingSource: Promise<AnnouncementSnapshot> | undefined;
  let active: ActiveCheck | undefined;
  let nextCheckAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let pendingWrites: Promise<void> = Promise.resolve();

  function hasUnreadNotice(): boolean {
    return Boolean(
      entry &&
      entry.manifest.noticeRevision > entry.lastReadNoticeRevision &&
      (entry.documents['zh-CN'].markdown.trim() || entry.documents['en-US'].markdown.trim()),
    );
  }

  function publish(phase = snapshot.phase) {
    if (disposed) return;
    const content = entry && {
      source: entry.source,
      revision: entry.manifest.revision,
      noticeRevision: entry.manifest.noticeRevision,
      markdown: {
        'zh-CN': entry.documents['zh-CN'].markdown,
        'en-US': entry.documents['en-US'].markdown,
      },
      fetchedAt: entry.fetchedAt,
    };
    snapshot = {
      revision: snapshot.revision + 1,
      phase,
      source,
      ...(content ? { content } : {}),
      unread: hasUnreadNotice(),
    };
    options.publish(snapshot);
  }

  function queueWrite(operation: () => Promise<void>): Promise<void> {
    const result = pendingWrites.then(operation);
    pendingWrites = result.catch(() => {});
    return result;
  }

  function checkSelected(): Promise<AnnouncementSnapshot> {
    if (disposed || !source) return Promise.resolve(snapshot);
    if (active) return active.completion;
    const selected = source;
    const location = options.sources[selected];
    if (!location) {
      publish('unavailable');
      return Promise.resolve(snapshot);
    }
    const generation = sourceGeneration;
    const isCurrent = () => !disposed && generation === sourceGeneration;
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(options.requestTimeoutMs ?? 15_000),
    ]);
    const completion = Promise.resolve().then(async () => {
      try {
        if (!isCurrent()) return snapshot;
        publish('loading');
        const feed = await fetchAnnouncementFeed({
          source: selected,
          location,
          previous: entry ?? undefined,
          signal,
          fetcher: options.fetcher ?? fetch,
        });
        signal.throwIfAborted();
        await queueWrite(async () => {
          if (!isCurrent()) return;
          if (feed && isCurrentAnnouncementManifest(feed.manifest, entry?.manifest)) {
            const next = {
              ...feed,
              source: selected,
              fetchedAt: new Date(now()).toISOString(),
              lastReadNoticeRevision: entry?.lastReadNoticeRevision ?? 0,
            };
            await options.cache.write(next);
            entry = next;
          }
          if (isCurrent()) publish('ready');
        });
      } catch (error) {
        if (isCurrent()) {
          options.log?.(error);
          publish('error');
        }
      } finally {
        controller.abort();
        if (active?.controller === controller) active = undefined;
      }
      return snapshot;
    });
    active = { controller, completion };
    return completion;
  }

  function refresh(): Promise<AnnouncementSnapshot> {
    if (disposed) return Promise.resolve(snapshot);
    if (!initialized) return startup ?? Promise.resolve(snapshot);
    if (switchingSource) return switchingSource;
    if (source) return checkSelected();
    if (resolvingSource) return resolvingSource;
    const generation = sourceGeneration;
    resolvingSource = Promise.resolve().then(async () => {
      try {
        const saved = await options.readSource();
        if (!disposed && generation === sourceGeneration) {
          source = saved;
          requestedSource = saved;
        }
      } catch (error) {
        if (!disposed && generation === sourceGeneration) {
          options.log?.(error);
          publish('error');
        }
      } finally {
        resolvingSource = undefined;
      }
      return generation === sourceGeneration ? checkSelected() : refresh();
    });
    return resolvingSource;
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(resume, Math.max(0, nextCheckAt - now()));
    timer.unref();
  }

  function resume() {
    if (!initialized || disposed) return;
    const time = now();
    if (time >= nextCheckAt) {
      nextCheckAt = time + checkIntervalMs;
      void refresh();
    }
    schedule();
  }

  return {
    getState: () => snapshot,
    start(): Promise<AnnouncementSnapshot> {
      if (disposed) return Promise.resolve(snapshot);
      startup ??= (async () => {
        try {
          const cached = await options.cache.read();
          if (!disposed && cached) {
            entry = cached;
            publish();
          }
        } catch (error) {
          if (!disposed) options.log?.(error);
        }
        if (disposed) return snapshot;
        initialized = true;
        nextCheckAt = now() + checkIntervalMs;
        schedule();
        return refresh();
      })();
      return startup;
    },
    sourceChanged(next: CharacterMarketSource): void {
      if (disposed || next === requestedSource) return;
      requestedSource = next;
      const generation = ++sourceGeneration;
      active?.controller.abort();
      active = undefined;
      if (!initialized) {
        source = next;
        return;
      }
      // 请求立即作废；正在原子替换的快照先完成，再切换实际来源。
      switchingSource = queueWrite(async () => {
        if (!disposed && generation === sourceGeneration) source = next;
      }).then(() => {
        if (generation !== sourceGeneration) return snapshot;
        switchingSource = undefined;
        return checkSelected();
      });
    },
    refresh,
    resume,
    acknowledge(noticeRevision: number): Promise<AnnouncementSnapshot> {
      if (disposed || !announcementNoticeRevisionSchema.safeParse(noticeRevision).success) {
        return Promise.resolve(snapshot);
      }
      return queueWrite(async () => {
        if (!entry || entry.manifest.noticeRevision !== noticeRevision || !hasUnreadNotice())
          return;
        const next = { ...entry, lastReadNoticeRevision: noticeRevision };
        try {
          await options.cache.write(next);
        } catch (error) {
          options.log?.(error);
          throw error;
        }
        entry = next;
        publish();
      }).then(() => snapshot);
    },
    dispose(): Promise<void> {
      disposed = true;
      clearTimeout(timer);
      active?.controller.abort();
      return pendingWrites;
    },
  };
}
