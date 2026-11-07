import {
  canonicalGmailWrite,
  gmailWireBody,
  gmailOrigin,
} from '../../infrastructure/connections/gmail-operations.ts';
import { ConnectionError, type Registration } from '../../shared/contracts/connections.ts';
import { canonicalNotionWrite } from '../../infrastructure/connections/notion-write.ts';
export { canonicalNotionWrite } from '../../infrastructure/connections/notion-write.ts';

export function createCredentialWriter(
  fetcher: typeof fetch = fetch,
  registration: Registration = 'notion',
) {
  return async (
    input: ReturnType<typeof canonicalNotionWrite>,
    token: string,
    signal: AbortSignal,
  ) => {
    const google = registration === 'google';
    const body = google
      ? await gmailWireBody(
          canonicalGmailWrite({ method: input.method, path: input.path, body: input.body }),
        )
      : input.bodyText;
    const response = await fetcher((google ? gmailOrigin : 'https://api.notion.com') + input.path, {
      method: input.method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(google ? {} : { 'Notion-Version': '2026-03-11' }),
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body }),
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      const code =
        response.status === 400
          ? 'connection-write-rejected'
          : response.status === 401
            ? 'connection-reauthorization-required'
            : response.status === 403
              ? 'connection-capability-denied'
              : response.status === 404
                ? 'connection-object-unavailable'
                : response.status === 429
                  ? 'connection-rate-limited'
                  : 'connection-write-unknown';
      throw new ConnectionError(code);
    }
    const reader = response.body?.getReader();
    if (!reader) throw new ConnectionError('connection-write-unknown');
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > 1024 * 1024) throw new ConnectionError('connection-write-unknown');
        chunks.push(part.value);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    return {
      status: response.status,
      headers: { 'content-type': 'application/json' },
      body: Buffer.concat(chunks).toString('utf8'),
    };
  };
}
