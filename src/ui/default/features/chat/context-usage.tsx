import { Progress } from 'antd';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChatApi, ChatMessage } from '../../../../shared/contracts/chat';
import type { SessionCacheUsage } from '../../../../shared/contracts/model-attempts';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip';
import {
  currentContextUsage,
  contextUsageBreakdown,
  findContextUsagePoint,
  type ContextUsagePoint,
} from '../../../../shared/context-usage';

export function ContextUsage({
  services,
  sessionId,
  runId,
  revision,
  modelId,
  contextWindow,
  messages,
  running,
}: {
  services: Pick<ChatApi, 'listModelAttempts' | 'getSessionCacheUsage'>;
  sessionId: string | null;
  runId: string | null;
  revision: number;
  modelId: string | null;
  contextWindow: number | null;
  messages: readonly ChatMessage[];
  running: boolean;
}) {
  const { t, i18n } = useTranslation('shell');
  const previousRunId =
    messages.findLast(
      (message) =>
        message.role === 'assistant' && message.status === 'complete' && message.runId !== runId,
    )?.runId ?? null;
  const [usage, setUsage] = useState<{
    sessionId: string;
    modelId: string | null;
    current: ContextUsagePoint | null;
    previous: ContextUsagePoint | null;
  } | null>(null);
  const [cache, setCache] = useState<{
    sessionId: string;
    usage: SessionCacheUsage | null;
  } | null>(null);
  useEffect(() => {
    let active = true;
    // 只读本会话主请求；读取失败时保留上一次的值，不显示错误。
    if (sessionId)
      void services
        .getSessionCacheUsage({ sessionId })
        .then((usage) => {
          if (active) setCache({ sessionId, usage });
        })
        .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [services, sessionId, revision]);
  useEffect(() => {
    let active = true;
    const load = async (targetRunId: string | null): Promise<ContextUsagePoint | null> => {
      if (!sessionId || !targetRunId || !modelId) return null;
      try {
        const attempts = await services.listModelAttempts({ sessionId, runId: targetRunId });
        return findContextUsagePoint(targetRunId, modelId, attempts);
      } catch {
        return null;
      }
    };
    if (sessionId) {
      void Promise.all([load(runId), load(previousRunId)]).then(([current, previous]) => {
        if (active) setUsage({ sessionId, modelId, current, previous });
      });
    }
    return () => {
      active = false;
    };
  }, [services, sessionId, runId, previousRunId, modelId, revision]);
  if (!runId) return null;
  const sameSession = usage?.sessionId === sessionId && usage.modelId === modelId ? usage : null;
  const current = sameSession?.current?.runId === runId ? sameSession.current : null;
  const previous =
    sameSession?.previous?.runId === previousRunId
      ? sameSession.previous
      : sameSession?.current?.runId === previousRunId
        ? sameSession.current
        : null;
  const base = current ?? previous;
  const calculation = base
    ? currentContextUsage({ base, activeRunId: runId, running, messages })
    : null;
  const used = calculation?.used ?? null;
  const formatted = (n: number) =>
    new Intl.NumberFormat(i18n.resolvedLanguage, {
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(n);
  const label =
    used === null
      ? t('chat.contextUsageUnknown')
      : contextWindow
        ? t(calculation?.estimated ? 'chat.contextUsageEstimate' : 'chat.contextUsageValue', {
            used: formatted(used),
            total: formatted(contextWindow),
            percent: ((used / contextWindow) * 100).toFixed(1),
          })
        : t(
            calculation?.estimated
              ? 'chat.contextUsageEstimateNoWindow'
              : 'chat.contextUsageNoWindow',
            { used: formatted(used) },
          );
  const percent = used !== null && contextWindow ? Math.min(100, (used / contextWindow) * 100) : 0;
  const breakdown = base && used !== null ? contextUsageBreakdown(base, used) : [];
  const cacheUsage = cache?.sessionId === sessionId ? cache.usage : null;
  const cacheHitRate =
    cacheUsage && cacheUsage.inputTokens > 0
      ? Math.min(1, cacheUsage.cacheReadTokens / cacheUsage.inputTokens)
      : null;
  const amount =
    used === null
      ? t('chat.contextUsageAmountUnknown')
      : contextWindow
        ? t('chat.contextUsageAmount', {
            used: formatted(used),
            total: formatted(contextWindow),
            percent: ((used / contextWindow) * 100).toFixed(1),
          })
        : t('chat.contextUsageAmountNoWindow', { used: formatted(used) });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="cy-composer__context-usage"
          aria-label={label}
          data-context-state={
            used === null || !contextWindow
              ? 'unknown'
              : calculation?.estimated
                ? 'estimated'
                : 'measured'
          }
        >
          <Progress
            aria-hidden="true"
            type="circle"
            size={16}
            strokeWidth={12}
            strokeColor="currentColor"
            railColor="var(--border)"
            percent={percent}
            status="normal"
            showInfo={false}
          />
        </button>
      </TooltipTrigger>
      <TooltipContent
        className="cy-composer__context-panel"
        side="top"
        sideOffset={8}
        collisionPadding={12}
        hideArrow
      >
        <div className="cy-composer__context-tooltip">
          <div className="cy-composer__context-tooltip-heading">
            <span>{t('chat.contextUsageTitle')}</span>
            <span className="cy-composer__context-tooltip-amount">{amount}</span>
          </div>
          {breakdown.length ? (
            <div className="cy-composer__context-bar" aria-hidden="true">
              {breakdown.map((item, index) => (
                <span
                  key={item.key}
                  className={`cy-composer__context-color-${index}`}
                  style={{ width: `${(item.percentage * percent) / 100}%` }}
                />
              ))}
            </div>
          ) : (
            <Progress
              aria-hidden="true"
              percent={percent}
              showInfo={false}
              strokeColor="var(--primary-ink)"
              railColor="var(--surface-hover)"
              size="small"
            />
          )}
          {breakdown.length > 0 && (
            <div className="cy-composer__context-breakdown">
              {breakdown.map((item, index) => (
                <div className="cy-composer__context-breakdown-row" key={item.key}>
                  <span
                    className={`cy-composer__context-breakdown-dot cy-composer__context-color-${index}`}
                  />
                  <span>{t(`chat.contextBreakdown.${item.key}`)}</span>
                  <span className="cy-composer__context-breakdown-percent">
                    {item.percentage.toFixed(1)}%
                  </span>
                </div>
              ))}
            </div>
          )}
          {calculation?.estimated && (
            <span className="cy-composer__context-tooltip-status">
              {t('chat.contextUsageEstimatedStatus')}
            </span>
          )}
          {calculation?.estimated && (
            <span className="cy-composer__context-tooltip-hint">
              {t('chat.contextUsageEstimateHint')}
            </span>
          )}
          {base?.output === null && (
            <span className="cy-composer__context-tooltip-hint">
              {t('chat.contextUsageInputOnly')}
            </span>
          )}
          {base && !contextWindow && (
            <span className="cy-composer__context-tooltip-hint">
              {t('chat.contextUsageNoWindowHint')}
            </span>
          )}
          {cacheHitRate !== null && (
            <div className="cy-composer__context-cache">
              <span>{t('chat.contextCacheHitRate')}</span>
              <span className="cy-composer__context-cache-value">
                {(cacheHitRate * 100).toFixed(1)}%
              </span>
            </div>
          )}
        </div>
      </TooltipContent>
    </Tooltip>
  );
}
