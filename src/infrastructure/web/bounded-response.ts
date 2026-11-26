export async function readBoundedResponse(
  response: Response,
  maxBytes: number,
  label: string,
): Promise<Buffer> {
  if (!response.body) throw new Error(label + '响应为空');
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body.cancel().catch(() => {});
    throw new Error(label + '文件超过大小限制');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error(label + '文件超过大小限制');
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks);
}
