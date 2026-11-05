import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CharacterMarketProblem } from '../../../../shared/contracts/character-market';

export function useMarketFeedback(problem?: CharacterMarketProblem, cachedAt?: number) {
  const { t, i18n } = useTranslation('shell');
  const [now, setNow] = useState(() => Date.now());
  const retryAt = problem?.kind === 'rate-limit' ? problem.retryAt : 0;
  useEffect(() => {
    if (problem) console.warn('[角色商店] GitHub 社区读取失败', problem);
  }, [problem]);
  useEffect(() => {
    if (!retryAt || retryAt <= now) return;
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.min(2_147_483_647, Math.max(1, retryAt - Date.now())),
    );
    return () => clearTimeout(timer);
  }, [retryAt, now]);
  let message = '';
  if (problem?.kind === 'rate-limit') {
    message = t('settings.marketRateLimited', {
      time: new Intl.DateTimeFormat(i18n.language, {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }).format(new Date(retryAt)),
    });
  } else if (problem?.kind === 'network') message = t('settings.marketNetworkFailed');
  else if (problem?.kind === 'http')
    message = t('settings.marketRequestFailed', { status: problem.status });
  else if (problem?.kind === 'invalid-response') message = t('settings.marketResponseInvalid');
  if (message && cachedAt !== undefined) message = t('settings.marketCachedFallback', { message });
  return { message, retryBlocked: retryAt > now };
}
