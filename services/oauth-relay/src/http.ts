import { MAX_BODY, RelayError } from './protocol.ts';
import { randomSecret } from './crypto.ts';
import { callbackDocument } from './callback-page.ts';

export async function boundedText(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
): Promise<string> {
  if (!body) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new RelayError('body_too_large', 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
}
export async function requestBody(request: Request): Promise<unknown> {
  if (
    request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
  )
    throw new RelayError('unsupported_media_type', 415);
  if (Number(request.headers.get('content-length')) > MAX_BODY)
    throw new RelayError('body_too_large', 413);
  const text = await boundedText(request.body, MAX_BODY);
  try {
    return JSON.parse(text);
  } catch {
    throw new RelayError('invalid_json');
  }
}
export const secureHeaders = {
  'Cache-Control': 'no-store',
  Pragma: 'no-cache',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy':
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};
export function json(value: unknown, status = 200, headers: Record<string, string> = {}) {
  return Response.json(value, { status, headers: { ...secureHeaders, ...headers } });
}
export function callbackPage(success: boolean) {
  const nonce = randomSecret();
  return new Response(callbackDocument(success, nonce), {
    status: success ? 200 : 400,
    headers: {
      ...secureHeaders,
      // Callback URLs carry authorization codes; prevent proxy-injected analytics scripts.
      'Cache-Control': 'no-store, no-transform',
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': `${secureHeaders['Content-Security-Policy']}; style-src 'nonce-${nonce}'; img-src data:`,
    },
  });
}
