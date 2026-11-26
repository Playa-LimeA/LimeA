import { z } from 'zod';

const entrySummary = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/),
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});

const entry = entrySummary
  .extend({
    path: z.string(),
    source: z
      .object({
        repository: z.string().regex(/^[a-z0-9-]+\/[a-z0-9_.-]+$/i),
        commit: z.string().regex(/^[a-f0-9]{40}$/),
        path: z.string().min(1).max(240),
      })
      .strict(),
  })
  .strict()
  .refine((item) => item.path === `positions/${item.id}.md`);

export const positionTemplateCatalogSchema = z
  .object({
    version: z.literal(1),
    license: z.string().regex(/^positions\/LICENSE\.[a-z0-9-]+$/),
    positions: z.array(entry),
  })
  .strict()
  .refine(({ positions }) => new Set(positions.map(({ id }) => id)).size === positions.length);

export const positionTemplateSelectionSchema = entrySummary
  .pick({ id: true, sha256: true })
  .strict();
export type PositionTemplateSelection = z.infer<typeof positionTemplateSelectionSchema>;
export type PositionTemplateSummary = z.infer<typeof entrySummary>;
export type PositionTemplate = { name: string; prompt: string };
