import { z } from 'zod';

export const searchWorldName = 'plugin_0000000000000000_search_world';
export const readSiteName = 'plugin_0000000000000000_read_world_site';
export const searchWorldSchema = z.strictObject({ query: z.string().trim().min(1).max(80) });
export const readSiteSchema = (domains: readonly string[]) =>
  z.strictObject({
    domain: z.enum(domains),
    query: searchWorldSchema.shape.query.optional(),
    path: z
      .string()
      .max(160)
      .regex(/^\/(?:post\/(?:guide|live)-\d+|#\/work\/[a-zA-Z0-9_-]+)?$/)
      .optional(),
  });
export type WebQuery =
  z.infer<typeof searchWorldSchema> | z.infer<ReturnType<typeof readSiteSchema>>;
export interface WebLookup<T> {
  directory: ReadonlyMap<string, string>;
  canReadAfterSearch: boolean;
  lookup: (query: WebQuery, usage?: unknown) => T;
}
