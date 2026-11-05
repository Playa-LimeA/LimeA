import { useEffect, useState } from 'react';
import type { TerminalApi, UserTerminal } from '../../../../../shared/contracts/terminal';

/** Read only while the board is visible; never display another session's terminals. */
export function useTerminalStatus(
  services: TerminalApi,
  sessionId: string | null,
  enabled: boolean,
) {
  const [entry, setEntry] = useState<{ sessionId: string; items: UserTerminal[] } | null>(null);
  useEffect(() => {
    if (!enabled || !sessionId) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = await services.terminalRequest({ action: 'list', sessionId });
        if (live)
          setEntry({
            sessionId,
            items: (result.terminals ?? []).filter((item) => item.status !== 'closed'),
          });
      } catch {
        if (live) setEntry(null);
      }
      if (live) timer = setTimeout(() => void poll(), 1000);
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [services, sessionId, enabled]);
  return entry?.sessionId === sessionId ? entry.items : [];
}
