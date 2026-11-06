import { z } from 'zod';
import type { ConnectionHttpRequest, ConnectionHttpResponse } from '@limea/plugin-api';
import { ConnectionError, type NotionRead } from '../../shared/contracts/connections.ts';

const requestSchema = z
  .object({
    provider: z.literal('notion'),
    url: z.string().max(4096),
    method: z.enum(['GET', 'POST']),
    headers: z.record(z.string(), z.string().max(128)).optional(),
    body: z.string().max(4096).optional(),
  })
  .strict();
const cursor = z.string().min(1).max(256).optional();
const search = z
  .object({
    query: z.string().max(256).optional(),
    start_cursor: cursor,
    page_size: z.number().int().min(1).max(20).optional(),
    filter: z.object({ property: z.literal('object'), value: z.literal('page') }).strict(),
    sort: z
      .object({
        direction: z.enum(['ascending', 'descending']),
        timestamp: z.literal('last_edited_time'),
      })
      .strict()
      .optional(),
  })
  .strict();
const uuid = '(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})';
/** Trusted registration policy: a plugin cannot choose a new token destination or expand its grant. */
export function checkCredentialRequest(raw: ConnectionHttpRequest): NotionRead {
  try {
    const input = requestSchema.parse(raw);
    const url = new URL(input.url);
    if (url.origin !== 'https://api.notion.com' || url.username || url.password || url.hash)
      throw new Error();
    for (const [key, value] of Object.entries(input.headers ?? {})) {
      if (!(
        (key.toLowerCase() === 'notion-version' && value === '2026-03-11') ||
        (key.toLowerCase() === 'content-type' && value.toLowerCase() === 'application/json')
      ))
        throw new Error();
    }
    if (url.pathname === '/v1/search' && input.method === 'POST' && !url.search) {
      search.parse(JSON.parse(input.body ?? '{}'));
      return 'search';
    }
    if (input.method !== 'GET' || input.body !== undefined) throw new Error();
    if (new RegExp(`^/v1/pages/${uuid}$`, 'i').test(url.pathname) && !url.search) return 'page';
    if (new RegExp(`^/v1/blocks/${uuid}/children$`, 'i').test(url.pathname)) {
      const params: Record<string, string> = {};
      for (const [key, value] of url.searchParams) {
        if (key in params) throw new Error();
        params[key] = value;
      }
      z.object({
        start_cursor: cursor,
        page_size: z.coerce.number().int().min(1).max(50).optional(),
      })
        .strict()
        .parse(params);
      return 'children';
    }
    throw new Error();
  } catch {
    throw new ConnectionError('connection-invalid-read');
  }
}

export function createCredentialRequester(fetcher: typeof fetch = fetch) {
  return async (
    input: ConnectionHttpRequest,
    accessToken: string,
    signal: AbortSignal,
  ): Promise<ConnectionHttpResponse> => {
    checkCredentialRequest(input);
    signal.throwIfAborted();
    const headers = new Headers(input.headers);
    headers.set('Authorization', `Bearer ${accessToken}`);
    headers.set('Notion-Version', '2026-03-11');
    headers.set('Content-Type', 'application/json');
    try {
      const response = await fetcher(input.url, {
        method: input.method,
        headers,
        ...(input.body === undefined ? {} : { body: input.body }),
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new ConnectionError(
          response.status === 401
            ? 'connection-reauthorization-required'
            : response.status === 403
              ? 'connection-capability-denied'
              : response.status === 404
                ? 'connection-object-unavailable'
                : response.status === 429
                  ? 'connection-rate-limited'
                  : 'connection-read-failed',
        );
      }
      const reader = response.body?.getReader();
      if (!reader) throw new Error();
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      try {
        for (;;) {
          const item = await reader.read();
          if (item.done) break;
          bytes += item.value.byteLength;
          if (bytes > 1024 * 1024) throw new ConnectionError('connection-response-too-large');
          chunks.push(item.value);
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      signal.throwIfAborted();
      return {
        status: response.status,
        headers: { 'content-type': 'application/json' },
        body: Buffer.concat(chunks).toString('utf8'),
      };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ConnectionError) throw error;
      throw new ConnectionError('connection-read-failed');
    }
  };
}
