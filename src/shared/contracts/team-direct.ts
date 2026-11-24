import { z } from 'zod';
import { teamWorkSelectionSchema } from './team-work.ts';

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
    content: z.string().trim().min(1).max(1_048_576),
    workDispatch: teamWorkSelectionSchema.optional(),
  })
  .strict();

export type TeamDirectInput = z.infer<typeof teamDirectInputSchema>;
// 主进程按输入框展示的档案解析连接，只把消息和已解析的连接转交后台。
export const teamDirectSubmissionSchema = teamDirectInputSchema.extend({
  modelSelection: z
    .object({
      profileId: z.string().min(1).max(128),
      offeringId: z.string().min(1).max(256),
    })
    .strict()
    .optional(),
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
