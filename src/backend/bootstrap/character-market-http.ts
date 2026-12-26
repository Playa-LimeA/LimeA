import {
  BoundedResponseError,
  readBoundedResponse,
} from '../../infrastructure/web/bounded-response.ts';

export type CharacterMarketErrorCode =
  | 'character-market-http-error'
  | 'character-market-network-error'
  | 'character-market-timeout'
  | 'character-market-response-too-large'
  | 'character-market-invalid-data'
  | 'character-market-changed';

export class CharacterMarketError extends Error {
  readonly code: CharacterMarketErrorCode;
  constructor(code: CharacterMarketErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'CharacterMarketError';
    this.code = code;
  }
}

function networkErrorCode(error: unknown): string | null {
  for (const candidate of [error, (error as { cause?: unknown } | null)?.cause]) {
    if (!candidate || typeof candidate !== 'object') continue;
    const code = Reflect.get(candidate, 'code');
    if (typeof code === 'string' && /^[A-Z0-9_]{2,40}$/.test(code)) return code;
  }
  return null;
}

// 请求已收到响应头后仍可能在读取正文时超时或断流。
function marketRequestError(error: unknown): CharacterMarketError {
  if (error instanceof CharacterMarketError) return error;
  if (error instanceof BoundedResponseError) {
    return new CharacterMarketError(
      error.reason === 'too-large'
        ? 'character-market-response-too-large'
        : 'character-market-invalid-data',
      error.message,
      { cause: error },
    );
  }
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
    return new CharacterMarketError('character-market-timeout', '角色商店请求超时', {
      cause: error,
    });
  const code = networkErrorCode(error);
  return new CharacterMarketError(
    'character-market-network-error',
    code ? `角色商店网络请求失败 (${code})` : '角色商店网络请求失败',
    { cause: error },
  );
}

export async function fetchMarketResponse(
  fetcher: typeof fetch,
  url: URL,
  init: RequestInit,
): Promise<Response> {
  try {
    return await fetcher(url, init);
  } catch (error) {
    throw marketRequestError(error);
  }
}

/** 角色商店的清单、归档及社区响应共用大小限制。错误正文也必须有界读取。 */
export async function readMarketBody(response: Response, maxBytes: number): Promise<Buffer> {
  try {
    return await readBoundedResponse(response, maxBytes, '角色商店');
  } catch (error) {
    throw marketRequestError(error);
  }
}

export async function readMarketResponse(response: Response, maxBytes: number): Promise<Buffer> {
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new CharacterMarketError(
      'character-market-http-error',
      `角色商店请求失败 (${response.status})`,
    );
  }
  const bytes = await readMarketBody(response, maxBytes);
  if (!bytes.length)
    throw new CharacterMarketError('character-market-invalid-data', '角色商店响应为空');
  return bytes;
}
