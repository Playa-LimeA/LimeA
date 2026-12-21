import { createContext, useEffect, useMemo, useState } from 'react';
import { describe, type Entry } from './feed';
import { indexedText, search } from './search';
import { affinity, loadInterests, record, saveInterests } from './interests';
import { SearchClient } from './search-client';
import type { Browser, Page, PublicWorld } from './browser';

export const SiteMatches = createContext<Entry[]>([]);

function topics(item: Entry) {
  const topic =
    item.web?.category ??
    item.video?.category ??
    item.thread?.board ??
    item.note?.category ??
    item.short?.topic ??
    item.question?.topic ??
    item.cover;
  return [item.web?.host ?? item.site, 'topic:' + topic];
}

export function useInterests(browser: Browser, match: string, entries: Entry[], day: number) {
  const [interests, set] = useState(() => loadInterests(match));
  function update(next: typeof interests) {
    saveInterests(match, next);
    set(next);
  }
  function go(page: Page) {
    const item = page.web
      ? entries.find((e) => e.web?.host === page.web)
      : page.article
        ? entries.find((e) => e.id === page.article)
        : undefined;
    if (item) update(record(interests, topics(item), day));
    browser.go(page);
  }
  return { browser: { ...browser, go }, interests, clear: () => update(new Map()) };
}

const textCache = new WeakMap<Entry, string>();
function projection(item: Entry) {
  let text = textCache.get(item);
  if (!text) {
    text = indexedText(describe(item));
    textCache.set(item, text);
  }
  return text;
}

type Candidates = { query: string; entries: Entry[]; rows: number[] | null };
export function useWorldSearch(
  entries: Entry[],
  query: string,
  world: PublicWorld,
  interests: ReturnType<typeof loadInterests>,
) {
  const [client] = useState(() => new SearchClient());
  const [result, set] = useState<Candidates>();
  // Feed prepends new posts. Reverse only the index slots so previous IDs stay stable.
  const snapshot = useMemo(() => entries.map(projection).reverse(), [entries]);
  const transport = window.limeaWorldComputer?.search;
  useEffect(() => {
    if (!transport || !query) return;
    const controller = new AbortController();
    void client.lookup(snapshot, query, transport, controller.signal).then((rows) => {
      if (!controller.signal.aborted) set({ query, entries, rows });
    });
    return () => controller.abort();
  }, [client, entries, query, snapshot, transport]);

  const ready = result?.entries === entries && result.query === query;
  const rows = ready ? result.rows : null;
  const loading = !!query && !!transport && !ready;
  const { day, heat } = world;
  const hits = useMemo(() => {
    if (!query || loading) return [];
    const candidates = rows
      ? rows.map((id) => entries[entries.length - 1 - id]!).reverse()
      : entries;
    const matches = search(candidates, query, describe);
    for (const hit of matches) {
      const item = hit.item;
      const relevance = hit.score / (16 * hit.terms.length);
      const fresh = item.day ? 1 / (1 + Math.max(day - item.day, 0)) : 0;
      const views =
        item.video?.views ??
        item.thread?.views ??
        item.question?.views ??
        item.note?.likes ??
        item.short?.likes;
      const popular = views
        ? Math.min(1, Math.log10(1 + views) / 6)
        : item.site === 'forum' || item.site === 'video'
          ? heat[item.site] / 100
          : 0;
      hit.score =
        75 * relevance + 15 * affinity(interests, topics(item), day) + 5 * fresh + 5 * popular;
    }
    return matches.sort((a, b) => b.score - a.score);
  }, [entries, query, rows, loading, interests, day, heat]);
  return { hits, engine: !query ? 'idle' : loading ? 'loading' : rows ? 'tantivy' : 'local' };
}
