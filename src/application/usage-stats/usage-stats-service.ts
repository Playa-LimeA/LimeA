import { z } from 'zod';
import type { PluginCallBucket, UsageStore, UsageBucket } from '../ports/usage-store.ts';
import { pluginToolNamespace } from '../../harness/ports/plugin-tool-name.ts';
import {
  USAGE_STATS_RANGES,
  type UsageStatsRequest,
  type UsageStatsSnapshot,
  type UsageStatsSummary,
  type UsageStatsHeatmap,
  type UsageStatsHeatmapCell,
  type UsageStatsDailyModelUsage,
  type UsageStatsModelUsage,
  type PluginUsage,
} from '../../shared/contracts/usage-stats.ts';

const DAY_MS = 86_400_000;
/** 热力图固定展示最近 26 周，与范围切换无关。 */
const HEATMAP_WEEKS = 26;
/** 趋势序列最多回溯的天数；更早的历史仍计入总量，只是不再逐日展开。 */
const DAILY_LIMIT_DAYS = 730;

const requestSchema = z
  .object({
    range: z.enum(USAGE_STATS_RANGES),
    includeFavoriteCharacters: z.boolean().optional(),
    includeProfileRankings: z.boolean().optional(),
    timeZone: z.string().max(64).optional(),
  })
  .strict();

/** 计算时区在给定时刻相对 UTC 的偏移毫秒数；无效时区回退到系统时区。 */
function timeZoneOffsetMs(timeZone: string | undefined, at: number): number {
  if (!timeZone) return -new Date(at).getTimezoneOffset() * 60_000;
  try {
    const name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
      .formatToParts(at)
      .find((part) => part.type === 'timeZoneName')?.value;
    const match = /GMT([+-])(\d{2}):?(\d{2})/.exec(name ?? '');
    if (!match) return 0;
    const sign = match[1] === '-' ? -1 : 1;
    return sign * (Number(match[2]) * 60 + Number(match[3])) * 60_000;
  } catch {
    return -new Date(at).getTimezoneOffset() * 60_000;
  }
}

/** 天数序号转当地日期字符串；序号覆盖的是当地自然日。 */
function dayDate(dayIndex: number, offsetMs: number): string {
  return new Date(dayIndex * DAY_MS - offsetMs).toISOString().slice(0, 10);
}

/** 连续活跃天数按「当日有 token 用量」判定；今天还没用量时从昨天起算。 */
function countStreaks(
  activeDays: number[],
  todayIndex: number,
): { current: number; longest: number } {
  const active = new Set(activeDays);
  let cursor = active.has(todayIndex) ? todayIndex : todayIndex - 1;
  let current = 0;
  while (active.has(cursor)) {
    current += 1;
    cursor -= 1;
  }
  let longest = 0;
  let run = 0;
  let previous = Number.NaN;
  for (const day of [...active].sort((left, right) => left - right)) {
    run = day === previous + 1 ? run + 1 : 1;
    previous = day;
    longest = Math.max(longest, run);
  }
  return { current, longest };
}

function buildSummary(
  buckets: UsageBucket[],
  dayTotals: Map<number, number>,
  todayIndex: number,
): UsageStatsSummary {
  let totalTokens = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let successRequests = 0;
  let failedRequests = 0;
  let totalRequests = 0;
  const modelTokens = new Map<string, number>();
  for (const bucket of buckets) {
    totalTokens += bucket.totalTokens;
    inputTokens += bucket.inputTokens;
    outputTokens += bucket.outputTokens;
    reasoningTokens += bucket.reasoningTokens;
    cacheReadTokens += bucket.cacheReadTokens;
    cacheWriteTokens += bucket.cacheWriteTokens;
    successRequests += bucket.succeededRequests;
    failedRequests += bucket.failedRequests;
    totalRequests += bucket.totalRequests;
    if (bucket.modelId && bucket.totalTokens > 0) {
      // 历史调用标识为「渠道/接口模型标识」或裸标识，模型本身也可能包含斜杠。
      const modelId = bucket.modelId.slice(bucket.modelId.indexOf('/') + 1).trim();
      if (modelId) modelTokens.set(modelId, (modelTokens.get(modelId) ?? 0) + bucket.totalTokens);
    }
  }
  const favorite = [...modelTokens].sort(
    ([leftId, left], [rightId, right]) => right - left || leftId.localeCompare(rightId, 'en'),
  )[0];
  const activeDays = [...dayTotals.values()].filter((value) => value > 0).length;
  const streaks = countStreaks(
    [...dayTotals.entries()].filter(([, value]) => value > 0).map(([day]) => day),
    todayIndex,
  );
  return {
    totalTokens,
    inputTokens,
    outputTokens,
    reasoningTokens,
    cacheReadTokens,
    cacheWriteTokens,
    cacheHitRate: inputTokens > 0 ? Math.min(1, cacheReadTokens / inputTokens) : 0,
    totalRequests,
    successRequests,
    modelErrorRate:
      successRequests + failedRequests > 0
        ? failedRequests / (successRequests + failedRequests)
        : 0,
    activeDays,
    currentStreakDays: streaks.current,
    longestStreakDays: streaks.longest,
    peakDayTokens: activeDays > 0 ? Math.max(...dayTotals.values()) : 0,
    favoriteModel: favorite
      ? {
          modelId: favorite[0],
          totalTokens: favorite[1],
          share: totalTokens > 0 ? favorite[1] / totalTokens : 0,
        }
      : null,
  };
}

function heatmapLevel(totalTokens: number, maxTokens: number): UsageStatsHeatmapCell['level'] {
  if (totalTokens <= 0 || maxTokens <= 0) return 0;
  const ratio = totalTokens / maxTokens;
  if (ratio <= 0.25) return 1;
  if (ratio <= 0.5) return 2;
  if (ratio <= 0.75) return 3;
  return 4;
}

function buildHeatmap(
  dayTotals: Map<number, number>,
  todayIndex: number,
  offsetMs: number,
): UsageStatsHeatmap {
  // epoch 第 0 天是周四，据此把今天对齐到所在周的一。
  const weekday = (todayIndex + 4) % 7;
  const mondayOffset = (weekday + 6) % 7;
  const firstMonday = todayIndex - mondayOffset - (HEATMAP_WEEKS - 1) * 7;
  let maxTokens = 0;
  for (const [day, total] of dayTotals)
    if (day >= firstMonday && day <= todayIndex) maxTokens = Math.max(maxTokens, total);
  const weeks = Array.from({ length: HEATMAP_WEEKS }, (_, weekIndex) => ({
    weekIndex,
    days: Array.from({ length: 7 }, (_, dayOfWeek) => {
      const day = firstMonday + weekIndex * 7 + dayOfWeek;
      if (day < firstMonday || day > todayIndex) return null;
      const total = dayTotals.get(day) ?? 0;
      return {
        date: dayDate(day, offsetMs),
        level: heatmapLevel(total, maxTokens),
        totalTokens: total,
      } satisfies UsageStatsHeatmapCell;
    }),
  }));
  return {
    startDate: dayDate(firstMonday, offsetMs),
    endDate: dayDate(todayIndex, offsetMs),
    maxTokens,
    weeks,
  };
}

function resolveRangeStartIndex(
  range: UsageStatsSnapshot['range'],
  todayIndex: number,
  buckets: UsageBucket[],
): number {
  if (range === '7d') return todayIndex - 6;
  if (range === '30d') return todayIndex - 29;
  // 没有历史时也展开 730 天零序列，保持 all 范围的快照形状稳定。
  const first = buckets.length
    ? Math.min(...buckets.map((bucket) => bucket.dayIndex))
    : todayIndex - DAILY_LIMIT_DAYS + 1;
  return Math.max(first, todayIndex - DAILY_LIMIT_DAYS + 1);
}

function buildDailyModelUsage(
  buckets: UsageBucket[],
  rangeStartIndex: number,
  todayIndex: number,
  offsetMs: number,
): UsageStatsDailyModelUsage[] {
  const byDay = new Map<number, Map<string | null, number>>();
  for (const bucket of buckets) {
    if (bucket.dayIndex < rangeStartIndex || bucket.totalTokens <= 0) continue;
    const models = byDay.get(bucket.dayIndex) ?? new Map<string | null, number>();
    models.set(bucket.modelId, (models.get(bucket.modelId) ?? 0) + bucket.totalTokens);
    byDay.set(bucket.dayIndex, models);
  }
  const days: UsageStatsDailyModelUsage[] = [];
  for (let day = rangeStartIndex; day <= todayIndex; day += 1) {
    const models = [...(byDay.get(day) ?? new Map<string | null, number>())]
      .map(([modelId, totalTokens]) => ({ modelId, totalTokens }))
      .sort((left, right) => right.totalTokens - left.totalTokens);
    days.push({ date: dayDate(day, offsetMs), models });
  }
  return days;
}

function buildModelUsage(buckets: UsageBucket[], rangeStartIndex: number): UsageStatsModelUsage[] {
  const byModel = new Map<
    string | null,
    {
      totalTokens: number;
      inputTokens: number;
      outputTokens: number;
      requestCount: number;
    }
  >();
  let sum = 0;
  for (const bucket of buckets) {
    if (bucket.dayIndex < rangeStartIndex) continue;
    const entry = byModel.get(bucket.modelId) ?? {
      totalTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      requestCount: 0,
    };
    entry.totalTokens += bucket.totalTokens;
    entry.inputTokens += bucket.inputTokens;
    entry.outputTokens += bucket.outputTokens;
    entry.requestCount += bucket.succeededRequests;
    byModel.set(bucket.modelId, entry);
    sum += bucket.totalTokens;
  }
  return [...byModel.entries()]
    .map(([modelId, entry]) => ({
      modelId,
      ...entry,
      share: sum > 0 ? entry.totalTokens / sum : 0,
    }))
    .filter((model) => model.totalTokens > 0)
    .sort((left, right) => right.totalTokens - left.totalTokens);
}

type InstalledPluginInfo = { id: string; name: string; iconUrl?: string | undefined };

function describePluginCalls(
  rows: PluginCallBucket[],
  installedPlugins: () => InstalledPluginInfo[],
): PluginUsage[] {
  if (!rows.length) return [];
  const plugins = new Map(
    installedPlugins().map((plugin) => [pluginToolNamespace(plugin.id), plugin]),
  );
  return rows.map(({ namespace, historicalPluginId, calls }) => {
    const plugin = plugins.get(namespace);
    return {
      namespace,
      calls,
      name: plugin?.name ?? historicalPluginId,
      iconUrl: plugin?.iconUrl ?? null,
    };
  });
}

/** 组装设置页用量统计快照；聚合在数据库线程完成，这里只做派生计算。 */
export function createUsageStatsService(options: {
  store: UsageStore;
  installedPlugins: () => InstalledPluginInfo[];
}) {
  const store = options.store;
  return {
    async appUsage(request: UsageStatsRequest): Promise<UsageStatsSnapshot> {
      const input = requestSchema.parse(request);
      const now = Date.now();
      const timeZone = input.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
      const offsetMs = timeZoneOffsetMs(timeZone, now);
      const profile =
        input.includeProfileRankings || input.includeFavoriteCharacters
          ? await store.queryProfileUsage(offsetMs, input.includeProfileRankings)
          : undefined;
      const buckets = profile?.buckets ?? (await store.queryUsageBuckets(offsetMs));
      const todayIndex = Math.floor((now + offsetMs) / DAY_MS);
      const dayTotals = new Map<number, number>();
      for (const bucket of buckets)
        dayTotals.set(bucket.dayIndex, (dayTotals.get(bucket.dayIndex) ?? 0) + bucket.totalTokens);
      const rangeStartIndex = resolveRangeStartIndex(input.range, todayIndex, buckets);
      return {
        range: input.range,
        generatedAt: now,
        timeZone,
        source: 'agent-db',
        summary: buildSummary(buckets, dayTotals, todayIndex),
        heatmap: buildHeatmap(dayTotals, todayIndex, offsetMs),
        dailyModelUsage: buildDailyModelUsage(buckets, rangeStartIndex, todayIndex, offsetMs),
        models: buildModelUsage(buckets, rangeStartIndex),
        ...(profile && { favoriteCharacters: profile.favoriteCharacters }),
        ...(profile?.pluginCalls && {
          pluginUsage: describePluginCalls(profile.pluginCalls, options.installedPlugins),
        }),
      };
    },
  };
}
