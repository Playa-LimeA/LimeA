import { useEffect, useState } from 'react';
import type { BrowserApi } from '../../../../../shared/contracts/browser';
import { browserStatus } from './browser-status';

export function useBrowserStatus(services: BrowserApi, sessionId: string | null, enabled: boolean) {
  const [entry, setEntry] = useState<{
    sessionId: string;
    page: ReturnType<typeof browserStatus>;
  } | null>(null);
  useEffect(() => {
    if (!enabled || !sessionId) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const reply = await services.browserRequest({ action: 'list', sessionId });
        if (live) setEntry({ sessionId, page: browserStatus(reply, sessionId) });
      } catch {
        if (live) setEntry(null);
      }
      if (live) timer = setTimeout(() => void poll(), 500);
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
      setEntry(null);
    };
  }, [services, sessionId, enabled]);
  return enabled && entry?.sessionId === sessionId ? entry.page : null;
}
