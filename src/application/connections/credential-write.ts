import { githubOrigin, canonicalGithubWrite } from './providers/github-operations.ts';
import { canonicalGmailWrite, gmailWireBody, gmailOrigin } from './providers/gmail-operations.ts';
import { canonicalTodoistWrite, todoistOrigin } from './providers/todoist-operations.ts';
import { canonicalDida365Write, dida365Origin } from './providers/dida365-operations.ts';
import {
  assertBaiduNetdiskErrno,
  baiduNetdiskWireRequest,
  canonicalBaiduNetdiskWrite,
} from './providers/baidu-netdisk-operations.ts';
import { ConnectionError, type Registration } from '../../shared/contracts/connections.ts';
import { canonicalNotionWrite } from './providers/notion-write.ts';
export { canonicalNotionWrite } from './providers/notion-write.ts';

export function createCredentialWriter(
  fetcher: typeof fetch = fetch,
  registration: Registration = 'notion',
) {
  return async (
    input:
      | ReturnType<typeof canonicalNotionWrite>
      | ReturnType<typeof canonicalGithubWrite>
      | ReturnType<typeof canonicalTodoistWrite>
      | ReturnType<typeof canonicalDida365Write>
      | ReturnType<typeof canonicalBaiduNetdiskWrite>,
    token: string,
    signal: AbortSignal,
    beforeDispatch?: () => void,
    validateGroupDispatch?: () => Promise<void>,
  ) => {
    const google = registration === 'google';
    const github = registration === 'github';
    const todoist = registration === 'todoist';
    const dida365 = registration === 'dida365';
    const baiduNetdisk = registration === 'baidu-netdisk';
    if (github)
      canonicalGithubWrite({
        method: input.method,
        path: input.path,
        ...(input.body === undefined ? {} : { body: input.body }),
      });
    if (todoist)
      canonicalTodoistWrite({
        method: input.method,
        path: input.path,
        ...(input.body === undefined ? {} : { body: input.body }),
      });
    if (dida365)
      canonicalDida365Write({
        method: input.method,
        path: input.path,
        ...(input.body === undefined ? {} : { body: input.body }),
      });
    const baiduWire = baiduNetdisk
      ? baiduNetdiskWireRequest(
          canonicalBaiduNetdiskWrite({
            method: input.method,
            path: input.path,
            body: input.body,
          }),
          token,
        )
      : undefined;
    const body = google
      ? await gmailWireBody(
          canonicalGmailWrite({ method: input.method, path: input.path, body: input.body }),
        )
      : baiduWire
        ? baiduWire.body
        : input.bodyText;
    const targetUrl = baiduWire
      ? baiduWire.url
      : (github
          ? githubOrigin
          : google
            ? gmailOrigin
            : todoist
              ? todoistOrigin
              : dida365
                ? dida365Origin
                : 'https://api.notion.com') + input.path;
    try {
      if (validateGroupDispatch) await validateGroupDispatch();
      signal.throwIfAborted();
      beforeDispatch?.();
      const response = await fetcher(targetUrl, {
        method: input.method,
        headers: baiduWire
          ? {
              Accept: 'application/json',
              'Content-Type': baiduWire.contentType,
              'User-Agent': 'pan.baidu.com',
            }
          : {
              Authorization: `Bearer ${token}`,
              ...(github
                ? { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2026-03-10' }
                : google || todoist || dida365
                  ? {}
                  : { 'Notion-Version': '2026-03-11' }),
              ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            },
        ...(body === undefined ? {} : { body }),
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        const code = [400, 409, 422].includes(response.status)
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
      if (response.status === 204 || !response.body) {
        if (baiduNetdisk) throw new ConnectionError('connection-write-unknown');
        return { status: response.status, headers: {}, body: '' };
      }
      const reader = response.body.getReader();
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
      const responseText = Buffer.concat(chunks).toString('utf8');
      if (baiduNetdisk) assertBaiduNetdiskErrno(responseText, 'write');
      return {
        status: response.status,
        headers: { 'content-type': 'application/json' },
        body: responseText,
      };
    } catch (error) {
      if (error instanceof ConnectionError) throw error;
      signal.throwIfAborted();
      // Never propagate low-level fetch errors that may embed query-string credentials.
      throw new ConnectionError('connection-write-unknown');
    }
  };
}
