import { isPublicAddress, normalizedHostname } from './network.ts';

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_BYTES = 256 * 1024;
const DEFAULT_MAX_ORIGINS = 500;

export type SiteIconFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface SiteIconLoader {
  get(url: string): Promise<string | null>;
}

function isIpLiteral(hostname: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) || hostname.includes(':');
}

function sameSite(a: string, b: string): boolean {
  return a === b || a === `www.${b}` || b === `www.${a}`;
}

function webOrigin(url: string): { origin: string; hostname: string } | null {
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    if (parsed.username || parsed.password) return null;
    // 模型输出是不可信内容：不替它探测本机与内网地址。
    const hostname = normalizedHostname(parsed.hostname);
    if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local'))
      return null;
    if (isIpLiteral(hostname) && !isPublicAddress(hostname)) return null;
    return { origin: parsed.origin, hostname };
  } catch {
    return null;
  }
}

async function readCapped(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function contentType(response: Response): string {
  return response.headers.get('content-type')?.split(';')[0]?.trim() ?? '';
}

function declaredIcons(html: string, baseUrl: string): string[] {
  const tags = html.match(/<link\b[^>]*>/gi) ?? [];
  return tags.flatMap((tag) => {
    if (!/rel\s*=\s*["']?[^"'>]*icon/i.test(tag)) return [];
    const href = /href\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (!href) return [];
    try {
      const resolved = new URL(href, baseUrl);
      // 声明里的图标常放在 CDN 上，允许跨站，但仍拒绝本机与内网地址。
      return webOrigin(resolved.href) ? [resolved.href] : [];
    } catch {
      return [];
    }
  });
}

/** 每个域名只抓一次 favicon：失败也缓存，避免反复请求。 */
export function createSiteIconLoader(options: {
  fetch: SiteIconFetch;
  timeoutMs?: number;
  maxBytes?: number;
  maxOrigins?: number;
}): SiteIconLoader {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxOrigins = options.maxOrigins ?? DEFAULT_MAX_ORIGINS;
  const cache = new Map<string, Promise<string | null>>();
  const init = (): RequestInit => ({
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'follow',
    headers: { accept: 'image/*,text/html;q=0.8,*/*;q=0.5' },
  });

  async function imageData(
    response: Response,
    expectedHostname: string | null,
  ): Promise<string | null> {
    const final = webOrigin(response.url);
    if (!final) return null;
    // 自己猜的 /favicon.ico 只接受同站结果；页面显式声明的图标允许跨站。
    if (expectedHostname && !sameSite(final.hostname, expectedHostname)) return null;
    const type = contentType(response);
    if (!type.startsWith('image/')) return null;
    const bytes = await readCapped(response, maxBytes);
    if (!bytes || bytes.byteLength === 0) return null;
    return `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;
  }

  async function fetchImage(url: string): Promise<string | null> {
    const response = await options.fetch(url, init());
    if (!response.ok) return null;
    return imageData(response, null);
  }

  async function htmlIcons(response: Response): Promise<string | null> {
    if (!contentType(response).startsWith('text/html')) return null;
    const bytes = await readCapped(response, maxBytes);
    if (!bytes) return null;
    const html = new TextDecoder().decode(bytes);
    for (const candidate of declaredIcons(html, response.url)) {
      const icon = await fetchImage(candidate);
      if (icon) return icon;
    }
    return null;
  }

  async function fetchIcon(origin: string, hostname: string): Promise<string | null> {
    try {
      const response = await options.fetch(`${origin}/favicon.ico`, init());
      if (response.ok) {
        const direct = await imageData(response, hostname);
        if (direct) return direct;
        if (contentType(response).startsWith('text/html')) {
          const declared = await htmlIcons(response);
          if (declared) return declared;
        }
      } else {
        // 没有 /favicon.ico 时，退一步从首页的 <link rel="icon"> 里找。
        const page = await options.fetch(`${origin}/`, init());
        if (page.ok) {
          const declared = await htmlIcons(page);
          if (declared) return declared;
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  return {
    get(url: string): Promise<string | null> {
      const parsed = webOrigin(url);
      if (!parsed) return Promise.resolve(null);
      const cached = cache.get(parsed.origin);
      if (cached) return cached;
      if (cache.size >= maxOrigins) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      const request = fetchIcon(parsed.origin, parsed.hostname);
      cache.set(parsed.origin, request);
      return request;
    },
  };
}
