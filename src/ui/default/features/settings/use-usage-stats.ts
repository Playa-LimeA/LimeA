import { useEffect, useReducer, useState } from 'react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { UsageStatsRange, UsageStatsSnapshot } from '../../../../shared/contracts/usage-stats';

export type UsageServices = Pick<DesktopApi, 'getUsageStats'>;

interface UsageStatsState {
  snapshot: UsageStatsSnapshot | null;
  loading: boolean;
  failed: boolean;
}

export function useUsageStats(
  services: UsageServices,
  range: UsageStatsRange,
  { includeFavoriteCharacters = false } = {},
) {
  const [state, setState] = useState<UsageStatsState>({
    snapshot: null,
    loading: true,
    failed: false,
  });
  const [revision, refresh] = useReducer((value: number) => value + 1, 0);
  useEffect(() => {
    let current = true;
    setState((previous) => ({
      snapshot: previous.snapshot?.range === range ? previous.snapshot : null,
      loading: true,
      failed: false,
    }));
    void services
      .getUsageStats({ range, ...(includeFavoriteCharacters && { includeFavoriteCharacters }) })
      .then(
        (snapshot) => {
          if (current) setState({ snapshot, loading: false, failed: false });
        },
        () => {
          if (current) setState((previous) => ({ ...previous, failed: true, loading: false }));
        },
      );
    return () => {
      current = false;
    };
  }, [services, range, revision, includeFavoriteCharacters]);
  return { ...state, refresh };
}
