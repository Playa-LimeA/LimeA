import { Fragment, lazy, Suspense, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BarChart3, RefreshCcw } from 'lucide-react';
import {
  usageStatsRangeSchema,
  type UsageStatsRange,
  type UsageStatsSnapshot,
} from '../../../../shared/contracts/usage-stats';
import { useUsageStats, type UsageServices } from './use-usage-stats';
import { Select } from '../../components/ui/select';
import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { buildUsageChartData, formatTokenCompact } from './usage-stats-view-model.ts';

// 图表库初始化开销较大，且设置页打开时并不一定看图，这里按需加载两个图表模块。
const UsageTrendChart = lazy(() =>
  import('./usage-charts.tsx').then((module) => ({ default: module.UsageTrendChart })),
);
const UsageModelPieChart = lazy(() =>
  import('./usage-charts.tsx').then((module) => ({ default: module.UsageModelPieChart })),
);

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
  // 全量快照驱动总览条；范围快照驱动趋势图与占比图。
  const lifetime = useUsageStats(services, 'all');
  const [range, setRange] = useState<UsageStatsRange>('7d');
  const [trendMode, setTrendMode] = useState<'bar' | 'line'>('bar');
  const scoped = useUsageStats(services, range);
  const snapshot = scoped.snapshot;
  const chart = useMemo(
    () => snapshot && buildUsageChartData(snapshot, t('settings.usage_otherModels')),
    [snapshot, t],
  );
  return (
    <section className="settings-page usage-settings-page">
      <div className="settings-page-content">
        <header className="settings-page-header">
          <h1>{t('settings.usage')}</h1>
          <p>{t('settings.usageDescription')}</p>
        </header>
        <h2 className="settings-preference-heading">
          <ScrapbookIcon name="usage-stats" fallback={BarChart3} />
          {t('settings.usage_lifetimeSection')}
        </h2>
        <LifetimeSummaryStrip snapshot={lifetime.snapshot} />
        {lifetime.failed && (
          <p className="command-setting-note">{t('settings.usage_loadFailed')}</p>
        )}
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
              <ScrapbookIcon name="retry-reply" fallback={RefreshCcw} className="size-icon-md" />
            </button>
          </div>
        </div>
        {scoped.failed && <p className="command-setting-note">{t('settings.usage_loadFailed')}</p>}
        {scoped.loading && !snapshot && (
          <p className="command-setting-note">{t('settings.usage_loading')}</p>
        )}
        {!scoped.loading && chart?.total === 0 && (
          <p className="command-setting-note">{t('settings.usage_empty')}</p>
        )}
        {chart && chart.total > 0 && (
          <>
            <ChartSuspense>
              <UsageTrendChart mode={trendMode} chart={chart} />
            </ChartSuspense>
            <ChartSuspense>
              <UsageModelPieChart chart={chart} />
            </ChartSuspense>
          </>
        )}
      </div>
    </section>
  );
}
