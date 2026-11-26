import { readBoundedResponse } from '../../infrastructure/web/bounded-response.ts';

/** 角色商店的清单、归档及社区响应共用大小限制。错误正文也必须有界读取。 */
export const readMarketBody = (response: Response, maxBytes: number): Promise<Buffer> =>
  readBoundedResponse(response, maxBytes, '角色商店');

export async function readMarketResponse(response: Response, maxBytes: number): Promise<Buffer> {
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`角色商店请求失败 (${response.status})`);
  }
  return readMarketBody(response, maxBytes);
}
