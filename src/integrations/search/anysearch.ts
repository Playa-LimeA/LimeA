import type { WebSearchProvider } from '../../plugins/backend/search-api.ts';
import { z } from 'zod';
const responseSchema = z.object({
  code: z.literal(0),
  request_id: z.string().max(128).optional(),
  data: z.object({
    results: z
      .array(
        z.object({ title: z.string().optional(), url: z.string(), snippet: z.string().optional() }),
      )
      .max(100),
  }),
});
export const anysearchProvider: WebSearchProvider = {
  id: 'limea.anysearch',
  name: 'AnySearch',
  checkConfig(config) {
    if (!config.credentialConfigured)
      return { status: 'unconfigured', reason: 'search-key-required' };
    if (
      config.options['zone'] !== undefined &&
      !['cn', 'intl'].includes(String(config.options['zone']))
    )
      return { status: 'invalid', reason: 'search-zone-invalid' };
    return { status: 'ready' };
  },
  async search(request, context) {
    const key = await context.credentials.getApiKey();
    if (!key)
      throw Object.assign(new Error('search-key-required'), { code: 'search-key-required' });
    const raw = await context.http.post(
      'v1/search',
      {
        query: request.query,
        max_results: request.maxResults,
        format: 'json',
        ...(request.language ? { language: request.language === 'zh-CN' ? 'zh-CN' : 'en' } : {}),
        ...(context.options['zone'] ? { zone: context.options['zone'] } : {}),
      },
      { Authorization: `Bearer ${key}` },
    );
    const parsed = responseSchema.safeParse(raw);
    if (!parsed.success)
      throw Object.assign(new Error('search-invalid-response'), {
        code: 'search-invalid-response',
      });
    return {
      sources: parsed.data.data.results.map((s) => ({
        title: s.title ?? '',
        url: s.url,
        ...(s.snippet ? { snippet: s.snippet } : {}),
      })),
      ...(parsed.data.request_id ? { requestId: parsed.data.request_id } : {}),
    };
  },
};
