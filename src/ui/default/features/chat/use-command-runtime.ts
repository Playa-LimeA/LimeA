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
      try {
        const snapshot = await services.commandRuntime({ action: 'snapshot', sessionId });
        if (live) setEntry({ sessionId, snapshot });
      } catch {
        if (live) setEntry(null);
      }
      if (live) timer = setTimeout(() => void poll(), 500);
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [services, sessionId, active]);
  return entry?.sessionId === sessionId ? entry.snapshot : empty;
}
