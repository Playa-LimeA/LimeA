import { z } from 'zod';

const id = z.string().min(1).max(128);

export const nextMessageSuggestionRequestSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('start'), sessionId: id, runId: id, requestId: id }),
  z.strictObject({ type: z.literal('cancel'), requestId: id }),
]);

export type NextMessageSuggestionRequest = z.infer<typeof nextMessageSuggestionRequestSchema>;
