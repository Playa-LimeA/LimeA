import { z } from 'zod';
import { SESSION_TTL } from './store.ts';

const MAX_BODY = 4096;

export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status = 400,
  ) {
    super(code);
  }
}

export async function readBody<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  const type = request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') throw new ApiError('unsupported_media_type', 415);
  const reader = request.body?.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY) {
      await reader.cancel();
      throw new ApiError('body_too_large', 413);
    }
    text += decoder.decode(value, { stream: true });
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ApiError('invalid_request');
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ApiError('invalid_request');
  return parsed.data;
}

// 本地开发走 http://localhost，浏览器不接受带 __Host- 和 Secure 的 Cookie。
const isLocal = (webOrigin: string) => webOrigin.startsWith('http://localhost');
const cookieName = (webOrigin: string) => (isLocal(webOrigin) ? 'session' : '__Host-session');

export function sessionCookie(webOrigin: string, token: string, maxAge = SESSION_TTL / 1000) {
  const secure = isLocal(webOrigin) ? '' : '; Secure';
  return `${cookieName(webOrigin)}=${token}; Path=/; HttpOnly${secure}; SameSite=Lax; Max-Age=${maxAge}`;
}

export function readCookie(request: Request, webOrigin: string): string | undefined {
  const prefix = `${cookieName(webOrigin)}=`;
  return request.headers
    .get('Cookie')
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix))
    ?.slice(prefix.length);
}
