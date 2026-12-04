import { pluginToolName } from '../../../harness/ports/plugin-tool-name.ts';
import { GMAIL_PLUGIN_ID } from '../../../shared/contracts/connections.ts';
import { checkGmailRead, gmailOrigin } from './gmail-operations.ts';
import type { ConnectionHttpResponse } from '@limea/plugin-api';
import type { GroupReadRequest } from './group-connector-tools.ts';

export const groupGmailToolIds = [
  'search_messages',
  'get_message',
  'get_thread',
  'list_labels',
  'create_draft',
  'send_message',
  'change_message',
  'trash_message',
] as const;

const tools = new Map<string, (typeof groupGmailToolIds)[number]>(
  groupGmailToolIds.map((id) => [pluginToolName(GMAIL_PLUGIN_ID, id), id]),
);
export const teamGroupGmailToolId = (name: string) => tools.get(name);
export const isTeamGroupGmailTool = (name: string) => tools.has(name);

export const gmailMessageListPath = '/gmail/v1/users/me/messages';
const gmailId = /^[\w-]{1,128}$/;

export function groupGmailSearchResultIds(result: ConnectionHttpResponse, limit: number): string[] {
  if (
    result.status < 200 ||
    result.status >= 300 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 10
  )
    return [];
  try {
    const messages: unknown = JSON.parse(result.body)?.messages;
    if (!Array.isArray(messages)) return [];
    return messages
      .slice(0, limit)
      .flatMap((message: unknown) =>
        message &&
        typeof message === 'object' &&
        'id' in message &&
        typeof message.id === 'string' &&
        gmailId.test(message.id)
          ? [message.id]
          : [],
      );
  } catch {
    return [];
  }
}

export function permitsGroupGmailRead(
  name: string,
  input: unknown,
  request: GroupReadRequest,
  searchHits?: ReadonlySet<string>,
): boolean {
  if (request.method !== 'GET' || request.body !== undefined) return false;
  const { path } = request;
  if (!path.startsWith('/gmail/v1/users/me/')) return false;
  const url = new URL(path, gmailOrigin);
  try {
    checkGmailRead({ provider: 'google', method: 'GET', url: url.href });
  } catch {
    return false;
  }
  const prefix = '/gmail/v1/users/me/';
  const args = (input ?? {}) as Record<string, unknown>;
  switch (tools.get(name)) {
    case 'search_messages': {
      if (url.pathname === prefix + 'messages')
        return (
          url.searchParams.get('q') === (args.query ?? null) &&
          url.searchParams.get('pageToken') === (args.pageToken ?? null) &&
          url.searchParams.get('maxResults') === String(args.limit ?? 5)
        );
      // The connector hydrates each search hit's sender and subject with a metadata-only GET.
      const match = /^\/gmail\/v1\/users\/me\/messages\/([\w-]{1,128})$/.exec(url.pathname);
      return Boolean(match && url.search === '?format=metadata' && searchHits?.has(match[1]!));
    }
    case 'get_message':
      return (
        url.pathname === prefix + 'messages/' + args.messageId && url.search === '?format=full'
      );
    case 'get_thread':
      return url.pathname === prefix + 'threads/' + args.threadId && url.search === '?format=full';
    case 'list_labels':
      return url.pathname === prefix + 'labels' && !url.search;
    default:
      return false;
  }
}
