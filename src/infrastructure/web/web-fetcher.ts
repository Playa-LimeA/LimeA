import { isIP } from 'node:net';
import { Readability } from '@mozilla/readability';
import { JSDOM } from 'jsdom';
import { fetch as undiciFetch } from 'undici';
import {
  abortable,
  normalizedHostname,
  isPublicAddress,
  resolveAddressesFromDns,
  createPinnedAgent,
  type WebAddress,
  type ResolveAddresses,
} from './network.ts';
import type { Dispatcher } from 'undici';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import type { WebFetcher, WebFetchScope } from '../../harness/ports/web-fetch.ts';
import {
  WEB_FETCH_MAX_BODY_BYTES,
  WEB_FETCH_MAX_CONTENT_BYTES,
  WEB_FETCH_MAX_REDIRECTS,
  WEB_FETCH_TIMEOUT_MS,
  webFetchInputSchema,
  webFetchResultSchema,
  type WebFetchInput,
  type WebFetchResult,
} from '../../shared/contracts/tools/web-fetch.ts';

type FetchResponse = Awaited<ReturnType<typeof undiciFetch>>;
function webError(code: string): FileReadError {
  const error = new FileReadError(code);
  error.name = 'WebFetchError';
  return error;
}

async function readBody(
  response: FetchResponse,
  signal: AbortSignal,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (!response.body) return { bytes: new Uint8Array(), truncated: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let truncated = false;
  try {
    while (true) {
      if (signal.aborted) throw signal.reason;
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      const remaining = WEB_FETCH_MAX_BODY_BYTES - totalBytes;
      if (value.byteLength > remaining) {
        if (remaining > 0) chunks.push(value.subarray(0, remaining));
        totalBytes += Math.max(0, remaining);
        truncated = true;
        await reader.cancel();
        break;
      }
      chunks.push(value);
      totalBytes += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes, truncated };
}

function decodeBody(bytes: Uint8Array, contentType: string): string {
  const charset = /charset\s*=\s*["']?([^;\s"']+)/i.exec(contentType)?.[1];
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

function truncateUtf8(value: string, maxBytes: number): string {
  if (new TextEncoder().encode(value).byteLength <= maxBytes) return value;
  let result = '';
  let bytes = 0;
  for (const character of value) {
    const length = new TextEncoder().encode(character).byteLength;
    if (bytes + length > maxBytes) break;
    result += character;
    bytes += length;
  }
  return result;
}

function extractPage(
  html: string,
  contentType: string,
  url: string,
): {
  title: string | null;
  siteName: string | null;
  byline: string | null;
  excerpt: string | null;
  content: string;
} {
  let dom: JSDOM | undefined;
  try {
    if (contentType.startsWith('text/plain')) {
      dom = new JSDOM('', { url });
      dom.window.document.body.textContent = html;
    } else {
      dom = new JSDOM(html, {
        url,
        contentType: contentType.includes('application/xhtml+xml')
          ? 'application/xhtml+xml'
          : 'text/html',
      });
    }
    const document = dom.window.document;
    document
      .querySelectorAll(
        'script,style,noscript,template,svg,canvas,iframe,object,nav,header,footer,aside',
      )
      .forEach((element) => element.remove());
    const article = new Readability(document, { maxElemsToParse: 30_000 }).parse();
    const fallback = document.querySelector('main,article') ?? document.body;
    const content = article?.textContent?.trim() || fallback?.textContent?.trim() || '';
    return {
      title: article?.title?.trim() || document.title.trim() || null,
      siteName: article?.siteName?.trim() || null,
      byline: article?.byline?.trim() || null,
      excerpt: article?.excerpt?.trim() || null,
      content,
    };
  } catch {
    throw webError('web-fetch-parse-failed');
  } finally {
    dom?.window.close();
  }
}

function createResult(input: {
  url: string;
  finalUrl: string;
  status: number;
  title?: string | null;
  siteName?: string | null;
  byline?: string | null;
  excerpt?: string | null;
  content?: string;
  bodyTruncated?: boolean;
  redirectBlocked?: boolean;
  redirectUrl?: string | null;
}): WebFetchResult {
  const content = truncateUtf8(input.content ?? '', WEB_FETCH_MAX_CONTENT_BYTES);
  return webFetchResultSchema.parse({
    type: 'web-fetch',
    url: input.url,
    finalUrl: input.finalUrl,
    status: input.status,
    title: input.title?.slice(0, 512) ?? null,
    siteName: input.siteName?.slice(0, 256) ?? null,
    byline: input.byline?.slice(0, 256) ?? null,
    excerpt: input.excerpt?.slice(0, 1_024) ?? null,
    content,
    contentBytes: new TextEncoder().encode(content).byteLength,
    bodyTruncated: input.bodyTruncated ?? false,
    redirectBlocked: input.redirectBlocked ?? false,
    redirectUrl: input.redirectUrl ?? null,
  });
}

export function createWebFetcher(
  options: {
    resolveAddresses?: ResolveAddresses;
    createDispatcher?: (hostname: string, addresses: readonly WebAddress[]) => Dispatcher;
  } = {},
): WebFetcher {
  const resolveAddresses = options.resolveAddresses ?? resolveAddressesFromDns;
  const createDispatcher = options.createDispatcher ?? createPinnedAgent;
  return {
    async fetch(input: WebFetchInput, scope: WebFetchScope): Promise<WebFetchResult> {
      const parsed = webFetchInputSchema.safeParse(input);
      if (!parsed.success) throw webError('web-fetch-invalid-url');
      const requestedUrl = new URL(parsed.data.url);
      if (scope.approvedWebOrigin !== requestedUrl.origin)
        throw webError('web-fetch-domain-not-approved');
      if (scope.signal.aborted) throw webError('web-fetch-cancelled');

      const requestController = new AbortController();
      let timedOut = false;
      const abortFromScope = () => requestController.abort(scope.signal.reason);
      scope.signal.addEventListener('abort', abortFromScope, { once: true });
      const timer = setTimeout(() => {
        timedOut = true;
        requestController.abort(new Error('web-fetch-timeout'));
      }, WEB_FETCH_TIMEOUT_MS);
      let agent: Dispatcher | undefined;
      let currentUrl = requestedUrl;
      const visited = new Set<string>([currentUrl.href]);
      try {
        let addresses: readonly WebAddress[];
        try {
          addresses = await abortable(
            resolveAddresses(requestedUrl.hostname),
            requestController.signal,
          );
        } catch (error) {
          if (timedOut) throw webError('web-fetch-timeout');
          if (scope.signal.aborted) throw webError('web-fetch-cancelled');
          if (error instanceof FileReadError) throw error;
          throw webError('web-fetch-dns-failed');
        }
        if (addresses.length === 0) throw webError('web-fetch-dns-failed');
        const hasPrivateAddress = addresses.some(({ address }) => !isPublicAddress(address));
        const explicitIpTarget = isIP(normalizedHostname(requestedUrl.hostname)) !== 0;
        if (!scope.fullAccess && hasPrivateAddress && !explicitIpTarget)
          throw webError('web-fetch-private-network-denied');

        agent = createDispatcher(requestedUrl.hostname, addresses);
        for (let redirects = 0; ; redirects++) {
          if (requestController.signal.aborted) {
            throw webError(
              timedOut
                ? 'web-fetch-timeout'
                : scope.signal.aborted
                  ? 'web-fetch-cancelled'
                  : 'web-fetch-network-failed',
            );
          }
          let response: FetchResponse;
          try {
            response = await undiciFetch(currentUrl, {
              method: 'GET',
              redirect: 'manual',
              signal: requestController.signal,
              dispatcher: agent,
              headers: {
                accept: 'text/html, application/xhtml+xml, text/plain;q=0.9',
                'user-agent': 'LimeA WebFetch/0.1',
              },
            });
          } catch {
            if (timedOut) throw webError('web-fetch-timeout');
            if (scope.signal.aborted) throw webError('web-fetch-cancelled');
            throw webError('web-fetch-network-failed');
          }

          const location = response.headers.get('location');
          if ([301, 302, 303, 307, 308].includes(response.status) && location) {
            let nextUrl: URL;
            try {
              nextUrl = new URL(location, currentUrl);
            } catch {
              await response.body?.cancel();
              throw webError('web-fetch-invalid-url');
            }
            if (
              (nextUrl.protocol !== 'http:' && nextUrl.protocol !== 'https:') ||
              nextUrl.username ||
              nextUrl.password
            ) {
              await response.body?.cancel();
              throw webError('web-fetch-invalid-url');
            }
            if (nextUrl.origin !== requestedUrl.origin) {
              await response.body?.cancel();
              return createResult({
                url: requestedUrl.href,
                finalUrl: currentUrl.href,
                status: response.status,
                redirectBlocked: true,
                redirectUrl: nextUrl.href,
              });
            }
            if (visited.has(nextUrl.href)) {
              await response.body?.cancel();
              throw webError('web-fetch-redirect-loop');
            }
            if (redirects >= WEB_FETCH_MAX_REDIRECTS) {
              await response.body?.cancel();
              throw webError('web-fetch-redirect-limit');
            }
            await response.body?.cancel();
            visited.add(nextUrl.href);
            currentUrl = nextUrl;
            continue;
          }

          const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
          if (
            !contentType.startsWith('text/html') &&
            !contentType.startsWith('application/xhtml+xml') &&
            !contentType.startsWith('text/plain')
          ) {
            await response.body?.cancel();
            throw webError('web-fetch-content-type-unsupported');
          }
          const body = await readBody(response, requestController.signal);
          if (requestController.signal.aborted) {
            throw webError(
              timedOut
                ? 'web-fetch-timeout'
                : scope.signal.aborted
                  ? 'web-fetch-cancelled'
                  : 'web-fetch-network-failed',
            );
          }
          const extracted = extractPage(
            decodeBody(body.bytes, contentType),
            contentType,
            currentUrl.href,
          );
          return createResult({
            url: requestedUrl.href,
            finalUrl: currentUrl.href,
            status: response.status,
            ...extracted,
            bodyTruncated: body.truncated,
          });
        }
      } catch (error) {
        if (error instanceof FileReadError) throw error;
        if (timedOut) throw webError('web-fetch-timeout');
        if (scope.signal.aborted) throw webError('web-fetch-cancelled');
        throw webError('web-fetch-network-failed');
      } finally {
        clearTimeout(timer);
        scope.signal.removeEventListener('abort', abortFromScope);
        await agent?.close().catch(() => {});
      }
    },
  };
}
