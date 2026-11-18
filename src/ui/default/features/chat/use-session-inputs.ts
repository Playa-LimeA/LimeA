import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatApi, ChatMessage } from '../../../../shared/contracts/chat';
import type {
  DeliveredSteer,
  SessionInputQueue,
  SessionInputRequest,
  SessionInputResult,
} from '../../../../shared/contracts/session-inputs';

type Services = Pick<ChatApi, 'sessionInput' | 'onChatEvent'>;
type Action = SessionInputRequest extends infer R
  ? R extends { sessionId: string }
    ? Omit<R, 'sessionId'>
    : never
  : never;

/**
 * 输入框队列的界面状态：快照由后台事实决定，收到变化通知或动作回执后重读，不按定时器推测。
 * 回执迟到时只更新原会话，不覆盖用户切换后的会话。
 */
export function useSessionInputs(
  services: Services,
  sessionId: string | null,
  active: boolean,
  onChange: (queue: SessionInputQueue) => void,
) {
  const [queue, setQueue] = useState<SessionInputQueue | null>(null);
  const [failed, setFailed] = useState(false);
  const current = useRef(sessionId);
  current.current = sessionId;
  const revision = useRef(-1);
  const changed = useRef(onChange);
  changed.current = onChange;
  const accept = useCallback((target: string, next: SessionInputQueue) => {
    if (current.current !== target) return;
    // 只接受不旧于当前展示的快照，乱序回执不回退界面。
    if (next.revision < revision.current) return;
    revision.current = next.revision;
    setQueue(next);
  }, []);
  const refresh = useCallback(async () => {
    const target = current.current;
    if (!target) return null;
    try {
      const result = await services.sessionInput({ action: 'snapshot', sessionId: target });
      accept(target, result.queue);
      return result.queue;
    } catch {
      return null;
    }
  }, [accept, services]);

  useEffect(() => {
    revision.current = -1;
    setQueue(null);
    setFailed(false);
    if (!sessionId || !active) return;
    void refresh();
    return services.onChatEvent((event) => {
      if (event.type !== 'session-inputs-changed' || event.sessionId !== current.current) return;
      void refresh().then((next) => {
        if (next) changed.current(next);
      });
    });
  }, [sessionId, active, refresh, services]);

  const act = useCallback(
    async (action: Action): Promise<SessionInputResult | null> => {
      const target = current.current;
      if (!target) return null;
      setFailed(false);
      try {
        const result = await services.sessionInput({
          ...action,
          sessionId: target,
        } as SessionInputRequest);
        accept(target, result.queue);
        return result;
      } catch {
        if (current.current === target) setFailed(true);
        return null;
      }
    },
    [accept, services],
  );

  return { queue, failed, act, refresh };
}

/** 运行中的引导来自队列快照，结束后的来自消息记录；按输入身份合并，不重复展示。 */
export function withSteers(
  messages: ChatMessage[],
  live: readonly DeliveredSteer[] | undefined,
): ChatMessage[] {
  if (!live?.length) return messages;
  return messages.map((message) => {
    if (message.role !== 'assistant') return message;
    const own = live.filter((steer) => steer.runId === message.runId);
    if (!own.length) return message;
    const merged = new Map((message.steers ?? []).map((steer) => [steer.inputId, steer]));
    for (const steer of own) merged.set(steer.inputId, steer);
    return {
      ...message,
      steers: [...merged.values()].sort(
        (a, b) =>
          (a.beforePartOrdinal ?? Infinity) - (b.beforePartOrdinal ?? Infinity) ||
          a.sequence - b.sequence,
      ),
    };
  });
}
