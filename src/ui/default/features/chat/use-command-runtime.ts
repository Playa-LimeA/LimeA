import { useEffect, useState } from 'react';
import type {
  CommandRuntimeApi,
  CommandRuntimeSnapshot,
} from '../../../../shared/contracts/command-runtime';
const empty: CommandRuntimeSnapshot = {
  records: [],
  runId: null,
  waiting: false,
  queued: [],
  instructions: [],
  deliveredExecutionIds: [],
  failedRunExecutionIds: [],
};
export function useCommandRuntime(
  services: CommandRuntimeApi,
  sessionId: string | null,
  active: boolean,
  running = false,
) {
  const [entry, setEntry] = useState<{
    sessionId: string;
    snapshot: CommandRuntimeSnapshot;
  } | null>(null);
  useEffect(() => {
    if (!sessionId || !active) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      let delay = running ? 500 : 5000;
      try {
        const snapshot = await services.commandRuntime({ action: 'snapshot', sessionId });
        if (
          snapshot.runId ||
          snapshot.records.some((r) => ['prepared', 'running', 'stopping'].includes(r.status))
        )
          delay = 500;
        if (live) setEntry({ sessionId, snapshot });
      } catch {
        if (live) setEntry(null);
      }
      if (live) timer = setTimeout(() => void poll(), delay);
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [services, sessionId, active, running]);
  return entry?.sessionId === sessionId ? entry.snapshot : empty;
}
