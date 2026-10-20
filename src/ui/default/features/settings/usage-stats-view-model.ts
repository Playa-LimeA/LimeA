// 用量统计视图模型：把按天用量折叠成热力图列模型与紧凑格式。
// 纯函数、零依赖，日期一律用本地时区 ISO "YYYY-MM-DD"；移植自 Cyrene 的 usageStatsViewModel。

export interface UsageDayPoint {
  /** 本地时区 ISO 日期。 */
  iso: string;
  /** 当天 token 总量（只有成功请求计入）。 */
  tokens: number;
}

export interface HeatmapCell {
  key: string;
  iso: string;
  level: 0 | 1 | 2 | 3 | 4;
  hasUsage: boolean;
  tokens: number;
}

export interface HeatmapColumn {
  key: string;
  monthIso: string;
  cells: HeatmapCell[];
  weeklyTokens: number;
}

export interface HeatmapModel {
  columns: HeatmapColumn[];
  monthLabels: Array<{ key: string; label: string; span: number; hidden: boolean }>;
  maxDaily: number;
  maxWeekly: number;
}

const DAY_MS = 86_400_000;
/** 展示窗口：8 个月 × 每月 4 周 × 每周 7 天，共 32 列。 */
export const HEATMAP_WEEKS = 8 * 4;
const DAYS_PER_WEEK = 7;
const HEATMAP_MAX_MONTH_LABELS = 12;

export function levelForValue(value: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (value <= 0 || max <= 0) return 0;
  return Math.min(4, Math.max(1, Math.ceil((value / max) * 4))) as 0 | 1 | 2 | 3 | 4;
}

function isoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function monthLabelOf(locale: string, iso: string): string {
  const date = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(locale, { month: 'short' }).format(date);
}

/**
 * GitHub 风格热力图网格：列是自然周（行从周日开始），最后一列是本周，
 * 窗口为最近 8 个月（每月按 4 周计），未来日期与缺数据日期都补 level 0。
 * 周/累计模式的色阶由调用方按模式重算，这里同时给出 weekly 基准值避免二次遍历。
 */
export function buildHeatmap(
  days: readonly UsageDayPoint[],
  locale: string,
  today = new Date(),
): HeatmapModel {
  const byIso = new Map<string, number>();
  for (const day of days) byIso.set(day.iso, day.tokens);

  const todayLocal = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  // 最后一列从本周周日开始，整体再向前补满 52 列，保证首行都是周日。
  const endWeekStart = todayLocal.getTime() - todayLocal.getDay() * DAY_MS;
  const startDayMs = endWeekStart - (HEATMAP_WEEKS - 1) * DAYS_PER_WEEK * DAY_MS;

  const dailyValues: number[] = [];
  const columns: HeatmapColumn[] = [];
  for (let week = 0; week < HEATMAP_WEEKS; week += 1) {
    const cells: HeatmapCell[] = [];
    for (let dayOffset = 0; dayOffset < DAYS_PER_WEEK; dayOffset += 1) {
      const dayMs = startDayMs + (week * DAYS_PER_WEEK + dayOffset) * DAY_MS;
      const iso = isoDate(new Date(dayMs));
      const tokens = byIso.get(iso) ?? 0;
      dailyValues.push(tokens);
      cells.push({ key: iso, iso, level: 0, hasUsage: tokens > 0, tokens });
    }
    // 列所属月份：包含当月 1 日时优先归入新月份，避免月初标签错位一列。
    const firstOfMonth = cells.find((cell) => cell.iso.endsWith('-01'));
    columns.push({
      key: `week-${week}`,
      monthIso: firstOfMonth?.iso ?? cells[0]!.iso,
      cells,
      weeklyTokens: cells.reduce((sum, cell) => sum + cell.tokens, 0),
    });
  }

  const maxDaily = Math.max(0, ...dailyValues);
  for (const column of columns)
    for (const cell of column.cells) cell.level = levelForValue(cell.tokens, maxDaily);

  const maxWeekly = Math.max(0, ...columns.map((column) => column.weeklyTokens));

  // 52 周可能跨 13 个月：多余起始月的 span 保留以维持对齐，只隐藏文字。
  const monthLabels: HeatmapModel['monthLabels'] = [];
  for (const column of columns) {
    const key = column.monthIso.slice(0, 7);
    const last = monthLabels.at(-1);
    if (last && last.key === key) {
      last.span += 1;
      continue;
    }
    monthLabels.push({ key, label: monthLabelOf(locale, column.monthIso), span: 1, hidden: false });
  }
  const hiddenCount = Math.max(0, monthLabels.length - HEATMAP_MAX_MONTH_LABELS);
  for (let index = 0; index < hiddenCount; index += 1) {
    const label = monthLabels[index];
    if (label) label.hidden = true;
  }

  return { columns, monthLabels, maxDaily, maxWeekly };
}

/** 周/累计模式下一列从底部向上填充的行数。 */
export function filledRowsForValue(value: number, max: number): number {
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

export function formatFullDate(locale: string, iso: string): string {
  const date = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long', day: 'numeric' }).format(
    date,
  );
}
