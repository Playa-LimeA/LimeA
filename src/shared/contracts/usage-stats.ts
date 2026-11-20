import { z } from 'zod';
import { characterAvatarSchema } from './characters.ts';
import { characterWorkSchema } from './character-work.ts';

/** 用量统计的时间范围；all 表示全部历史。 */
export const USAGE_STATS_RANGES = ['7d', '30d', 'all'] as const;
export type UsageStatsRange = (typeof USAGE_STATS_RANGES)[number];
export const usageStatsRangeSchema = z.enum(USAGE_STATS_RANGES);

export const usageStatsFavoriteModelSchema = z.object({
  /** 跨渠道合并后的接口模型标识。 */
  modelId: z.string().nullable(),
  totalTokens: z.number(),
  share: z.number(),
});
export type UsageStatsFavoriteModel = z.infer<typeof usageStatsFavoriteModelSchema>;

/** 生命周期总览条的数据；token 只统计成功请求。 */
export const usageStatsSummarySchema = z
  .object({
    totalTokens: z.number(),
    inputTokens: z.number(),
    outputTokens: z.number(),
    reasoningTokens: z.number(),
    cacheReadTokens: z.number(),
    cacheWriteTokens: z.number(),
    // 缓存命中占输入的比例；模型输入已包含缓存读取部分。
    cacheHitRate: z.number(),
    totalRequests: z.number(),
    successRequests: z.number(),
    // 失败请求占已明确成败请求的比例；取消与中断不计入错误。
    modelErrorRate: z.number(),
    activeDays: z.number(),
    currentStreakDays: z.number(),
    longestStreakDays: z.number(),
    peakDayTokens: z.number(),
    favoriteModel: usageStatsFavoriteModelSchema.nullable(),
  })
  .strict();
export type UsageStatsSummary = z.infer<typeof usageStatsSummarySchema>;

/** 热力图格子；0 表示无用量，1-4 按当日 token 相对峰值分档。 */
export const usageStatsHeatmapCellSchema = z.object({
  date: z.string(),
  level: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  totalTokens: z.number(),
});
export type UsageStatsHeatmapCell = z.infer<typeof usageStatsHeatmapCellSchema>;

export const usageStatsHeatmapWeekSchema = z.object({
  weekIndex: z.number(),
  // 7 个位置按星期排列，缺失日期补 null，便于按列渲染周。
  days: z.array(usageStatsHeatmapCellSchema.nullable()),
});
export type UsageStatsHeatmapWeek = z.infer<typeof usageStatsHeatmapWeekSchema>;

export const usageStatsHeatmapSchema = z
  .object({
    startDate: z.string().nullable(),
    endDate: z.string().nullable(),
    maxTokens: z.number(),
    weeks: z.array(usageStatsHeatmapWeekSchema),
  })
  .strict();
export type UsageStatsHeatmap = z.infer<typeof usageStatsHeatmapSchema>;

export const usageStatsDailyModelItemSchema = z.object({
  modelId: z.string().nullable(),
  totalTokens: z.number(),
});
export type UsageStatsDailyModelItem = z.infer<typeof usageStatsDailyModelItemSchema>;

/** 每日模型用量序列；范围内没有数据的日期也会补齐，供趋势图直接使用。 */
export const usageStatsDailyModelUsageSchema = z.object({
  date: z.string(),
  models: z.array(usageStatsDailyModelItemSchema),
});
export type UsageStatsDailyModelUsage = z.infer<typeof usageStatsDailyModelUsageSchema>;

export const usageStatsModelUsageSchema = z.object({
  modelId: z.string().nullable(),
  totalTokens: z.number(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  requestCount: z.number(),
  share: z.number(),
});
export type UsageStatsModelUsage = z.infer<typeof usageStatsModelUsageSchema>;

export const favoriteCharacterUsageSchema = z.object({
  characterId: z.string(),
  totalTokens: z.number().int().positive(),
  name: z.string().nullable(),
  avatar: characterAvatarSchema.nullable(),
  work: characterWorkSchema.nullable(),
});
export type FavoriteCharacterUsage = z.infer<typeof favoriteCharacterUsageSchema>;

const pluginUsageSchema = z.object({
  namespace: z.string(),
  name: z.string().nullable(),
  iconUrl: z.string().nullable(),
  calls: z.number().int().positive(),
});
export type PluginUsage = z.infer<typeof pluginUsageSchema>;

export const usageStatsSnapshotSchema = z
  .object({
    range: z.enum(USAGE_STATS_RANGES),
    generatedAt: z.number(),
    timeZone: z.string(),
    source: z.literal('agent-db'),
    summary: usageStatsSummarySchema,
    heatmap: usageStatsHeatmapSchema,
    dailyModelUsage: z.array(usageStatsDailyModelUsageSchema),
    models: z.array(usageStatsModelUsageSchema),
    favoriteCharacters: z.array(favoriteCharacterUsageSchema).max(4).optional(),
    pluginUsage: z.array(pluginUsageSchema).optional(),
  })
  .strict();
export type UsageStatsSnapshot = z.infer<typeof usageStatsSnapshotSchema>;

export interface UsageStatsRequest {
  range: UsageStatsRange;
  /** 个人资料页附带按全部历史用量排序的角色。 */
  includeFavoriteCharacters?: boolean;
  /** 附带个人资料页的角色和工具插件榜单。 */
  includeProfileRankings?: boolean;
  /** 统计按调用端时区归日；缺省时按宿主系统时区处理。 */
  timeZone?: string;
}
