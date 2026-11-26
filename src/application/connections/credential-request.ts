import { checkGithubRead } from './providers/github-operations.ts';
import { checkGmailRead } from './providers/gmail-operations.ts';
import { checkTodoistRead } from './providers/todoist-operations.ts';
import { checkDida365Read } from './providers/dida365-operations.ts';
import {
  assertBaiduNetdiskErrno,
  checkBaiduNetdiskRead,
} from './providers/baidu-netdisk-operations.ts';
import { z } from 'zod';
import type { ConnectionHttpRequest, ConnectionHttpResponse } from '@limea/plugin-api';
import { ConnectionError, type NotionRead } from '../../shared/contracts/connections.ts';

const requestSchema = z
  .object({
    provider: z.literal('notion'),
    url: z.string().max(4096),
    method: z.enum(['GET', 'POST']),
    headers: z.record(z.string(), z.string().max(128)).optional(),
    body: z.string().max(16384).optional(),
  })
  .strict();
const cursor = z.string().min(1).max(256).optional();
const search = z
  .object({
    query: z.string().max(256).optional(),
    start_cursor: cursor,
    page_size: z.number().int().min(1).max(20).optional(),
    filter: z
      .object({ property: z.literal('object'), value: z.enum(['page', 'data_source']) })
      .strict(),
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
const uuidValue = z.string().regex(new RegExp(`^${uuid}$`, 'i'));
function queryParameters(url: URL): Record<string, string> {
  const params: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [key, value] of url.searchParams) {
    if (Object.hasOwn(params, key)) throw new Error();
    params[key] = value;
  }
  return params;
}
const paging = {
  start_cursor: cursor,
  page_size: z.coerce.number().int().min(1).max(50).optional(),
};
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
    // Data source queries are read-only even though Notion uses POST.
    if (
      new RegExp(`^/v1/data_sources/${uuid}/query$`, 'i').test(url.pathname) &&
      input.method === 'POST' &&
      !url.search
    ) {
      z.object({
        start_cursor: cursor,
        page_size: z.number().int().min(1).max(20).optional(),
        filter: z.unknown().optional(),
        sorts: z.array(z.unknown()).max(10).optional(),
        result_type: z.enum(['page', 'data_source']).optional(),
      })
        .strict()
        .parse(JSON.parse(input.body ?? '{}'));
      return 'search';
    }
    if (input.method !== 'GET' || input.body !== undefined) throw new Error();
    if (new RegExp(`^/v1/pages/${uuid}$`, 'i').test(url.pathname) && !url.search) return 'page';
    if (
      new RegExp(`^/v1/(?:databases|data_sources|blocks|users|comments|views)/${uuid}$`, 'i').test(
        url.pathname,
      ) &&
      !url.search
    )
      return 'page';
    if (url.pathname === '/v1/users/me' && !url.search) return 'page';
    if (new RegExp(`^/v1/pages/${uuid}/markdown$`, 'i').test(url.pathname) && !url.search)
      return 'page';
    const property = new RegExp(`^/v1/pages/${uuid}/properties/([^/]+)$`, 'i').exec(url.pathname);
    if (property) {
      const id = decodeURIComponent(property[1]!);
      if (
        !id ||
        id.length > 256 ||
        /[\\/%?#]/.test(id) ||
        [...id].some(
          (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
        ) ||
        id === '.' ||
        id === '..'
      )
        throw new Error();
      z.object(paging).strict().parse(queryParameters(url));
      return 'children';
    }
    if (url.pathname === '/v1/users') {
      z.object(paging).strict().parse(queryParameters(url));
      return 'children';
    }
    if (url.pathname === '/v1/views') {
      z.object({
        ...paging,
        database_id: uuidValue.optional(),
        data_source_id: uuidValue.optional(),
      })
        .strict()
        .refine((value) => Boolean(value.database_id) !== Boolean(value.data_source_id))
        .parse(queryParameters(url));
      return 'children';
    }
    if (new RegExp(`^/v1/data_sources/${uuid}/templates$`, 'i').test(url.pathname)) {
      z.object({ ...paging, name: z.string().min(1).max(256).optional() })
        .strict()
        .parse(queryParameters(url));
      return 'children';
    }
    if (url.pathname === '/v1/comments') {
      const params: Record<string, string> = {};
      for (const [key, value] of url.searchParams) {
        if (key in params) throw new Error();
        params[key] = value;
      }
      z.object({
        block_id: z.string().regex(new RegExp(`^${uuid}$`, 'i')),
        start_cursor: cursor,
        page_size: z.coerce.number().int().min(1).max(50).optional(),
      })
        .strict()
        .parse(params);
      return 'children';
    }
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
    if (input.provider === 'github') checkGithubRead(input);
    else if (input.provider === 'google') checkGmailRead(input);
    else if (input.provider === 'todoist') checkTodoistRead(input);
    else if (input.provider === 'dida365') checkDida365Read(input);
    else if (input.provider === 'baidu-netdisk') checkBaiduNetdiskRead(input);
    else checkCredentialRequest(input);
    signal.throwIfAborted();
    const baiduNetdisk = input.provider === 'baidu-netdisk';
    const headers = new Headers(input.headers);
    let targetUrl = input.url;
    if (baiduNetdisk) {
      const cloned = new URL(input.url);
      cloned.searchParams.set('access_token', accessToken);
      targetUrl = cloned.href;
      headers.set('Accept', 'application/json');
      headers.set('User-Agent', 'pan.baidu.com');
    } else {
      headers.set('Authorization', `Bearer ${accessToken}`);
      if (input.provider === 'notion') headers.set('Notion-Version', '2026-03-11');
      headers.set('Content-Type', 'application/json');
      if (input.provider === 'github') {
        headers.set('Accept', 'application/vnd.github+json');
        headers.set('X-GitHub-Api-Version', '2026-03-10');
      }
    }
    try {
      const response = await fetcher(targetUrl, {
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
      const bodyText = Buffer.concat(chunks).toString('utf8');
      if (baiduNetdisk) assertBaiduNetdiskErrno(bodyText, 'read');
      return {
        status: response.status,
        headers: {
          'content-type': 'application/json',
          ...(input.provider === 'github' && response.headers.get('link')
            ? { link: response.headers.get('link')! }
            : {}),
        },
        body: bodyText,
      };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ConnectionError) throw error;
      throw new ConnectionError('connection-read-failed');
    }
  };
}
