import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatMessage } from '../../../../shared/contracts/chat';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { FileChangeCard } from '../../../../shared/contracts/file-changes';

export type FileChangeCardApi = Pick<DesktopApi, 'getFileChanges' | 'onChatEvent'>;

export interface FileChangeIdentity {
  sessionId: string;
  runId: string;
}

export type FileChangeCardCache = Map<string, FileChangeCard>;
const CARD_CACHE_LIMIT = 64;

interface CardEntry {
  key: string;
  card: FileChangeCard | null;
  loading: boolean;
  error: boolean;
}

/** 文字增量不触发查询；只有本轮文件写入工具的终态变化才使查询失效。 */
export function fileChangeMutationRevision(messages: ChatMessage[], runId?: string | null): string {
  return JSON.stringify(
    messages
      .filter(
        (message) =>
          (runId === undefined || message.runId === runId) && message.role === 'assistant',
      )
      .flatMap((message) => message.parts)
      .flatMap(({ tool }) =>
        tool &&
        (tool.name === 'Edit' || tool.name === 'Write') &&
        ['succeeded', 'failed', 'cancelled', 'unknown'].includes(tool.status)
          ? [[tool.executionId, tool.status]]
          : [],
      ),
  );
}

export function useFileChangeCard(
  services: FileChangeCardApi,
  identity: FileChangeIdentity | null,
  messages: ChatMessage[],
  cache?: FileChangeCardCache,
) {
  const runId = identity?.runId ?? null;
  const sessionId = identity?.sessionId ?? null;
  const key = JSON.stringify([sessionId, runId]);
  const revision = fileChangeMutationRevision(messages, runId);
  const current = useRef({ key, sessionId, runId });
  current.current = { key, sessionId, runId };
  const request = useRef(0);
  const [entry, setEntry] = useState<CardEntry>(() => ({
    key,
    card: cache?.get(key) ?? null,
    loading: false,
    error: false,
  }));
  const refresh = useCallback(async () => {
    const target = current.current;
    const id = ++request.current;
    if (!target.sessionId || !target.runId) return;
    setEntry((previous) => ({
      key: target.key,
      card: previous.key === target.key ? previous.card : (cache?.get(target.key) ?? null),
      loading: true,
      error: false,
    }));
    try {
      const card = await services.getFileChanges({
        sessionId: target.sessionId,
        runId: target.runId,
      });
      if (id !== request.current || target.key !== current.current.key) return;
      if (card.sessionId !== target.sessionId || card.runId !== target.runId)
        throw new Error('file-change-identity-mismatch');
      // 缓存放在虚拟行外；滚出视口再挂载时不先移除卡片，避免消息高度闪动。
      if (cache) {
        cache.delete(target.key);
        cache.set(target.key, card);
        if (cache.size > CARD_CACHE_LIMIT) cache.delete(cache.keys().next().value!);
      }
      setEntry({ key: target.key, card, loading: false, error: false });
    } catch {
      if (id !== request.current || target.key !== current.current.key) return;
      setEntry((previous) => ({
        key: target.key,
        card: previous.key === target.key ? previous.card : (cache?.get(target.key) ?? null),
        loading: false,
        error: true,
      }));
    }
  }, [services, cache]);

  useEffect(() => {
    if (sessionId && runId) void refresh();
    return () => {
      request.current += 1;
    };
  }, [key, sessionId, runId, revision, refresh]);

  useEffect(
    () =>
      services.onChatEvent((event) => {
        const target = current.current;
        if (
          event.type === 'run-finished' &&
          event.sessionId === target.sessionId &&
          event.runId === target.runId
        )
          void refresh();
      }),
    [services, refresh],
  );

  return {
    card: entry.key === key ? entry.card : (cache?.get(key) ?? null),
    loading: entry.key === key && entry.loading,
    error: entry.key === key && entry.error,
    identity: sessionId && runId ? { sessionId, runId } : null,
    refresh,
  };
}
