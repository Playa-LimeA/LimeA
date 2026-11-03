import { useEffect, useState } from 'react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { AgentSnapshot } from '../../../../shared/contracts/subagents';

const empty: AgentSnapshot = { tasks: [], waiting: false, cursor: 0 };
export function useSubagents(services: DesktopApi, sessionId: string | null, enabled: boolean) {
  const [entry, setEntry] = useState<{ sessionId: string; snapshot: AgentSnapshot } | null>(null);
  useEffect(() => {
    if (!sessionId || !enabled) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const snapshot = (await services.subagentRequest({
          action: 'list',
          sessionId,
        })) as AgentSnapshot;
        if (!disposed) setEntry({ sessionId, snapshot });
      } catch {
        /* Keep the last durable projection during a transient bridge failure. */
      }
      if (!disposed) timer = setTimeout(() => void refresh(), 1500);
    };
    void refresh();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [services, sessionId, enabled]);
  return enabled && entry?.sessionId === sessionId ? entry.snapshot : empty;
}
