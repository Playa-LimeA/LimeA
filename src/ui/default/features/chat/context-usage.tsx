import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChatApi } from '../../../../shared/contracts/chat';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip';

export function ContextUsage({
  services,
  sessionId,
  runId,
  revision,
  modelId,
  contextWindow,
}: {
  services: Pick<ChatApi, 'listModelAttempts'>;
  sessionId: string | null;
  runId: string | null;
  revision: number;
  modelId: string | null;
  contextWindow: number | null;
}) {
  const { t, i18n } = useTranslation('shell');
  const [usage, setUsage] = useState<{
    sessionId: string;
    runId: string;
    modelId: string;
    input: number;
    output: number | null;
  } | null>(null);
  useEffect(() => {
    let active = true;
    setUsage(null);
    if (sessionId && runId) {
      void services
        .listModelAttempts({ sessionId, runId })
        .then((attempts) => {
          const latest = attempts.findLast(
            (item) => item.status === 'succeeded' && item.usage?.inputTokens != null,
          );
          if (active && latest?.usage?.inputTokens != null)
            setUsage({
              sessionId,
              runId,
              modelId: latest.modelId,
              input: latest.usage.inputTokens,
              output: latest.usage.outputTokens,
            });
        })
        .catch(() => {
          if (active) setUsage(null);
        });
    }
    return () => {
      active = false;
    };
  }, [services, sessionId, runId, revision]);
  const current =
    usage?.sessionId === sessionId && usage.runId === runId && usage.modelId === modelId
      ? usage
      : null;
  const used = current ? current.input + (current.output ?? 0) : null;
  const formatted = (n: number) =>
    new Intl.NumberFormat(i18n.resolvedLanguage, {
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(n);
  const label =
    used === null
      ? t('chat.contextUsageUnknown')
      : contextWindow
        ? t('chat.contextUsageValue', {
            used: formatted(used),
            total: formatted(contextWindow),
            percent: ((used / contextWindow) * 100).toFixed(1),
          })
        : t('chat.contextUsageNoWindow', { used: formatted(used) });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" className="cy-composer__context-usage" aria-label={label}>
          {label}
        </button>
      </TooltipTrigger>
      <TooltipContent>
        {current && !contextWindow
          ? t('chat.contextUsageNoWindowHint')
          : current?.output === null
            ? t('chat.contextUsageInputOnly')
            : t('chat.contextUsageHint')}
      </TooltipContent>
    </Tooltip>
  );
}
