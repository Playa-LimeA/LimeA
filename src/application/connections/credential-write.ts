import { githubOrigin, canonicalGithubWrite } from './providers/github-operations.ts';
import { canonicalGmailWrite, gmailWireBody, gmailOrigin } from './providers/gmail-operations.ts';
import { canonicalTodoistWrite, todoistOrigin } from './providers/todoist-operations.ts';
import { canonicalDida365Write, dida365Origin } from './providers/dida365-operations.ts';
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
      | ReturnType<typeof canonicalDida365Write>,
    token: string,
    signal: AbortSignal,
  ) => {
    const google = registration === 'google';
    const github = registration === 'github';
    const todoist = registration === 'todoist';
    const dida365 = registration === 'dida365';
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
    const body = google
      ? await gmailWireBody(
          canonicalGmailWrite({ method: input.method, path: input.path, body: input.body }),
        )
      : input.bodyText;
    const response = await fetcher(
      (github
        ? githubOrigin
        : google
          ? gmailOrigin
          : todoist
            ? todoistOrigin
            : dida365
              ? dida365Origin
              : 'https://api.notion.com') + input.path,
      {
        method: input.method,
        headers: {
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
      },
    );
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
    if (response.status === 204 || !response.body)
      return { status: response.status, headers: {}, body: '' };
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
    return {
      status: response.status,
      headers: { 'content-type': 'application/json' },
      body: Buffer.concat(chunks).toString('utf8'),
    };
  };
}
