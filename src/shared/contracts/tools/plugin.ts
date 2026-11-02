import { z } from 'zod';
import { jsonValue } from '../web-search.ts';
export const pluginToolNameSchema = z.custom<`plugin_${string}`>(
  (value) => typeof value === 'string' && /^plugin_[a-f0-9]{16}_[a-z][a-z0-9_]{0,31}$/.test(value),
);
export const isPluginToolName = (value: string): value is `plugin_${string}` =>
  pluginToolNameSchema.safeParse(value).success;
export const pluginToolInputSchema = z
  .record(z.string(), jsonValue)
  .refine((value) => JSON.stringify(value).length <= 30000);
export const pluginToolResultSchema = z
  .object({
    type: z.literal('plugin'),
    pluginId: z.string().max(128),
    toolId: z.string().max(32),
    title: z.string().min(1).max(128),
    data: jsonValue,
  })
  .strict()
  .refine((value) => new TextEncoder().encode(JSON.stringify(value)).byteLength <= 30000);
export type PluginToolResult = z.infer<typeof pluginToolResultSchema>;
