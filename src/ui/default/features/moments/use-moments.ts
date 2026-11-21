import { useCallback, useEffect, useRef, useState } from 'react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { MomentsRequest, MomentsState } from '../../../../shared/contracts/moments';

export type MomentsClient = Pick<DesktopApi, 'momentsRequest'>;
export type MomentsWrite = Exclude<MomentsRequest, { op: 'read' }>;

export function useMoments(client: MomentsClient) {
  const [state, setState] = useState<MomentsState | null>(null);
  const [error, setError] = useState<'read' | 'write' | null>(null);
  const [busy, setBusy] = useState(false);
  const current = useRef<MomentsState | null>(null);
  const pageCount = useRef(1);
  const writing = useRef(false);
  const version = useRef(0);
  const reading = useRef(false);
  const invalidateReads = useCallback(() => {
    reading.current = false;
    return ++version.current;
  }, []);

  const apply = useCallback((value: MomentsState) => {
    current.current = value;
    setState(value);
  }, []);

  // Reads never schedule character activity. An acknowledged write supersedes older reads.
  const refresh = useCallback(
    async (firstPage?: MomentsState) => {
      if ((reading.current || writing.current) && !firstPage) return;
      const generation = ++version.current;
      reading.current = true;
      try {
        let first = firstPage ?? (await client.momentsRequest({ op: 'read' }));
        if (generation !== version.current) return;
        const previous = current.current;
        if (
          previous &&
          first.revision === previous.revision &&
          previous.enabled === first.enabled
        ) {
          apply({ ...previous, status: first.status });
        } else {
          // If the feed changes between two page reads, rebuild the loaded range once.
          // Never replace the reader's view with a mixture of revisions.
          for (let attempt = 0; attempt < 2; attempt++) {
            if (attempt) first = await client.momentsRequest({ op: 'read' });
            if (generation !== version.current) return;
            let page = first;
            const posts = new Map(first.posts.map((post) => [post.id, post]));
            for (let i = 1; i < pageCount.current && page.nextBefore; i++) {
              page = await client.momentsRequest({ op: 'read', before: page.nextBefore });
              if (generation !== version.current) return;
              if (page.revision !== first.revision) break;
              for (const post of page.posts) posts.set(post.id, post);
            }
            if (first.revision === page.revision) {
              apply({ ...first, posts: [...posts.values()], nextBefore: page.nextBefore });
              break;
            }
            if (attempt > 0) {
              setError('read');
              return;
            }
          }
        }
        setError((old) => (old === 'read' ? null : old));
      } catch {
        if (generation === version.current) setError('read');
      } finally {
        if (generation === version.current) reading.current = false;
      }
    },
    [apply, client],
  );

  useEffect(() => {
    const poll = () => {
      if (!document.hidden && !writing.current) void refresh();
    };
    poll();
    const timer = window.setInterval(poll, 5000);
    document.addEventListener('visibilitychange', poll);
    return () => {
      invalidateReads();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [refresh, invalidateReads]);

  async function write(request: MomentsWrite): Promise<boolean> {
    if (writing.current) return false;
    writing.current = true;
    const generation = invalidateReads();
    setBusy(true);
    try {
      const result = await client.momentsRequest(request);
      if (generation !== version.current) return true;
      setError(null);
      await refresh(result);
      return true;
    } catch {
      setError('write');
      return false;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  async function loadMore() {
    const existing = current.current;
    if (!existing?.nextBefore || writing.current) return;
    const generation = ++version.current;
    writing.current = true;
    setBusy(true);
    try {
      const page = await client.momentsRequest({ op: 'read', before: existing.nextBefore });
      if (generation !== version.current) return;
      pageCount.current++;
      if (page.revision !== existing.revision) {
        const first = await client.momentsRequest({ op: 'read' });
        if (generation === version.current) await refresh(first);
        return;
      }
      const posts = new Map(existing.posts.map((post) => [post.id, post]));
      for (const post of page.posts) posts.set(post.id, post);
      apply({ ...existing, posts: [...posts.values()], nextBefore: page.nextBefore });
      setError((old) => (old === 'read' ? null : old));
    } catch {
      if (generation === version.current) setError('read');
    } finally {
      reading.current = false;
      writing.current = false;
      setBusy(false);
    }
  }
  return { state, busy, error, write, loadMore, refresh };
}
