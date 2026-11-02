import { z } from 'zod';

export const characterWorkIdSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/);
export const characterWorkSchema = z
  .object({
    id: characterWorkIdSchema,
    name: z.string().trim().min(1).max(80),
  })
  .strict();
export type CharacterWork = z.infer<typeof characterWorkSchema>;
export const characterWorkIconInputSchema = z.object({ workId: characterWorkIdSchema }).strict();
export type CharacterWorkIconInput = z.infer<typeof characterWorkIconInputSchema>;
export const characterWorksSchema = z
  .object({
    version: z.literal(1),
    works: z
      .array(
        characterWorkSchema
          .extend({
            icon: z
              .object({
                path: z
                  .string()
                  .max(240)
                  .regex(/^icons\/[a-zA-Z0-9._/-]+\.webp$/)
                  .refine((path) =>
                    path.split('/').every((part) => part && part !== '.' && part !== '..'),
                  ),
                sha256: z.string().regex(/^[a-f0-9]{64}$/),
              })
              .strict()
              .optional(),
          })
          .strict(),
      )
      .max(500),
  })
  .strict()
  .refine(
    (value) => new Set(value.works.map((work) => work.id)).size === value.works.length,
    '作品标识重复',
  );
export type CharacterWorks = z.infer<typeof characterWorksSchema>;
