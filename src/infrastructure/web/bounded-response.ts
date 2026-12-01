export class BoundedResponseError extends Error {
  readonly reason: 'empty' | 'too-large';

  constructor(reason: 'empty' | 'too-large', label: string) {
    super(label + (reason === 'empty' ? '响应为空' : '文件超过大小限制'));
    this.reason = reason;
  }
}

export async function readBoundedResponse(
  response: Response,
  maxBytes: number,
  label: string,
): Promise<Buffer> {
  if (!response.body) throw new BoundedResponseError('empty', label);
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body.cancel().catch(() => {});
    throw new BoundedResponseError('too-large', label);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new BoundedResponseError('too-large', label);
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks);
}
