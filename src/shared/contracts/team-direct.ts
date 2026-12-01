import { z } from 'zod';
import { attachmentDraftIdSchema, attachmentIdsSchema } from './attachments.ts';
import { teamWorkSelectionSchema } from './team-work.ts';
import { teamMemberId } from './team-messaging.ts';

export const teamDirectPrefix = 'team-dm-';
export const isTeamDirectSession = (sessionId: string) => sessionId.startsWith(teamDirectPrefix);

export const teamDirectInputSchema = z
  .object({
    characterId: z.string().min(1).max(128),
    reasoningLevel: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/)
      .optional(),
    requestKey: z.string().uuid(),
    content: z.string().trim().max(1_048_576),
    attachmentDraftId: attachmentDraftIdSchema.optional(),
    attachmentIds: attachmentIdsSchema.optional(),
    workDispatch: teamWorkSelectionSchema.optional(),
  })
  .strict()
  .refine(({ content, attachmentDraftId, attachmentIds }) => {
    const hasAttachments = Boolean(attachmentIds?.length);
    return Boolean(attachmentDraftId) === hasAttachments && (content.length > 0 || hasAttachments);
  });

export type TeamDirectInput = z.infer<typeof teamDirectInputSchema>;
export const teamReplyModelSelectionSchema = z
  .object({ profileId: z.string().min(1).max(128), offeringId: z.string().min(1).max(256) })
  .strict();
export type TeamReplyModelSelection = z.infer<typeof teamReplyModelSelectionSchema>;
export const teamReplyModelRequestSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('get'), characterId: teamMemberId }).strict(),
  z
    .object({
      op: z.literal('set'),
      characterId: teamMemberId,
      selection: teamReplyModelSelectionSchema.nullable(),
    })
    .strict(),
]);
export type TeamReplyModelRequest = z.infer<typeof teamReplyModelRequestSchema>;

// 主进程按本次确认的档案解析连接，只把消息和已解析的连接转交后台。
export const teamDirectSubmissionSchema = teamDirectInputSchema.safeExtend({
  modelSelection: teamReplyModelSelectionSchema.optional(),
  externalWorkRequested: z.literal(true).optional(),
});
export type TeamDirectSubmission = z.infer<typeof teamDirectSubmissionSchema>;

export interface TeamDirectSummary {
  characterId: string;
  characterRevision: number;
  latestCharacterRevision: number;
  sessionId: string;
  lastReply: string;
  reasoningLevel: string | null;
  updatedAt: number;
}
