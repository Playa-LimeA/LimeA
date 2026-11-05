/** 角色商店的清单、归档及社区响应共用大小限制。错误正文也必须有界读取。 */
export async function readMarketBody(response: Response, maxBytes: number): Promise<Buffer> {
  if (!response.body) throw new Error('角色商店响应为空');
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body.cancel().catch(() => {});
    throw new Error('角色商店文件超过大小限制');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error('角色商店文件超过大小限制');
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks);
}

export async function readMarketResponse(response: Response, maxBytes: number): Promise<Buffer> {
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`角色商店请求失败 (${response.status})`);
  }
  return readMarketBody(response, maxBytes);
}
