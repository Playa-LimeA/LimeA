import { useCallback, useEffect, useRef, useState } from 'react';
import type { DesktopApi } from '../../../../../shared/contracts/app';
import type { TodoItem } from '../../../../../shared/contracts/tools/todo';
import type { StatusTodo } from './status-panel-placeholder';

/**
 * 读取当前会话的待办清单。
 *
 * 面板打开、切换会话、窗口重新获得焦点、以及**本轮出现新的待办分片**时各刷新一次。
 * 最后一条是主场景：模型在一轮里可以改好几次待办，等整轮结束才刷会让面板一直是旧进度。
 * revision 由调用方从消息里的 Todo 工具分片算出（见 workspace-page），
 * 只统计终态，避免流式过程中每个 delta 都触发一次查询。
 * 结果连同所属会话一起存，切换会话时立刻视为「还没数据」，不会短暂串台。
 */
export function useSessionTodos(
  services: DesktopApi,
  sessionId: string | null | undefined,
  enabled: boolean,
  revision: string,
): StatusTodo[] {
  const [entry, setEntry] = useState<{ sessionId: string; todos: TodoItem[] } | null>(null);
  const requestId = useRef(0);
  const idRef = useRef(sessionId);
  idRef.current = sessionId;

  const refresh = useCallback(async () => {
    if (!sessionId) return;
    const current = ++requestId.current;
    try {
      const next = await services.listSessionTodos(sessionId);
      // 只接受最后一次请求的结果，避免切会话时旧响应覆盖新会话。
      if (current === requestId.current && idRef.current === sessionId)
        setEntry({ sessionId, todos: next });
    } catch {
      // 读取失败保持上一次结果：面板照旧显示，不闪成空态。
    }
  }, [services, sessionId]);

  useEffect(() => {
    if (!enabled || !sessionId) return;
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [enabled, sessionId, refresh]);

  // 本轮里每写出一次待办就重查：待办分片的终态一旦变化，revision 就会变。
  useEffect(() => {
    if (enabled && sessionId && revision) void refresh();
  }, [enabled, revision, sessionId, refresh]);

  if (!entry || entry.sessionId !== sessionId) return [];
  return entry.todos.map((todo) => ({ id: todo.id, label: todo.content, state: todo.state }));
}
