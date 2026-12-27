import { useMemo } from 'react';
import type { MouseEventHandler } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  XAxis,
  YAxis,
} from 'recharts';
import type { UsageStatsSnapshot } from '../../../../shared/contracts/usage-stats';
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
  type ChartTooltipContentProps,
} from '../../components/ui/chart';
import { useScrapbookTheme } from '../../theme/appearance-settings-context';
import { formatTokenCompact } from './usage-stats-view-model.ts';

/** 图表序列配色；按模型排序循环取色，与占比图共用一套。 */
const MODEL_CHART_COLORS = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-5)',
  'var(--chart-6)',
] as const;

const OTHER_MODEL_COLOR = 'var(--chart-other)';

function modelColor(index: number): string {
  return MODEL_CHART_COLORS[index % MODEL_CHART_COLORS.length]!;
}

function modelLabel(modelId: string | null): string {
  return modelId ?? '—';
}

/** 趋势图展示用量最高的前六个模型，其余并入「其他」，避免图例不可读。 */
const TREND_MODEL_LIMIT = 6;

const STACK_RADIUS = 3;

interface StackedBarShapeProps {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  fill?: string;
  payload?: Record<string, unknown>;
  dataKey?: string | number;
  onClick?: MouseEventHandler<SVGElement>;
  onMouseEnter?: MouseEventHandler<SVGElement>;
  onMouseLeave?: MouseEventHandler<SVGElement>;
  onMouseMove?: MouseEventHandler<SVGElement>;
}

/** 只给每列最上面的一段加顶部圆角，其余段保持直角，避免每段都变成胶囊。 */
function StackedBarShape({
  x = 0,
  y = 0,
  width = 0,
  height = 0,
  fill,
  payload,
  dataKey,
  keys,
  onClick,
  onMouseEnter,
  onMouseLeave,
  onMouseMove,
}: StackedBarShapeProps & { keys: readonly string[] }) {
  const interaction = {
    className: 'usage-bar-segment',
    onClick,
    onMouseEnter,
    onMouseLeave,
    onMouseMove,
  };
  if (width <= 0 || height <= 0) return null;
  if (!payload)
    return <rect {...interaction} fill={fill} height={height} width={width} x={x} y={y} />;
  const row = payload;
  const index = keys.indexOf(String(dataKey));
  const isTop = index >= 0 && keys.slice(index + 1).every((key) => !Number(row[key] ?? 0));
  if (!isTop)
    return <rect {...interaction} fill={fill} height={height} width={width} x={x} y={y} />;
  const radius = Math.min(STACK_RADIUS, width / 2, height);
  return (
    <path
      {...interaction}
      d={[
        `M${x},${y + height}`,
        `L${x},${y + radius}`,
        `Q${x},${y} ${x + radius},${y}`,
        `L${x + width - radius},${y}`,
        `Q${x + width},${y} ${x + width},${y + radius}`,
        `L${x + width},${y + height}`,
        'Z',
      ].join(' ')}
      fill={fill}
    />
  );
}

export function UsageTrendChart({
  mode = 'bar',
  snapshot,
}: {
  mode?: 'bar' | 'line';
  snapshot: UsageStatsSnapshot;
}) {
  const { t } = useTranslation('shell');
  const scrapbook = useScrapbookTheme();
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
        ? [{ key: '__rest__', label: t('settings.usage_otherModels'), color: OTHER_MODEL_COLOR }]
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
  const config: ChartConfig = Object.fromEntries(
    series.map((entry) => [entry.key, { label: entry.label, color: entry.color }]),
  );
  const seriesKeys = series.map((entry) => entry.key);
  if (rows.every((row) => Number(row.total) === 0)) return null;
  return (
    <section className="usage-chart-section">
      <h3 className="usage-section-title">{t('settings.usage_dailyChartTitle')}</h3>
      <div className="usage-chart-legend" role="list">
        {series.map((entry) => (
          <div key={entry.key} className="usage-chart-legend-item" role="listitem">
            <span className="usage-chart-legend-swatch" style={{ backgroundColor: entry.color }} />
            <span className="usage-chart-legend-label" title={entry.label}>
              {entry.label}
            </span>
          </div>
        ))}
      </div>
      <ChartContainer className="usage-chart-body" config={config} style={{ height: 240 }}>
        {mode === 'line' ? (
          <AreaChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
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
            <ChartTooltip
              content={(props) => (
                <ChartTooltipContent
                  {...(props as unknown as ChartTooltipContentProps)}
                  className="usage-chart-tooltip"
                  labelFormatter={(label) => String(label)}
                  valueFormatter={(value) => formatTokenCompact(Number(value))}
                />
              )}
            />
            {series.map((entry) => (
              <Area
                isAnimationActive={scrapbook ? false : 'auto'}
                dataKey={entry.key}
                fill={entry.color}
                fillOpacity={scrapbook ? 0.68 : 0.35}
                key={entry.key}
                stackId="usage"
                stroke={
                  scrapbook
                    ? `color-mix(in srgb, ${entry.color}, var(--sb-outline) 40%)`
                    : entry.color
                }
                strokeWidth={2}
                type="monotone"
              />
            ))}
          </AreaChart>
        ) : (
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
            <ChartTooltip
              content={(props) => (
                <ChartTooltipContent
                  {...(props as unknown as ChartTooltipContentProps)}
                  className="usage-chart-tooltip"
                  labelFormatter={(label) => String(label)}
                  valueFormatter={(value) => formatTokenCompact(Number(value))}
                />
              )}
              cursor={{ fill: 'var(--muted)', opacity: 0.4 }}
            />
            {series.map((entry) => (
              <Bar
                isAnimationActive={scrapbook ? false : 'auto'}
                key={entry.key}
                dataKey={entry.key}
                fill={entry.color}
                shape={(props) => (
                  <StackedBarShape
                    {...(props as unknown as StackedBarShapeProps)}
                    dataKey={entry.key}
                    fill={entry.color}
                    keys={seriesKeys}
                  />
                )}
                stackId="usage"
              />
            ))}
          </BarChart>
        )}
      </ChartContainer>
    </section>
  );
}

export function UsageModelPieChart({ snapshot }: { snapshot: UsageStatsSnapshot }) {
  const { t } = useTranslation('shell');
  const scrapbook = useScrapbookTheme();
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
        color: OTHER_MODEL_COLOR,
      });
    return list;
  }, [snapshot, t]);
  const config: ChartConfig = Object.fromEntries(
    slices.map((slice) => [slice.label, { label: slice.label, color: slice.color }]),
  );
  if (slices.length === 0) return null;
  return (
    <section className="usage-chart-section">
      <h3 className="usage-section-title">{t('settings.usage_modelChartTitle')}</h3>
      <div className="usage-pie-layout">
        <div className="usage-pie-figure">
          <ChartContainer className="usage-pie-chart" config={config} style={{ height: 224 }}>
            <PieChart margin={{ top: 4, right: 4, bottom: 4, left: 4 }}>
              <ChartTooltip
                content={(props) => (
                  <ChartTooltipContent
                    {...(props as unknown as ChartTooltipContentProps)}
                    className="usage-chart-tooltip"
                    hideLabel
                    valueFormatter={(value, item) => {
                      const share = Number(
                        (item.payload as { share?: number } | undefined)?.share ?? 0,
                      );
                      return `${formatTokenCompact(Number(value))} (${(share * 100).toFixed(1)}%)`;
                    }}
                  />
                )}
              />
              <Pie
                isAnimationActive={scrapbook ? false : 'auto'}
                cornerRadius={scrapbook ? 2 : 4}
                data={slices}
                dataKey="totalTokens"
                nameKey="label"
                innerRadius="56%"
                outerRadius="86%"
                paddingAngle={slices.length > 1 ? (scrapbook ? 1 : 3) : 0}
                stroke={scrapbook ? 'var(--sb-outline)' : 'var(--background)'}
                strokeWidth={scrapbook ? 1.5 : 2}
              >
                {slices.map((slice) => (
                  <Cell key={slice.label} fill={slice.color} />
                ))}
              </Pie>
            </PieChart>
          </ChartContainer>
          <div className="usage-pie-total">
            <span className="usage-pie-total-label">{t('settings.usage_modelChartTotal')}</span>
            <span className="usage-pie-total-value">
              {formatTokenCompact(snapshot.summary.totalTokens)}
            </span>
          </div>
        </div>
        <div className="usage-pie-legend" role="list">
          {slices.map((slice) => (
            <div key={slice.label} className="usage-pie-legend-row" role="listitem">
              <span
                className="usage-chart-legend-swatch"
                style={{ backgroundColor: slice.color }}
              />
              <span className="usage-pie-legend-model" title={slice.label}>
                {slice.label}
              </span>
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
