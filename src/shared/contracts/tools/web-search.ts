import { z } from 'zod';
import type { ToolPromptLanguage } from './tool-prompt-language.ts';

export const WEB_SEARCH_TIMEOUT_MS = 20_000;
export const WEB_SEARCH_MAX_BODY_BYTES = 1024 * 1024;
export const WEB_SEARCH_MAX_RESULT_BYTES = 20 * 1024;
export const searchUrlSchema = z
  .string()
  .min(1)
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
    } catch {
      return false;
    }
  });
export const searchSourceSchema = z
  .object({
    title: z.string().max(512),
    url: searchUrlSchema,
    snippet: z.string().max(1600).optional(),
  })
  .strict();
export type SearchSource = z.infer<typeof searchSourceSchema>;
export function webSearchInputSchemaForLanguage(language: ToolPromptLanguage) {
  const zh = language === 'zh-CN';
  return z
    .object({
      query: z
        .string()
        .trim()
        .min(1)
        .max(1024)
        .refine((s) => new TextEncoder().encode(s).byteLength <= 4096)
        .describe(
          zh
            ? '一个互联网搜索查询；不要包含密码或密钥'
            : 'One web search query; never include passwords or secrets',
        ),
      max_results: z
        .number()
        .int()
        .min(1)
        .max(10)
        .default(5)
        .describe(
          zh ? '最多返回几条结果，默认 5，最高 10' : 'Maximum results, default 5, up to 10',
        ),
    })
    .strict();
}
export const webSearchInputSchema = webSearchInputSchemaForLanguage('en-US');
export type WebSearchInput = z.infer<typeof webSearchInputSchema>;
export const webSearchResultSchema = z
  .object({
    type: z.literal('web-search'),
    query: z.string().max(1024),
    providerId: z.string().min(1).max(128),
    providerName: z.string().max(128),
    providerVersion: z.string().max(64),
    configRevision: z.number().int().nonnegative(),
    sources: z.array(searchSourceSchema).max(10),
    truncated: z.boolean(),
    requestId: z.string().max(128).optional(),
  })
  .strict()
  .refine(
    (value) =>
      new TextEncoder().encode(JSON.stringify(value)).byteLength <= WEB_SEARCH_MAX_RESULT_BYTES,
  );
export type WebSearchResult = z.infer<typeof webSearchResultSchema>;
export type WebSearchResultSummary = Omit<WebSearchResult, 'sources'> & { sourceCount: number };

export const nativeSearchObservationSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('source'),
      id: z.string().min(1).max(192),
      title: z.string().max(512),
      url: searchUrlSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('activity'),
      id: z.string().min(1).max(192),
      state: z.enum(['started', 'completed']),
      query: z.string().max(1024).optional(),
    })
    .strict(),
]);
export const nativeSearchPartSchema = z
  .object({
    observation: nativeSearchObservationSchema,
    stepId: z.string().min(1).max(192),
    attemptId: z.string().min(1).max(192).nullable(),
  })
  .strict();
export type NativeSearchObservation = z.infer<typeof nativeSearchObservationSchema>;
