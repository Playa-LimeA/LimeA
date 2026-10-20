import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { UsageStatsSnapshot } from '../../../../shared/contracts/usage-stats';
import { formatTokenCompact } from './usage-stats-view-model.ts';

/** 图表序列配色；按模型排序循环取色，与占比图共用一套。 */
const MODEL_CHART_COLORS = [
  'var(--accent)',
  '#8b5cf6',
  '#f59e0b',
  '#10b981',
  '#3b82f6',
  '#ef4444',
] as const;

function modelColor(index: number): string {
  return MODEL_CHART_COLORS[index % MODEL_CHART_COLORS.length]!;
}

function modelLabel(modelId: string | null): string {
  return modelId ?? '—';
}

/** 趋势图展示用量最高的前六个模型，其余并入「其他」，避免图例不可读。 */
const TREND_MODEL_LIMIT = 6;

export function UsageTrendChart({ snapshot }: { snapshot: UsageStatsSnapshot }) {
  const { t } = useTranslation('shell');
  const { rows, series } = useMemo(() => {
    const topModels = snapshot.models.slice(0, TREND_MODEL_LIMIT);
    const rest = snapshot.models.slice(TREND_MODEL_LIMIT);
    const series = [
      ...topModels.map((model, index) => ({
        key: model.modelId ?? '__other__',
        label: modelLabel(model.modelId),
        color: modelColor(index),
      })),
      ...(rest.length
        ? [{ key: '__rest__', label: t('settings.usage_otherModels'), color: '#94a3b8' }]
        : []),
    ];
    const totalsByModel = new Map<string, number>();
    for (const model of snapshot.models)
      totalsByModel.set(model.modelId ?? '__other__', model.totalTokens);
    const rows = snapshot.dailyModelUsage.map((day) => {
      const row: Record<string, string | number> = { date: day.date };
      let total = 0;
      for (const entry of series) row[entry.key] = 0;
      for (const model of day.models) {
        const key = totalsByModel.has(model.modelId ?? '__other__')
          ? (model.modelId ?? '__other__')
          : '__rest__';
        row[key] = Number(row[key] ?? 0) + model.totalTokens;
        total += model.totalTokens;
      }
      row.total = total;
      return row;
    });
    return { rows, series };
  }, [snapshot, t]);
  if (rows.every((row) => Number(row.total) === 0)) return null;
  return (
    <section className="usage-chart-section">
      <h3 className="usage-section-title">{t('settings.usage_dailyChartTitle')}</h3>
      <div className="usage-chart-legend" role="list">
        {series.map((entry) => (
          <div key={entry.key} className="usage-chart-legend-item" role="listitem">
            <span className="usage-chart-legend-swatch" style={{ backgroundColor: entry.color }} />
            <span className="usage-chart-legend-label">{entry.label}</span>
          </div>
        ))}
      </div>
      <div className="usage-chart-body">
        <ResponsiveContainer width="100%" height={240}>
          <BarChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="var(--border)" />
            <XAxis
              dataKey="date"
              tickLine={false}
              axisLine={false}
              tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
              tickFormatter={(value: string) => value.slice(5)}
              minTickGap={24}
            />
            <YAxis
              width={48}
              tickLine={false}
              axisLine={false}
              tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
              tickFormatter={(value: number) => formatTokenCompact(value)}
            />
            <Tooltip
              cursor={{ fill: 'var(--muted)', opacity: 0.4 }}
              formatter={(value) => formatTokenCompact(Number(value))}
              labelFormatter={(label) => String(label)}
              contentStyle={{
                background: 'var(--popover)',
                border: '1px solid var(--border)',
                borderRadius: 8,
                fontSize: 12,
                color: 'var(--popover-foreground)',
              }}
            />
            {series.map((entry) => (
              <Bar key={entry.key} dataKey={entry.key} stackId="usage" fill={entry.color} />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}

export function UsageModelPieChart({ snapshot }: { snapshot: UsageStatsSnapshot }) {
  const { t } = useTranslation('shell');
  const slices = useMemo(() => {
    const topModels = snapshot.models.slice(0, TREND_MODEL_LIMIT);
    const restTokens = snapshot.models
      .slice(TREND_MODEL_LIMIT)
      .reduce((sum, model) => sum + model.totalTokens, 0);
    const list = topModels.map((model, index) => ({
      label: modelLabel(model.modelId),
      totalTokens: model.totalTokens,
      share: model.share,
      color: modelColor(index),
    }));
    if (restTokens > 0)
      list.push({
        label: t('settings.usage_otherModels'),
        totalTokens: restTokens,
        share: restTokens / Math.max(1, snapshot.summary.totalTokens),
        color: '#94a3b8',
      });
    return list;
  }, [snapshot, t]);
  if (slices.length === 0) return null;
  return (
    <section className="usage-chart-section">
      <h3 className="usage-section-title">{t('settings.usage_modelChartTitle')}</h3>
      <div className="usage-pie-layout">
        <div className="usage-pie-chart">
          <ResponsiveContainer width="100%" height={224}>
            <PieChart margin={{ top: 4, right: 4, bottom: 4, left: 4 }}>
              <Tooltip
                formatter={(value, _name, item) => {
                  const share = (item?.payload as { share?: number } | undefined)?.share ?? 0;
                  return `${formatTokenCompact(Number(value))} (${(share * 100).toFixed(1)}%)`;
                }}
                contentStyle={{
                  background: 'var(--popover)',
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  fontSize: 12,
                  color: 'var(--popover-foreground)',
                }}
              />
              <Pie
                data={slices}
                dataKey="totalTokens"
                nameKey="label"
                innerRadius="56%"
                outerRadius="86%"
                paddingAngle={slices.length > 1 ? 2 : 0}
                stroke="var(--background)"
                strokeWidth={2}
              >
                {slices.map((slice) => (
                  <Cell key={slice.label} fill={slice.color} />
                ))}
              </Pie>
            </PieChart>
          </ResponsiveContainer>
        </div>
        <div className="usage-pie-legend" role="list">
          {slices.map((slice) => (
            <div key={slice.label} className="usage-pie-legend-row" role="listitem">
              <span
                className="usage-chart-legend-swatch"
                style={{ backgroundColor: slice.color }}
              />
              <span className="usage-pie-legend-model">{slice.label}</span>
              <span className="usage-pie-legend-share">{(slice.share * 100).toFixed(1)}%</span>
              <span className="usage-pie-legend-tokens">
                {formatTokenCompact(slice.totalTokens)}
              </span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
