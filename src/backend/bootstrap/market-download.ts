/**
 * 社区仓库（插件仓库）文件的有界下载：禁止跳转、按大小流式截断、限时。
 * 插件市场与剧本杀剧本库共用；调用方负责摘要校验和解包。
 */
export interface MarketDownloadOptions {
  fetch: typeof fetch;
  url: string | URL;
  maxBytes: number;
  /** 错误提示里的名称，例如“插件市场”。 */
  label: string;
  timeoutMs?: number;
  /** 目录类文件要求不用本地旧缓存。 */
  noCache?: boolean;
  /** GitHub Contents API 需要原始文件格式。 */
  githubRaw?: boolean;
  missingIsEmpty?: boolean;
}

export async function downloadMarketFile(options: MarketDownloadOptions): Promise<Buffer | null> {
  const response = await options.fetch(options.url, {
    signal: AbortSignal.timeout(options.timeoutMs ?? 60_000),
    redirect: 'error',
    ...(options.noCache
      ? {
          cache: 'no-store' as const,
          headers: {
            'Cache-Control': 'no-cache',
            ...(options.githubRaw ? { Accept: 'application/vnd.github.raw+json' } : {}),
          },
        }
      : {}),
  });
  if (response.status === 404 && options.missingIsEmpty) return null;
  if (!response.ok || !response.body)
    throw new Error(`${options.label}请求失败 (${response.status})`);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    if (Number(response.headers.get('content-length')) > options.maxBytes)
      throw new Error(`${options.label}文件超过大小限制`);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > options.maxBytes) throw new Error(`${options.label}文件超过大小限制`);
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  } finally {
    await reader.cancel().catch(() => {});
  }
}
