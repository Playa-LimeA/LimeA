import type { ConnectionHttpResponse } from '@limea/plugin-api';
import { pluginToolName } from '../../../harness/ports/plugin-tool-name.ts';
import { GITHUB_PLUGIN_ID } from '../../../shared/contracts/connections.ts';
import { checkGithubRead, githubOrigin } from './github-operations.ts';
import { exactQueryParams } from './group-query.ts';
import type { GroupReadRequest } from './group-connector-tools.ts';

export const groupGithubToolIds = ['list_repositories', 'read', 'write'] as const;

const tools = new Map<string, (typeof groupGithubToolIds)[number]>(
  groupGithubToolIds.map((id) => [pluginToolName(GITHUB_PLUGIN_ID, id), id]),
);

export const githubInstallationsPath = '/user/installations';

export function groupGithubInstallationIds(result: ConnectionHttpResponse): string[] {
  if (result.status < 200 || result.status >= 300) return [];
  try {
    const installations: unknown = JSON.parse(result.body)?.installations;
    if (!Array.isArray(installations)) return [];
    return installations.slice(0, 10).flatMap((item: unknown) => {
      if (!item || typeof item !== 'object' || !('id' in item)) return [];
      const raw = item.id;
      const id =
        typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0
          ? String(raw)
          : typeof raw === 'string' && /^[1-9]\d{0,19}$/.test(raw)
            ? raw
            : null;
      return id ? [id] : [];
    });
  } catch {
    return [];
  }
}

export function permitsGroupGithubRead(
  name: string,
  input: unknown,
  request: GroupReadRequest,
  hits?: ReadonlySet<string>,
): boolean {
  if (request.method !== 'GET' || request.body !== undefined) return false;
  const { path } = request;
  if (!path.startsWith('/')) return false;
  const url = new URL(path, githubOrigin);
  try {
    checkGithubRead({ provider: 'github', method: 'GET', url: url.href });
  } catch {
    return false;
  }
  const args = (input ?? {}) as Record<string, unknown>;
  switch (tools.get(name)) {
    case 'list_repositories': {
      if (url.pathname === githubInstallationsPath) {
        return exactQueryParams(url.searchParams, {
          per_page: 10,
          page: args.page === undefined ? 1 : String(args.page),
        });
      }
      const match = /^\/user\/installations\/([1-9]\d{0,19})\/repositories$/.exec(url.pathname);
      return Boolean(
        match && exactQueryParams(url.searchParams, { per_page: 10 }) && hits?.has(match[1]!),
      );
    }
    case 'read': {
      // The plugin sends input.path verbatim; URL parsing percent-encodes it the same way on both sides.
      if (
        typeof args.path !== 'string' ||
        !args.path.startsWith('/') ||
        /[?#]/.test(args.path) ||
        url.pathname !== new URL(args.path, githubOrigin).pathname
      )
        return false;
      if (
        args.query !== undefined &&
        (typeof args.query !== 'object' || args.query === null || Array.isArray(args.query))
      )
        return false;
      const expected: Record<string, string> = { per_page: '10' };
      for (const [key, value] of Object.entries((args.query as Record<string, unknown>) ?? {})) {
        if (typeof value !== 'string') return false;
        expected[key] = value;
      }
      return exactQueryParams(url.searchParams, expected);
    }
    default:
      return false;
  }
}
