import { fetch as fetchHttp } from 'undici';
import { isIP } from 'node:net';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import { WEB_SEARCH_MAX_BODY_BYTES } from '../../shared/contracts/tools/web-search.ts';
import type { ScopedSearchHttpClient } from '../../plugins/backend/search-api.ts';
import type { SearchHttpFactory } from '../../application/ports/search-http.ts';
import {
  abortable,
  createPinnedAgent,
  isPublicAddress,
  normalizedHostname,
  resolveAddressesFromDns,
} from './network.ts';

export function searchError(code: string): FileReadError {
  return new FileReadError(code);
}
/** 实现应用层 `SearchHttpFactory` 端口。 */
export function createSearchHttp(
  options: Parameters<SearchHttpFactory>[0],
): ScopedSearchHttpClient {
  const base = new URL(options.endpoint.endsWith('/') ? options.endpoint : `${options.endpoint}/`);
  if (base.origin !== options.approvedOrigin) throw searchError('search-domain-not-approved');
  let requests = 0;
  return {
    async post(path, body, headers) {
      if (++requests > 1) throw searchError('search-request-limit');
      if (path.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(path) || path.includes('\\'))
        throw searchError('search-invalid-endpoint');
      const url = new URL(path, base);
      if (url.origin !== base.origin || url.username || url.password || url.hash)
        throw searchError('search-invalid-endpoint');
      const encoded = JSON.stringify(body);
      if (
        Buffer.byteLength(encoded) > 16384 ||
        Object.entries(headers ?? {}).some(
          ([key, value]) =>
            key.length > 128 ||
            value.length > 16384 ||
            /[\r\n]/.test(key + value) ||
            /^(host|connection|content-length|transfer-encoding|cookie)$/i.test(key),
        )
      )
        throw searchError('search-invalid-request');
      options.signal.throwIfAborted();
      const addresses = await abortable(resolveAddressesFromDns(url.hostname), options.signal);
      if (
        !options.fullAccess &&
        !isIP(normalizedHostname(url.hostname)) &&
        addresses.some((a) => !isPublicAddress(a.address))
      )
        throw searchError('search-private-network-denied');
      const agent = createPinnedAgent(url.hostname, addresses);
      try {
        const response = await fetchHttp(url, {
          method: 'POST',
          redirect: 'manual',
          signal: options.signal,
          dispatcher: agent,
          body: encoded,
          headers: {
            ...headers,
            'content-type': 'application/json',
            accept: 'application/json',
            'user-agent': 'LimeA WebSearch/0.1',
          },
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw searchError(
            response.status === 401 || response.status === 403
              ? 'search-auth-failed'
              : response.status === 402
                ? 'search-quota-exhausted'
                : response.status === 429
                  ? 'search-rate-limited'
                  : response.status >= 300 && response.status < 400
                    ? 'search-redirect-denied'
                    : 'search-service-unavailable',
          );
        }
        if (!response.headers.get('content-type')?.toLowerCase().includes('application/json')) {
          await response.body?.cancel();
          throw searchError('search-invalid-response');
        }
        if (Number(response.headers.get('content-length')) > WEB_SEARCH_MAX_BODY_BYTES) {
          await response.body?.cancel();
          throw searchError('search-response-too-large');
        }
        const reader = response.body?.getReader();
        if (!reader) throw searchError('search-invalid-response');
        const chunks: Uint8Array[] = [];
        let total = 0;
        try {
          while (true) {
            options.signal.throwIfAborted();
            const { done, value } = await reader.read();
            if (done) break;
            total += value.length;
            if (total > WEB_SEARCH_MAX_BODY_BYTES) {
              await reader.cancel();
              throw searchError('search-response-too-large');
            }
            chunks.push(value);
          }
        } finally {
          reader.releaseLock();
        }
        try {
          return JSON.parse(Buffer.concat(chunks, total).toString('utf8')) as unknown;
        } catch {
          throw searchError('search-invalid-response');
        }
      } finally {
        await agent.destroy();
      }
    },
  };
}
