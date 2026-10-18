import { z } from 'zod';
import type { ToolPromptLanguage } from './tool-prompt-language.ts';

export const WEB_FETCH_TIMEOUT_MS = 20_000;
export const WEB_FETCH_MAX_BODY_BYTES = 2 * 1024 * 1024;
export const WEB_FETCH_MAX_CONTENT_BYTES = 12 * 1024;
export const WEB_FETCH_MAX_REDIRECTS = 5;

const webUrl = z
  .string()
  .min(1)
  .max(4_096)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        (url.protocol === 'http:' || url.protocol === 'https:') &&
        url.hostname.length > 0 &&
        !url.username &&
        !url.password
      );
    } catch {
      return false;
    }
  });

export function webFetchInputSchemaForLanguage(language: ToolPromptLanguage) {
  const urlDescription =
    language === 'zh-CN'
      ? '要读取的单个 HTTP 或 HTTPS 网页地址；不支持登录态或执行页面脚本'
      : 'HTTP or HTTPS URL of one page to read; authenticated pages and page scripts are unsupported';
  return z.object({ url: webUrl.describe(urlDescription) }).strict();
}

export const webFetchInputSchema = webFetchInputSchemaForLanguage('en-US');
export type WebFetchInput = z.infer<typeof webFetchInputSchema>;

export const WEB_FETCH_ERROR_CODES = [
  'web-fetch-invalid-input',
  'web-fetch-invalid-url',
  'web-fetch-domain-not-approved',
  'web-fetch-approval-denied',
  'web-fetch-private-network-denied',
  'web-fetch-dns-failed',
  'web-fetch-network-failed',
  'web-fetch-timeout',
  'web-fetch-cancelled',
  'web-fetch-redirect-loop',
  'web-fetch-redirect-limit',
  'web-fetch-content-type-unsupported',
  'web-fetch-parse-failed',
] as const;

const pageText = z.string().max(WEB_FETCH_MAX_CONTENT_BYTES * 2);
export const webFetchResultSchema = z
  .object({
    type: z.literal('web-fetch'),
    url: webUrl,
    finalUrl: webUrl,
    status: z.number().int().min(100).max(599),
    title: z.string().max(512).nullable(),
    siteName: z.string().max(256).nullable(),
    byline: z.string().max(256).nullable(),
    excerpt: z.string().max(1_024).nullable(),
    content: pageText,
    contentBytes: z.number().int().min(0).max(WEB_FETCH_MAX_CONTENT_BYTES),
    bodyTruncated: z.boolean(),
    redirectBlocked: z.boolean(),
    redirectUrl: webUrl.nullable(),
  })
  .strict()
  .refine((result) => new TextEncoder().encode(result.content).byteLength === result.contentBytes)
  .refine((result) => new TextEncoder().encode(JSON.stringify(result)).byteLength <= 30_000);
export type WebFetchResult = z.infer<typeof webFetchResultSchema>;
export type WebFetchResultSummary = Omit<WebFetchResult, 'content'>;
