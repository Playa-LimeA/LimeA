import { z } from 'zod';
import { channels } from './world.ts';

export const submitProposalName = 'plugin_0000000000000000_submit_proposal';
export const reviseProposalName = 'plugin_0000000000000000_revise_proposal';
export const approveProposalName = 'plugin_0000000000000000_approve_proposal';
export const rejectProposalName = 'plugin_0000000000000000_reject_proposal';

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

// 修改只传变更的字段。负责人、工期、状态和收支都由游戏决定。
export const chatRevisionSchema = z.strictObject({
  note: chatProposalSchema.shape.note,
  projectId: z.number().int().min(1).max(60),
  changes: chatProposalSchema.shape.proposal
    .omit({ author: true })
    .partial()
    .refine((changes) => Object.values(changes).some((v) => v !== undefined)),
});
export type ChatRevision = z.infer<typeof chatRevisionSchema>;

// 批准和驳回只确认提案编号。动作由本轮提供的工具决定，模型无权改写项目。
export const chatDecisionSchema = z.strictObject({
  note: chatProposalSchema.shape.note,
  projectId: chatRevisionSchema.shape.projectId,
});
export type ChatDecision = z.infer<typeof chatDecisionSchema>;
