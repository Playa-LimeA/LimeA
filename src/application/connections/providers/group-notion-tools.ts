import { pluginToolName } from '../../../harness/ports/plugin-tool-name.ts';
import { NOTION_PLUGIN_ID } from '../../../shared/contracts/connections.ts';
import type { GroupReadRequest } from './group-connector-tools.ts';
import { exactQueryParams } from './group-query.ts';

export const groupNotionToolIds = [
  'search',
  'page',
  'children',
  'search_sources',
  'database',
  'source',
  'query_source',
  'comments',
  'read_resource',
  'request_write',
  'create_page',
  'append_blocks',
  'update_page',
  'create_comment',
] as const;

const tools = new Map<string, (typeof groupNotionToolIds)[number]>(
  groupNotionToolIds.map((id) => [pluginToolName(NOTION_PLUGIN_ID, id), id]),
);

const notionOrigin = 'https://api.notion.com';
const uuidPattern = /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i;

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && uuidPattern.test(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

function pageSizeValue(value: unknown, fallback: number): number | null {
  if (value === undefined) return fallback;
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

function jsonDeepEqual(actual: unknown, expected: unknown): boolean {
  if (actual === expected) return true;
  if (
    actual === null ||
    expected === null ||
    typeof actual !== 'object' ||
    typeof expected !== 'object'
  )
    return false;
  if (Array.isArray(actual) || Array.isArray(expected)) {
    if (!Array.isArray(actual) || !Array.isArray(expected) || actual.length !== expected.length)
      return false;
    return actual.every((item, index) => jsonDeepEqual(item, expected[index]));
  }
  const actualKeys = Object.keys(actual);
  const expectedKeys = Object.keys(expected);
  if (actualKeys.length !== expectedKeys.length) return false;
  return expectedKeys.every(
    (key) =>
      Object.hasOwn(actual, key) &&
      jsonDeepEqual(
        (actual as Record<string, unknown>)[key],
        (expected as Record<string, unknown>)[key],
      ),
  );
}

function encodePagePropertyId(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length < 1 || raw.length > 128) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (
    !decoded ||
    decoded.length > 64 ||
    /[\\/%?#]/.test(decoded) ||
    [...decoded].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127) ||
    decoded === '.' ||
    decoded.includes('..')
  )
    return null;
  return encodeURIComponent(decoded);
}

export function permitsGroupNotionRead(
  name: string,
  input: unknown,
  request: GroupReadRequest,
): boolean {
  if (!request.path.startsWith('/v1/')) return false;
  if (request.method === 'POST' && !isPlainObject(request.body)) return false;
  let url: URL;
  try {
    url = new URL(request.path, notionOrigin);
  } catch {
    return false;
  }
  if (url.origin !== notionOrigin || url.hash) return false;
  const args = input === undefined ? {} : isPlainObject(input) ? input : null;
  if (!args) return false;
  const tool = tools.get(name);
  switch (tool) {
    case 'search': {
      if (request.method !== 'POST' || url.pathname !== '/v1/search' || url.search) return false;
      const cursor = optionalString(args.cursor);
      const expected: Record<string, unknown> = {
        filter: { property: 'object', value: 'page' },
        page_size: args.pageSize ?? 20,
        ...(cursor ? { start_cursor: cursor } : {}),
        ...('query' in args && args.query !== undefined
          ? {
              query: args.query,
              sort: { direction: 'descending', timestamp: 'last_edited_time' },
            }
          : {}),
      };
      return jsonDeepEqual(request.body, expected);
    }
    case 'search_sources': {
      if (request.method !== 'POST' || url.pathname !== '/v1/search' || url.search) return false;
      const query = optionalString(args.query);
      const cursor = optionalString(args.cursor);
      const expected: Record<string, unknown> = {
        filter: { property: 'object', value: 'data_source' },
        page_size: args.pageSize ?? 20,
        ...(query ? { query } : {}),
        ...(cursor ? { start_cursor: cursor } : {}),
      };
      return jsonDeepEqual(request.body, expected);
    }
    case 'query_source': {
      if (
        request.method !== 'POST' ||
        !isUuid(args.sourceId) ||
        url.pathname.toLowerCase() !== `/v1/data_sources/${args.sourceId.toLowerCase()}/query` ||
        url.search
      )
        return false;
      const cursor = optionalString(args.cursor);
      const expected: Record<string, unknown> = {
        page_size: args.pageSize ?? 20,
        ...(args.filter ? { filter: args.filter } : {}),
        ...(args.sorts ? { sorts: args.sorts } : {}),
        ...(cursor ? { start_cursor: cursor } : {}),
      };
      return jsonDeepEqual(request.body, expected);
    }
    case 'page':
      return (
        request.method === 'GET' &&
        request.body === undefined &&
        isUuid(args.pageId) &&
        url.pathname.toLowerCase() === `/v1/pages/${args.pageId.toLowerCase()}` &&
        !url.search
      );
    case 'children': {
      const pageSize = pageSizeValue(args.pageSize, 50);
      return (
        request.method === 'GET' &&
        request.body === undefined &&
        pageSize !== null &&
        isUuid(args.blockId) &&
        url.pathname.toLowerCase() === `/v1/blocks/${args.blockId.toLowerCase()}/children` &&
        exactQueryParams(url.searchParams, {
          page_size: pageSize,
          start_cursor: optionalString(args.cursor),
        })
      );
    }
    case 'database':
      return (
        request.method === 'GET' &&
        request.body === undefined &&
        isUuid(args.databaseId) &&
        url.pathname.toLowerCase() === `/v1/databases/${args.databaseId.toLowerCase()}` &&
        !url.search
      );
    case 'source':
      return (
        request.method === 'GET' &&
        request.body === undefined &&
        isUuid(args.sourceId) &&
        url.pathname.toLowerCase() === `/v1/data_sources/${args.sourceId.toLowerCase()}` &&
        !url.search
      );
    case 'comments': {
      const pageSize = pageSizeValue(args.pageSize, 20);
      return (
        request.method === 'GET' &&
        request.body === undefined &&
        pageSize !== null &&
        isUuid(args.blockId) &&
        url.pathname === '/v1/comments' &&
        exactQueryParams(url.searchParams, {
          block_id: args.blockId,
          page_size: pageSize,
          start_cursor: optionalString(args.cursor),
        })
      );
    }
    case 'read_resource': {
      if (request.method !== 'GET' || request.body !== undefined) return false;
      const pageSize = pageSizeValue(args.pageSize, 20);
      if (pageSize === null) return false;
      const pagination = {
        page_size: pageSize,
        start_cursor: optionalString(args.cursor),
      };
      switch (args.kind) {
        case 'block':
          return (
            isUuid(args.id) &&
            url.pathname.toLowerCase() === `/v1/blocks/${args.id.toLowerCase()}` &&
            !url.search
          );
        case 'page_property': {
          const encoded = encodePagePropertyId(args.propertyId);
          if (!isUuid(args.id) || encoded === null) return false;
          const prefix = `/v1/pages/${args.id}/properties/`;
          return (
            url.pathname.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase() &&
            url.pathname.slice(prefix.length) === encoded &&
            exactQueryParams(url.searchParams, pagination)
          );
        }
        case 'user':
          return (
            isUuid(args.id) &&
            url.pathname.toLowerCase() === `/v1/users/${args.id.toLowerCase()}` &&
            !url.search
          );
        case 'current_user':
          return url.pathname === '/v1/users/me' && !url.search;
        case 'users':
          return url.pathname === '/v1/users' && exactQueryParams(url.searchParams, pagination);
        case 'comment':
          return (
            isUuid(args.id) &&
            url.pathname.toLowerCase() === `/v1/comments/${args.id.toLowerCase()}` &&
            !url.search
          );
        case 'view':
          return (
            isUuid(args.id) &&
            url.pathname.toLowerCase() === `/v1/views/${args.id.toLowerCase()}` &&
            !url.search
          );
        case 'views': {
          if (Boolean(args.databaseId) === Boolean(args.sourceId)) return false;
          const hasDb = isUuid(args.databaseId);
          const hasSrc = isUuid(args.sourceId);
          if (!hasDb && !hasSrc) return false;
          return (
            url.pathname === '/v1/views' &&
            exactQueryParams(url.searchParams, {
              ...(hasDb
                ? { database_id: args.databaseId as string }
                : { data_source_id: args.sourceId as string }),
              ...pagination,
            })
          );
        }
        case 'templates': {
          const templateName = optionalString(args.name);
          return (
            isUuid(args.id) &&
            url.pathname.toLowerCase() === `/v1/data_sources/${args.id.toLowerCase()}/templates` &&
            exactQueryParams(url.searchParams, {
              ...(templateName ? { name: templateName } : {}),
              ...pagination,
            })
          );
        }
        case 'markdown':
          return (
            isUuid(args.id) &&
            url.pathname.toLowerCase() === `/v1/pages/${args.id.toLowerCase()}/markdown` &&
            !url.search
          );
        default:
          return false;
      }
    }
    default:
      return false;
  }
}
