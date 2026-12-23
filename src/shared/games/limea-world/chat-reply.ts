import { z } from 'zod';

export const respondName = 'plugin_0000000000000000_respond';
// 调研答复常带来源和分点说明。仅放宽普通聊天，业务回执和市场判断仍用短格式。
export const chatReplyLimit = 2048;
export const chatReplySchema = z.strictObject({
  note: z.string().trim().min(1).max(chatReplyLimit),
});
export const shortReplySchema = z.strictObject({ note: z.string().trim().min(1).max(360) });

// 旧版员工回复与市场决策共用这些字段。兼容旧格式时仍严格拒绝额外的动作参数。
export const worldResponseSchema = shortReplySchema.extend({
  title: z.string().trim().min(1).max(28),
  score: z.number().int().min(0).max(100),
  pick: z.number().int().min(0).max(10000),
  cost: z.number().int().min(1000).max(18000),
  price: z.number().int().min(5).max(120),
  channel: z.enum(['video', 'forum']),
});
