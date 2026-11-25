import { useCallback, useEffect, useState } from 'react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import {
  isTeamDirectSession,
  type TeamDirectSummary,
} from '../../../../shared/contracts/team-direct';

export function useTeamDirectChats(services: DesktopApi, active: boolean) {
  const [summaries, setSummaries] = useState<Record<string, TeamDirectSummary>>({});
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    if (!active) {
      // 另一入口可能为同一个角色建立了首条会话；重新进入后以新摘要为准。
      setLoaded(false);
      setLoadError(false);
      return;
    }
    let current = true;
    void services
      .listTeamDirectChats()
      .then((items) => {
        if (current) {
          setSummaries(Object.fromEntries(items.map((item) => [item.characterId, item])));
          setLoaded(true);
          setLoadError(false);
        }
      })
      .catch(() => {
        if (current) setLoadError(true);
      });
    return () => {
      current = false;
    };
  }, [active, services, revision]);
  useEffect(() => {
    if (!active) return;
    return services.onChatEvent((event) => {
      if (
        (event.type === 'team-notice-started' ||
          event.type === 'team-letter-delivered' ||
          event.type === 'run-finished' ||
          event.type === 'run-unconfirmed') &&
        isTeamDirectSession(event.sessionId)
      )
        refresh();
    });
  }, [active, services, refresh]);
  return { summaries, refresh, loadError, loading: !loaded && !loadError };
}
