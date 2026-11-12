import { z } from 'zod';
import { memoryKindSchema, type MemoryKind } from './memory.ts';
export const memoryDeclarationSchema = z
  .object({
    sources: z.array(memoryKindSchema).min(1).max(3),
    suppress: z.array(memoryKindSchema).max(3),
  })
  .strict()
  .refine(
    (v) =>
      new Set(v.sources).size === v.sources.length &&
      new Set(v.suppress).size === v.suppress.length &&
      v.suppress.every((s) => v.sources.includes(s)),
  );
export const memoryContributionSchema = z
  .object({
    contributions: z
      .array(z.object({ source: memoryKindSchema, text: z.string().max(4000) }).strict())
      .max(3),
  })
  .strict()
  .refine((v) => new Set(v.contributions.map((c) => c.source)).size === v.contributions.length);
export interface MemoryPluginRequest {
  stepId: string;
  mode: 'work' | 'chat' | 'learn';
  scopes: { source: MemoryKind; key: string }[];
}
export interface MemoryPluginContribution {
  pluginId: string;
  generation: string;
  source: MemoryKind;
  text: string;
  suppress: boolean;
}
export interface MemoryPluginCollector {
  collect(request: MemoryPluginRequest, signal: AbortSignal): Promise<MemoryPluginContribution[]>;
  isActive(pluginId: string, generation: string): boolean;
}
