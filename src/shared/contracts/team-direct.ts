import { z } from 'zod';

export const teamDirectPrefix = 'team-dm-';
export const isTeamDirectSession = (sessionId: string) => sessionId.startsWith(teamDirectPrefix);

export const teamDirectInputSchema = z
  .object({
    characterId: z.string().min(1).max(128),
    requestKey: z.string().uuid(),
    content: z.string().trim().min(1).max(1_048_576),
  })
  .strict();

export type TeamDirectInput = z.infer<typeof teamDirectInputSchema>;

export interface TeamDirectSummary {
  characterId: string;
  characterRevision: number;
  latestCharacterRevision: number;
  sessionId: string;
  lastReply: string;
  updatedAt: number;
}
