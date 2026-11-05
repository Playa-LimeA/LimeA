import { Fragment, lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BarChart3, RefreshCcw } from 'lucide-react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import {
  usageStatsRangeSchema,
  type UsageStatsRange,
  type UsageStatsSnapshot,
} from '../../../../shared/contracts/usage-stats';
import { UsageHeatmap } from './usage-heatmap.tsx';
import { Select } from '../../components/ui/select';
import { formatTokenCompact, type UsageDayPoint } from './usage-stats-view-model.ts';

// 图表库初始化开销较大，且设置页打开时并不一定看图，这里按需加载两个图表模块。
const UsageTrendChart = lazy(() =>
  import('./usage-charts.tsx').then((module) => ({ default: module.UsageTrendChart })),
);
const UsageModelPieChart = lazy(() =>
  import('./usage-charts.tsx').then((module) => ({ default: module.UsageModelPieChart })),
);

type UsageServices = Pick<DesktopApi, 'getUsageStats'>;

interface UsageStatsState {
  snapshot: UsageStatsSnapshot | null;
  loading: boolean;
  failed: boolean;
}

/** 拉取指定范围的用量快照；范围切换和刷新共用同一个加载状态。 */
function useUsageStats(services: UsageServices, range: UsageStatsRange) {
  const [state, setState] = useState<UsageStatsState>({
    snapshot: null,
    loading: true,
    failed: false,
  });
  const load = useCallback(() => {
    let current = true;
    setState((previous) => ({ snapshot: previous.snapshot, loading: true, failed: false }));
    services
      .getUsageStats({ range })
      .then((snapshot) => {
        if (current) setState({ snapshot, loading: false, failed: false });
      })
      .catch(() => {
        if (current) setState((previous) => ({ ...previous, loading: false, failed: true }));
      });
    return () => {
      current = false;
    };
  }, [services, range]);
  useEffect(() => load(), [load]);
  return { ...state, refresh: load };
}

function formatPercent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

/** 生命周期总览条：五项核心指标，取自全量历史快照。 */
function LifetimeSummaryStrip({ snapshot }: { snapshot: UsageStatsSnapshot | null }) {
  const { t } = useTranslation('shell');
  const items = [
    {
      label: t('settings.usage_lifetimeTotal'),
      value: snapshot ? formatTokenCompact(snapshot.summary.totalTokens) : '--',
    },
    {
      label: t('settings.usage_lifetimePeakDay'),
      value: snapshot ? formatTokenCompact(snapshot.summary.peakDayTokens) : '--',
    },
    {
      label: t('settings.usage_activeDays'),
      value: snapshot ? `${snapshot.summary.activeDays}` : '--',
    },
    {
      label: t('settings.usage_longestStreak'),
      value: snapshot ? `${snapshot.summary.longestStreakDays}` : '--',
    },
    {
      label: t('settings.usage_cacheHitRate'),
      value: snapshot ? formatPercent(snapshot.summary.cacheHitRate) : '--',
    },
  ];
  return (
    <section className="usage-summary-strip">
      {items.map((item, index) => (
        <Fragment key={item.label}>
          {index > 0 && <div aria-hidden="true" className="usage-summary-divider" />}
          <div className="usage-summary-item">
            <div className="usage-summary-value">{item.value}</div>
            <div className="usage-summary-label">{item.label}</div>
          </div>
        </Fragment>
      ))}
    </section>
  );
}

function ChartSuspense({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation('shell');
  return (
    <Suspense
      fallback={<p className="command-setting-note">{t('settings.usage_chartsLoading')}</p>}
    >
      {children}
    </Suspense>
  );
}

export function UsageSettingsPage({ services }: { services: UsageServices }) {
  const { t } = useTranslation('shell');
  // 全量快照驱动总览条与热力图；范围快照驱动趋势图与占比图。
  const lifetime = useUsageStats(services, 'all');
  const [range, setRange] = useState<UsageStatsRange>('7d');
  const [trendMode, setTrendMode] = useState<'bar' | 'line'>('bar');
  const scoped = useUsageStats(services, range);
  const empty = !scoped.loading && scoped.snapshot && scoped.snapshot.summary.totalRequests === 0;
  const snapshot = scoped.snapshot;
  const showCharts = snapshot && !empty && snapshot.summary.totalTokens > 0;
  // 热力图按天取数：全量快照的每日模型序列折算成当月累计 token。
  const heatDays = useMemo<UsageDayPoint[]>(
    () =>
      (lifetime.snapshot?.dailyModelUsage ?? []).map((day) => ({
        iso: day.date,
        tokens: day.models.reduce((sum, model) => sum + model.totalTokens, 0),
      })),
    [lifetime.snapshot],
  );
  return (
    <section className="settings-page">
      <div className="settings-page-content">
        <header className="settings-page-header">
          <h1>{t('settings.usage')}</h1>
          <p>{t('settings.usageDescription')}</p>
        </header>
        <h2 className="settings-preference-heading">
          <BarChart3 aria-hidden="true" />
          {t('settings.usage_lifetimeSection')}
        </h2>
        <LifetimeSummaryStrip snapshot={lifetime.snapshot} />
        {lifetime.failed && (
          <p className="command-setting-note">{t('settings.usage_loadFailed')}</p>
        )}
        {!lifetime.loading && <UsageHeatmap days={heatDays} />}
        <div className="usage-range-row">
          <h3 className="usage-section-title">{t('settings.usage_rangeSection')}</h3>
          <div
            className="usage-range-tabs"
            role="tablist"
            aria-label={t('settings.usage_rangeSection')}
          >
            {usageStatsRangeSchema.options
              .filter((option) => option !== 'all')
              .map((option) => (
                <button
                  key={option}
                  type="button"
                  role="tab"
                  aria-selected={range === option}
                  className="usage-range-tab"
                  data-selected={range === option ? 'true' : undefined}
                  onClick={() => setRange(option)}
                >
                  {t(`settings.usage_range_${option}`)}
                </button>
              ))}
          </div>
          <div className="usage-range-actions">
            <Select
              aria-label={t('settings.usage_chartType')}
              className="usage-chart-type"
              onValueChange={setTrendMode}
              options={[
                { value: 'bar', label: t('settings.usage_chartTypeBar') },
                { value: 'line', label: t('settings.usage_chartTypeLine') },
              ]}
              value={trendMode}
            />
            <button
              aria-label={t('settings.usage_refresh')}
              className="usage-refresh-button"
              disabled={scoped.loading || lifetime.loading}
              onClick={() => {
                lifetime.refresh();
                scoped.refresh();
              }}
              title={t('settings.usage_refresh')}
              type="button"
            >
              <RefreshCcw aria-hidden="true" className="size-icon-md" />
            </button>
          </div>
        </div>
        {scoped.failed && <p className="command-setting-note">{t('settings.usage_loadFailed')}</p>}
        {scoped.loading && !snapshot && (
          <p className="command-setting-note">{t('settings.usage_loading')}</p>
        )}
        {empty && <p className="command-setting-note">{t('settings.usage_empty')}</p>}
        {showCharts && snapshot && (
          <>
            <ChartSuspense>
              <UsageTrendChart mode={trendMode} snapshot={snapshot} />
            </ChartSuspense>
            <ChartSuspense>
              <UsageModelPieChart snapshot={snapshot} />
            </ChartSuspense>
          </>
        )}
      </div>
    </section>
  );
}
