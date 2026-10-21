import { z } from 'zod';
import type { WebSearchProvider } from '../../plugins/backend/search-api.ts';

const responseSchema = z.object({
  results: z
    .array(
      z.object({
        title: z.string().optional(),
        url: z.string(),
        snippet: z.string().optional(),
        summary: z.string().optional(),
      }),
    )
    .max(100),
});

export const deepseekProvider: WebSearchProvider = {
  id: 'limea.deepseek',
  name: 'DeepSeek',
  checkConfig(config) {
    return config.credentialConfigured
      ? { status: 'ready' }
      : { status: 'unconfigured', reason: 'search-key-required' };
  },
  async search(request, context) {
    const key = await context.credentials.getApiKey();
    if (!key)
      throw Object.assign(new Error('search-key-required'), { code: 'search-key-required' });
    const raw = await context.http.post(
      'v1/tools/search',
      { query: request.query, count: request.maxResults },
      { Authorization: `Bearer ${key}` },
    );
    const parsed = responseSchema.safeParse(raw);
    if (!parsed.success)
      throw Object.assign(new Error('search-invalid-response'), {
        code: 'search-invalid-response',
      });
    return {
      sources: parsed.data.results.map((result) => ({
        title: result.title ?? '',
        url: result.url,
        ...(result.snippet
          ? { snippet: result.snippet.slice(0, 1600) }
          : result.summary
            ? { snippet: result.summary.slice(0, 1600) }
            : {}),
      })),
    };
  },
};
