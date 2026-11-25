import { z } from 'zod';

export const teamMemberId = z.string().min(1).max(128);
const memberIds = z.array(teamMemberId);
export const teamRosterRequest = z.discriminatedUnion('op', [
  z
    .object({ op: z.literal('initialize'), memberIds, assistantMemberId: teamMemberId.nullable() })
    .strict(),
  z.object({ op: z.literal('invite'), memberIds }).strict(),
  z.object({ op: z.literal('assistant'), assistantMemberId: teamMemberId.nullable() }).strict(),
]);
export type TeamRosterRequest = z.infer<typeof teamRosterRequest>;
export interface TeamRoster {
  memberIds: string[];
  assistantMemberId: string | null;
}
export const teamMemberPageSize = 50;
export const teamMemberQuery = z
  .object({
    query: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .optional()
      .describe('Full or partial member name, or exact member ID'),
    offset: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe('Next offset from the previous result'),
  })
  .strict();
export const teamMemberList = z
  .object({
    type: z.literal('team-members'),
    members: z
      .array(z.object({ id: teamMemberId, name: z.string() }).strict())
      .max(teamMemberPageSize),
    total: z.number().int().nonnegative(),
    nextOffset: z.number().int().positive().nullable(),
  })
  .strict();
export type TeamMemberQuery = z.infer<typeof teamMemberQuery>;
export type TeamMemberList = z.infer<typeof teamMemberList>;

export const teamLetterInput = z
  .object({
    recipientId: teamMemberId.describe('Exact member ID from the current company roster'),
    content: z.string().trim().min(1).max(2000).describe('The note or question for the recipient'),
    reply: z
      .enum(['none', 'resume'])
      .optional()
      .describe(
        'Use resume to bring an answer back to this chat. Omit or use none for a one-way note.',
      ),
  })
  .strict();
export type TeamLetterInput = z.infer<typeof teamLetterInput>;
export const teamReceipt = z
  .object({
    type: z.literal('team-letter'),
    recipientId: teamMemberId,
    recipientName: z.string(),
    reply: z.literal('resume').optional(),
  })
  .strict();
export type TeamReceipt = z.infer<typeof teamReceipt>;
export interface TeamLetter {
  executionId: string;
  runId: string;
  senderId: string;
  senderName: string;
  recipientId: string;
  recipientName: string;
  content: string;
  createdAt: number;
  kind?: 'note' | 'consultation' | 'reply' | 'unanswered';
}
