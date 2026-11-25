import { z } from 'zod';

export const memoryWriteTools = ['Remember', 'UpdateMemory'] as const;
export type MemoryWriteTool = (typeof memoryWriteTools)[number];
export const isMemoryWriteTool = (name: string): name is MemoryWriteTool =>
  name === 'Remember' || name === 'UpdateMemory';

const entryId = z.string().min(1).max(128);
const revision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const text = z.string().trim().min(1).max(800);
export const memoryWriteTargetSchema = z.object({ entryId, revision }).strict();
export type MemoryWriteTarget = z.infer<typeof memoryWriteTargetSchema>;
export const rememberInputSchema = z.object({ text }).strict();
export const updateMemoryInputSchema = memoryWriteTargetSchema.extend({ text }).strict();
export type MemoryWriteInput = z.infer<typeof rememberInputSchema | typeof updateMemoryInputSchema>;

export const memoryWriteResultSchema = z.discriminatedUnion('status', [
  z
    .object({
      type: z.literal('memory-write'),
      status: z.enum(['saved', 'unchanged']),
      entryId,
      revision,
    })
    .strict(),
  z
    .object({
      type: z.literal('memory-write'),
      status: z.enum(['not-authorized', 'target-unavailable', 'conflict', 'full']),
    })
    .strict(),
]);
export type MemoryWriteResult = z.infer<typeof memoryWriteResultSchema>;
