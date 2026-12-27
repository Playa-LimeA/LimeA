import type { UsageStatsSnapshot } from '../../../../shared/contracts/usage-stats.ts';

export interface UsageDayPoint {
  /** 本地时区 ISO 日期。 */
  iso: string;
  /** 当天统计的 token 总量。 */
  tokens: number;
}

/** summary 是累计值。两张区间图共用前六个模型及“其他”的顺序、配色和分母。 */
export function buildUsageChartData(
  { models, dailyModelUsage }: Pick<UsageStatsSnapshot, 'models' | 'dailyModelUsage'>,
  otherLabel: string,
) {
  const limit = 6;
  const total = models.reduce((sum, model) => sum + model.totalTokens, 0);
  const keys = new Map<string | null, string>();
  const series = models.slice(0, limit).map((model, index) => {
    const key = `model${index}`;
    keys.set(model.modelId, key);
    return {
      key,
      label: model.modelId ?? '—',
      color: `var(--chart-${index + 1})`,
      totalTokens: model.totalTokens,
      share: model.share,
    };
  });
  const rest = models.slice(limit).reduce((sum, model) => sum + model.totalTokens, 0);
  if (rest > 0)
    series.push({
      key: 'rest',
      label: otherLabel,
      color: 'var(--chart-other)',
      totalTokens: rest,
      share: rest / total,
    });

  const rows = dailyModelUsage.map((day) => {
    const values: Record<string, number> = {};
    for (const entry of series) values[entry.key] = 0;
    for (const model of day.models) {
      const key = keys.get(model.modelId) ?? 'rest';
      values[key] = (values[key] ?? 0) + model.totalTokens;
    }
    return { date: day.date, ...values };
  });
  return { total, rows, series };
}

export type UsageChartData = ReturnType<typeof buildUsageChartData>;

export const HEATMAP_MODES = ['daily', 'weekly', 'cumulative'] as const;
export type HeatmapMode = (typeof HEATMAP_MODES)[number];

interface HeatmapActivity {
  date: string;
  count: number;
  level: number;
  /** 周视图中所有格子共用一段日期。 */
  week?: { start: string; end: string };
}

const HEATMAP_WEEKS = 52;
const DAYS_PER_WEEK = 7;

export function levelForValue(value: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (value <= 0 || max <= 0) return 0;
  // 拉开中低用量的深浅，避免峰值把常见用量挤在同一档。
  const intensity = Math.sqrt(value / max);
  return Math.min(4, Math.max(1, Math.ceil(intensity * 4))) as 0 | 1 | 2 | 3 | 4;
}

function isoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** 把包含本周的最近 52 个自然周转换为活动日历的日期、用量与色阶。 */
export function buildHeatmapActivities(
  days: readonly UsageDayPoint[],
  mode: HeatmapMode,
  today = new Date(),
): HeatmapActivity[] {
  const byDate = new Map(days.map(({ iso, tokens }) => [iso, tokens]));
  const start = today.getDate() - today.getDay() - (HEATMAP_WEEKS - 1) * DAYS_PER_WEEK;
  const weeks = Array.from({ length: HEATMAP_WEEKS }, (_, week) =>
    Array.from({ length: DAYS_PER_WEEK }, (_, row) => {
      const date = isoDate(
        new Date(today.getFullYear(), today.getMonth(), start + week * DAYS_PER_WEEK + row),
      );
      return { date, count: byDate.get(date) ?? 0 };
    }),
  );

  if (mode === 'daily') {
    const activities = weeks.flat();
    const max = Math.max(...activities.map(({ count }) => count));
    return activities.map((day) => ({ ...day, level: levelForValue(day.count, max) }));
  }

  let cumulative = 0;
  const values = weeks.map((week) => {
    const total = week.reduce((sum, day) => sum + day.count, 0);
    cumulative += total;
    return mode === 'weekly' ? total : cumulative;
  });
  const max = Math.max(...values);
  return weeks.flatMap((week, index) => {
    const count = values[index]!;
    const level = levelForValue(count, max);
    const filled = filledRowsForValue(count, max);
    const range = { start: week[0]!.date, end: week.at(-1)!.date };
    return week.map(({ date }, row) => ({
      date,
      count,
      level: row >= DAYS_PER_WEEK - filled ? level : 0,
      week: range,
    }));
  });
}

/** 周/累计模式下一列从底部向上填充的行数。 */
function filledRowsForValue(value: number, max: number): number {
  if (value <= 0 || max <= 0) return 0;
  return Math.min(DAYS_PER_WEEK, Math.max(1, Math.ceil((value / max) * DAYS_PER_WEEK)));
}

const TOKEN_UNITS = [
  { limit: 1_000_000_000, divisor: 1_000_000_000, suffix: 'B' },
  { limit: 1_000_000, divisor: 1_000_000, suffix: 'M' },
  { limit: 1_000, divisor: 1_000, suffix: 'K' },
];

export function formatTokenCompact(value: number): string {
  const magnitude = Math.abs(value);
  for (const unit of TOKEN_UNITS) {
    if (magnitude >= unit.limit) {
      const scaled = value / unit.divisor;
      return `${scaled >= 100 ? Math.round(scaled) : scaled.toFixed(1).replace(/\.0$/, '')}${unit.suffix}`;
    }
  }
  return String(Math.round(value));
}
