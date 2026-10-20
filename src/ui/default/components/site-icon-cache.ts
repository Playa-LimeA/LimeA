const MAX_CACHED_ORIGINS = 500;
const iconCache = new Map<string, Promise<string | null>>();

export function siteOrigin(url: string): string | null {
  try {
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.origin : null;
  } catch {
    return null;
  }
}

/** 按 origin 去重：同一站点在一轮会话里只请求一次，失败也缓存。 */
export function loadSiteIcon(url: string): Promise<string | null> {
  const origin = siteOrigin(url);
  if (!origin) return Promise.resolve(null);
  const cached = iconCache.get(origin);
  if (cached) return cached;
  if (iconCache.size >= MAX_CACHED_ORIGINS) {
    const oldest = iconCache.keys().next().value;
    if (oldest !== undefined) iconCache.delete(oldest);
  }
  const bridge = typeof window === 'undefined' ? undefined : window.limea;
  const request = bridge
    ? bridge.getSiteIcon(origin).catch(() => null)
    : Promise.resolve<string | null>(null);
  iconCache.set(origin, request);
  return request;
}
