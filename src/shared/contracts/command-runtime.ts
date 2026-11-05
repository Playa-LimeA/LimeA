import { z } from 'zod';
import type { CommandRecord } from './commands.ts';
const id = z.string().min(1).max(192);
export const commandRuntimeRequestSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('snapshot'),
      sessionId: id,
      before: z.number().int().positive().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('steer'),
      sessionId: id,
      requestId: id,
      content: z.string().trim().min(1).max(32000),
    })
    .strict(),
  z.object({ action: z.literal('read'), sessionId: id, executionId: id }).strict(),
  z
    .object({
      action: z.literal('release-end'),
      runId: id,
      sessionId: id,
      requestId: id,
      executionIds: z.array(id).max(8),
      content: z.string().trim().max(32000),
    })
    .strict(),
]);
export type CommandRuntimeRequest = z.infer<typeof commandRuntimeRequestSchema>;
export interface CommandRuntimeSnapshot {
  records: CommandRecord[];
  historyCursor?: number | null;
  runId: string | null;
  waiting: boolean;
  queued: { requestId: string; content: string }[];
  instructions: string[];
  deliveredExecutionIds: string[];
  failedRunExecutionIds: string[];
}
export interface CommandRuntimeApi {
  commandRuntime(input: CommandRuntimeRequest): Promise<CommandRuntimeSnapshot>;
}
