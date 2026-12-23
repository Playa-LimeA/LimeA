import { z } from 'zod';
import { publicAuthors } from './brands.ts';
import { monthStart } from './calendar.ts';

const target = {
  project: z.number().int().positive(),
  host: z.string().trim().min(1).max(253),
};
const amount = z.number().int().min(1).max(100000);
export const promotionLimit = 48;
export function canPromote(campaigns: Campaign[], day: number) {
  const first = monthStart(day);
  return campaigns.filter((c) => c.start >= first).length < promotionLimit;
}
const create = z.strictObject({
  kind: z.literal('promotion'),
  action: z.literal('create'),
  ...target,
  channel: z.enum(['search', 'video']),
  keyword: z.string().trim().max(24),
  bid: amount.max(20),
  daily: amount,
  total: amount,
});
export const promotionCommand = z.discriminatedUnion('action', [
  create,
  z.strictObject({
    kind: z.literal('promotion'),
    action: z.literal('book'),
    ...target,
    creator: z.enum(['blogA', 'blogB']),
  }),
  z.strictObject({
    kind: z.literal('promotion'),
    action: z.literal('stop'),
    id: z.number().int().positive(),
  }),
]);
export type PromotionCommand = z.infer<typeof promotionCommand>;
export const creators = {
  blogA: { name: publicAuthors.blogA, fee: 600, days: 3, commission: 10 },
  blogB: { name: publicAuthors.blogB, fee: 400, days: 2, commission: 5 },
} as const;
export type Creator = keyof typeof creators;
export const marketplace = 'apps.world';
// 产品分组和广告相关度必须使用同一套用途词，避免出价页面和实际需求池判定不一致。
export function topicOf(text: string) {
  if (/合影|合照|毕业照|证件照|修图|修片|照片|图片处理|影像|人像|闭眼|摄影|相片|photo/i.test(text))
    return 'photo';
  if (/桌面|壁纸|主题|白噪|助眠/.test(text)) return 'desktop';
  if (/会议|协作|便签|清单|报销|小票|办公|排班|预约|记账/.test(text)) return 'office';
  return 'other';
}
export function keywordRelevance(text: string, raw: string) {
  const term = raw.normalize('NFKC').trim().toLowerCase();
  if (!term || !/[\p{L}\p{N}]/u.test(term)) return 0;
  if (text.normalize('NFKC').toLowerCase().includes(term)) return 1;
  const topic = topicOf(term);
  return topic !== 'other' && topic === topicOf(text) ? 0.5 : 0;
}
export interface Placement {
  kind: 'search' | 'video' | 'creator';
  host: string;
  project: number;
  keyword: string;
  sponsor: string;
  title: string;
  creator?: string;
  version?: number;
  lease?: number;
}

export interface Reach {
  impressions: number;
  clicks: number;
  visits: number;
  broken: number;
  blocked: number;
  attempts: number;
  trials: number;
}
export function emptyReach(): Reach {
  return { impressions: 0, clicks: 0, visits: 0, broken: 0, blocked: 0, attempts: 0, trials: 0 };
}
export interface Campaign extends Reach {
  archived?: { revenue: number; orders: number; refunds: number; fees: number };
  id: number;
  placement: Placement;
  author?: Creator;
  start: number;
  end: number;
  bid: number;
  rank: number;
  daily: number;
  budget: number;
  held: number;
  accrued: number;
  spent: number;
  stopped?: boolean;
  unavailable?: boolean;
}
// 每个成交只保留一份原单标识，落地版本、合同和原价按批共享。到期后仅补录原路退款。
export interface PurchaseBatch {
  project: number;
  day: number;
  price: number;
  host: string;
  version?: number;
  campaign?: number;
  commission: number;
  ids: string[];
  refunds: string[];
}
export interface Promotions {
  campaigns: Campaign[];
  orders: PurchaseBatch[];
  traffic: (Reach & { day: number })[];
  settledThrough?: number;
}
export function initialPromotions(): Promotions {
  return { campaigns: [], orders: [], traffic: [] };
}
export function isPromoting(c: Campaign, day: number) {
  return (
    day >= c.start &&
    day <= c.end &&
    !c.stopped &&
    !c.unavailable &&
    (c.held > 0 || !!(c.author && c.spent))
  );
}
export function sponsorPlacements(p: Promotions, day: number): Placement[] {
  if ((p.settledThrough ?? 0) >= day) return [];
  return p.campaigns
    .filter((c) => isPromoting(c, day))
    .sort((a, b) => b.rank - a.rank || a.id - b.id)
    .map((c) => ({ ...c.placement }));
}
export function orderDetails(p: Promotions) {
  return p.orders.flatMap(({ ids, refunds, ...row }) =>
    ids.map((id) => ({
      ...row,
      id,
      refunded: refunds.includes(id),
    })),
  );
}
