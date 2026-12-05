import { pluginToolName } from '../../../harness/ports/plugin-tool-name.ts';
import { BAIDU_NETDISK_PLUGIN_ID } from '../../../shared/contracts/connections.ts';
import { baiduNetdiskOrigin, checkBaiduNetdiskRead } from './baidu-netdisk-operations.ts';
import { exactQueryParams } from './group-query.ts';
import type { GroupReadRequest } from './group-connector-tools.ts';

export const groupBaiduNetdiskToolIds = [
  'get_quota',
  'list_files',
  'search_files',
  'get_file_metas',
  'create_folder',
  'rename_file',
  'move_files',
  'copy_files',
  'delete_files',
] as const;

const tools = new Map<string, (typeof groupBaiduNetdiskToolIds)[number]>(
  groupBaiduNetdiskToolIds.map((id) => [pluginToolName(BAIDU_NETDISK_PLUGIN_ID, id), id]),
);

function serializeFsidsParam(fsids: unknown): string | null {
  if (!Array.isArray(fsids) || fsids.length < 1 || fsids.length > 50) return null;
  const serialized: string[] = [];
  for (const item of fsids) {
    const raw = typeof item === 'number' ? String(Math.trunc(item)) : String(item ?? '').trim();
    if (!/^[1-9]\d{0,18}$/.test(raw)) return null;
    serialized.push(raw);
  }
  return `[${serialized.join(',')}]`;
}

function presentParam(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return String(value);
}

export function permitsGroupBaiduNetdiskRead(
  name: string,
  input: unknown,
  request: GroupReadRequest,
): boolean {
  if (request.method !== 'GET' || request.body !== undefined) return false;
  const { path } = request;
  if (!path.startsWith('/')) return false;
  const url = new URL(path, baiduNetdiskOrigin);
  try {
    checkBaiduNetdiskRead({ provider: 'baidu-netdisk', method: 'GET', url: url.href });
  } catch {
    return false;
  }
  const args = (input ?? {}) as Record<string, unknown>;
  switch (tools.get(name)) {
    case 'get_quota':
      return (
        url.pathname === '/api/quota' &&
        exactQueryParams(url.searchParams, {
          checkfree: args.checkfree === false ? '0' : '1',
          checkexpire: args.checkexpire === false ? '0' : '1',
        })
      );
    case 'list_files':
      return (
        url.pathname === '/rest/2.0/xpan/file' &&
        exactQueryParams(url.searchParams, {
          method: 'list',
          dir: presentParam(args.dir ?? '/'),
          order: presentParam(args.order),
          desc: args.desc === undefined ? undefined : args.desc ? '1' : '0',
          start: presentParam(args.start),
          limit: presentParam(args.limit ?? 50),
          folder: args.folderOnly ? '1' : undefined,
        })
      );
    case 'search_files':
      return (
        url.pathname === '/rest/2.0/xpan/file' &&
        typeof args.key === 'string' &&
        args.key !== '' &&
        exactQueryParams(url.searchParams, {
          method: 'search',
          key: args.key,
          dir: presentParam(args.dir),
          page: presentParam(args.page ?? 1),
          num: presentParam(args.num ?? 50),
          recursion: args.recursion === false ? '0' : '1',
        })
      );
    case 'get_file_metas': {
      const fsids = serializeFsidsParam(args.fsids);
      return (
        url.pathname === '/rest/2.0/xpan/multimedia' &&
        fsids !== null &&
        exactQueryParams(url.searchParams, {
          method: 'filemetas',
          fsids,
          thumb: args.thumb ? '1' : undefined,
          extra: args.extra ? '1' : undefined,
        })
      );
    }
    default:
      return false;
  }
}
