import { z } from 'zod';
import { channels } from './world.ts';

export const submitProposalName = 'plugin_0000000000000000_submit_proposal';

// 顶层 note 只用于聊天。项目对外发布时只取标题和 description，正文留在公司内部。
export const chatProposalSchema = z.strictObject({
  note: z.string().trim().min(1).max(360),
  proposal: z.strictObject({
    author: z.enum(['product', 'studio', 'growth']),
    title: z.string().trim().min(1).max(28),
    description: z.string().trim().min(1).max(360),
    readme: z.string().trim().min(1).max(2000),
    cost: z.number().int().min(1000).max(18000),
    price: z.number().int().min(0).max(120),
    channel: z.enum(channels),
  }),
});

export type ChatProposal = z.infer<typeof chatProposalSchema>;
