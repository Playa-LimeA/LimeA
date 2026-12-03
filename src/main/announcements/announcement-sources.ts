import { z } from 'zod';

const sourceSchema = z.strictObject({
  repository: z.string().regex(/^[a-z\d][a-z\d._-]{0,99}\/[a-z\d][a-z\d._-]{0,99}$/i),
  ref: z
    .string()
    .regex(/^[a-z\d][a-z\d._-]{0,99}$/i)
    .refine((ref) => !ref.includes('..') && !ref.endsWith('.') && !ref.endsWith('.lock')),
});

const sourcesSchema = z.strictObject({
  github: sourceSchema.optional(),
  gitcode: sourceSchema.optional(),
});

export type AnnouncementSources = Readonly<z.infer<typeof sourcesSchema>>;

export function parseAnnouncementSources(input: unknown): AnnouncementSources {
  return sourcesSchema.parse(input);
}
