import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ConnectionHttpRequest } from '@limea/plugin-api';
import { BAIDU_NETDISK_PLUGIN_ID, ConnectionError } from '../../../shared/contracts/connections.ts';
import { pluginToolName } from '../../../harness/ports/plugin-tool-name.ts';

export const baiduNetdiskOrigin = 'https://pan.baidu.com';

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function isSafePath(
  value: string,
  options: { allowRoot: boolean; allowAppRoot: boolean },
): boolean {
  if (!value.startsWith('/') || value.length > 1024) return false;
  if (value.includes('\\') || hasControlChar(value)) return false;
  if (value === '/') return options.allowRoot;
  if (value.endsWith('/') || value.includes('//')) return false;
  const segments = value.slice(1).split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return false;
  if (!options.allowRoot && segments.length === 1 && segments[0]!.toLowerCase() === 'apps')
    return false;
  if (!options.allowAppRoot && segments.length === 2 && segments[0]!.toLowerCase() === 'apps')
    return false;
  return true;
}

const readDirSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine((value) => isSafePath(value, { allowRoot: true, allowAppRoot: true }));

const writePathSchema = z
  .string()
  .min(2)
  .max(1024)
  .refine((value) => isSafePath(value, { allowRoot: false, allowAppRoot: true }));

const mutableTargetPathSchema = z
  .string()
  .min(2)
  .max(1024)
  .refine((value) => isSafePath(value, { allowRoot: false, allowAppRoot: false }));

const newNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine(
    (value) =>
      value !== '.' &&
      value !== '..' &&
      !value.includes('/') &&
      !value.includes('\\') &&
      !hasControlChar(value),
  );

const ondupSchema = z.enum(['fail', 'newcopy', 'overwrite', 'skip']);

const createDirBodySchema = z.strictObject({
  path: writePathSchema,
  rtype: z.union([z.literal(0), z.literal(1)]).optional(),
});

const renameBodySchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        path: mutableTargetPathSchema,
        newname: newNameSchema,
      }),
    )
    .min(1)
    .max(20),
});

const transferBodySchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        path: mutableTargetPathSchema,
        dest: writePathSchema,
        newname: newNameSchema.optional(),
      }),
    )
    .min(1)
    .max(20),
  ondup: ondupSchema.optional(),
});

const deleteBodySchema = z.strictObject({
  paths: z.array(mutableTargetPathSchema).min(1).max(20),
});

const writeIds = [
  'create_folder',
  'rename_file',
  'move_files',
  'copy_files',
  'delete_files',
] as const;

const writeToolNames = new Map(
  writeIds.map((item) => [pluginToolName(BAIDU_NETDISK_PLUGIN_ID, item), item]),
);
export const isBaiduNetdiskWriteTool = (name: string) =>
  writeToolNames.has(name as `plugin_${string}`);

function sortedJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedJson);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, child]) => child !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, child]) => [key, sortedJson(child)]),
    );
  }
  return value;
}

export function canonicalBaiduNetdiskWrite(raw: unknown) {
  try {
    const parsed = z
      .strictObject({
        method: z.literal('POST'),
        path: z.enum([
          '/rest/2.0/xpan/file/create_dir',
          '/rest/2.0/xpan/file/rename',
          '/rest/2.0/xpan/file/move',
          '/rest/2.0/xpan/file/copy',
          '/rest/2.0/xpan/file/delete',
        ]),
        body: z.record(z.string(), z.unknown()),
      })
      .parse(raw);
    let checked: Record<string, unknown>;
    if (parsed.path === '/rest/2.0/xpan/file/create_dir')
      checked = createDirBodySchema.parse(parsed.body);
    else if (parsed.path === '/rest/2.0/xpan/file/rename')
      checked = renameBodySchema.parse(parsed.body);
    else if (
      parsed.path === '/rest/2.0/xpan/file/move' ||
      parsed.path === '/rest/2.0/xpan/file/copy'
    )
      checked = transferBodySchema.parse(parsed.body);
    else checked = deleteBodySchema.parse(parsed.body);
    const canonicalBody = sortedJson(checked) as Record<string, unknown>;
    const bodyText = JSON.stringify(canonicalBody);
    const hash = createHash('sha256')
      .update(JSON.stringify([parsed.method, parsed.path, canonicalBody]))
      .digest('hex');
    return { method: parsed.method, path: parsed.path, body: canonicalBody, bodyText, hash };
  } catch {
    throw new ConnectionError('connection-invalid-write');
  }
}

export function resolveBaiduNetdiskToolWrite(name: string, input: unknown) {
  const tool = writeToolNames.get(name as `plugin_${string}`);
  try {
    if (tool === 'create_folder') {
      const value = createDirBodySchema.parse(input);
      return canonicalBaiduNetdiskWrite({
        method: 'POST',
        path: '/rest/2.0/xpan/file/create_dir',
        body: value,
      });
    }
    if (tool === 'rename_file') {
      const value = renameBodySchema.parse(input);
      return canonicalBaiduNetdiskWrite({
        method: 'POST',
        path: '/rest/2.0/xpan/file/rename',
        body: value,
      });
    }
    if (tool === 'move_files') {
      const value = transferBodySchema.parse(input);
      return canonicalBaiduNetdiskWrite({
        method: 'POST',
        path: '/rest/2.0/xpan/file/move',
        body: value,
      });
    }
    if (tool === 'copy_files') {
      const value = transferBodySchema.parse(input);
      return canonicalBaiduNetdiskWrite({
        method: 'POST',
        path: '/rest/2.0/xpan/file/copy',
        body: value,
      });
    }
    if (tool === 'delete_files') {
      const value = deleteBodySchema.parse(input);
      return canonicalBaiduNetdiskWrite({
        method: 'POST',
        path: '/rest/2.0/xpan/file/delete',
        body: value,
      });
    }
  } catch {
    throw new ConnectionError('connection-invalid-write');
  }
  throw new ConnectionError('connection-write-denied');
}

function basename(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx >= 0 ? path.slice(idx + 1) : path;
}

export function baiduNetdiskWireRequest(
  input: ReturnType<typeof canonicalBaiduNetdiskWrite>,
  accessToken: string,
): { url: string; body: string; contentType: string } {
  const url = new URL('/rest/2.0/xpan/file', baiduNetdiskOrigin);
  const form = new URLSearchParams();
  if (input.path === '/rest/2.0/xpan/file/create_dir') {
    const parsed = createDirBodySchema.parse(input.body);
    url.searchParams.set('method', 'create');
    url.searchParams.set('access_token', accessToken);
    form.set('path', parsed.path);
    form.set('isdir', '1');
    form.set('size', '0');
    form.set('rtype', String(parsed.rtype ?? 0));
  } else if (input.path === '/rest/2.0/xpan/file/rename') {
    const parsed = renameBodySchema.parse(input.body);
    url.searchParams.set('method', 'filemanager');
    url.searchParams.set('opera', 'rename');
    url.searchParams.set('access_token', accessToken);
    form.set('async', '0');
    form.set(
      'filelist',
      JSON.stringify(parsed.items.map(({ path, newname }) => ({ path, newname }))),
    );
  } else if (
    input.path === '/rest/2.0/xpan/file/move' ||
    input.path === '/rest/2.0/xpan/file/copy'
  ) {
    const parsed = transferBodySchema.parse(input.body);
    url.searchParams.set('method', 'filemanager');
    url.searchParams.set('opera', input.path.endsWith('/move') ? 'move' : 'copy');
    url.searchParams.set('access_token', accessToken);
    form.set('async', '0');
    form.set('ondup', parsed.ondup ?? 'fail');
    form.set(
      'filelist',
      JSON.stringify(
        parsed.items.map(({ path, dest, newname }) => ({
          path,
          dest,
          newname: newname ?? basename(path),
        })),
      ),
    );
  } else {
    const parsed = deleteBodySchema.parse(input.body);
    url.searchParams.set('method', 'filemanager');
    url.searchParams.set('opera', 'delete');
    url.searchParams.set('access_token', accessToken);
    form.set('async', '0');
    form.set('filelist', JSON.stringify(parsed.paths));
  }
  return {
    url: url.href,
    body: form.toString(),
    contentType: 'application/x-www-form-urlencoded',
  };
}

export function assertBaiduNetdiskErrno(bodyText: string, mode: 'read' | 'write'): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    throw new ConnectionError(
      mode === 'write' ? 'connection-write-unknown' : 'connection-read-failed',
    );
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !('errno' in parsed) ||
    typeof (parsed as { errno: unknown }).errno !== 'number' ||
    !Number.isInteger((parsed as { errno: number }).errno)
  ) {
    throw new ConnectionError(
      mode === 'write' ? 'connection-write-unknown' : 'connection-read-failed',
    );
  }
  const errno = (parsed as { errno: number }).errno;
  if (errno === 0) return;
  if ([-6, 110, 111, 31045].includes(errno))
    throw new ConnectionError('connection-reauthorization-required');
  if ([4, 31034].includes(errno)) throw new ConnectionError('connection-rate-limited');
  if ([-9, 31066].includes(errno)) throw new ConnectionError('connection-object-unavailable');
  if ([-7, -8, 2, 31061].includes(errno))
    throw new ConnectionError(
      mode === 'write' ? 'connection-write-rejected' : 'connection-read-failed',
    );
  throw new ConnectionError(
    mode === 'write' ? 'connection-write-unknown' : 'connection-read-failed',
  );
}

export function checkBaiduNetdiskRead(
  input: ConnectionHttpRequest,
): 'search' | 'page' | 'children' {
  try {
    const url = new URL(input.url);
    if (
      input.provider !== 'baidu-netdisk' ||
      input.method !== 'GET' ||
      input.body !== undefined ||
      Object.keys(input.headers ?? {}).length > 0 ||
      url.origin !== baiduNetdiskOrigin ||
      url.username ||
      url.password ||
      url.hash ||
      input.url.length > 4096
    )
      throw new Error();
    const params: Record<string, string> = Object.create(null) as Record<string, string>;
    for (const [key, value] of url.searchParams) {
      if (key.toLowerCase() === 'access_token' || Object.hasOwn(params, key)) throw new Error();
      params[key] = value;
    }
    if (url.pathname === '/rest/2.0/xpan/nas') {
      z.strictObject({ method: z.literal('uinfo') }).parse(params);
      return 'page';
    }
    if (url.pathname === '/api/quota') {
      z.strictObject({
        checkfree: z.enum(['0', '1']).optional(),
        checkexpire: z.enum(['0', '1']).optional(),
      }).parse(params);
      return 'page';
    }
    if (url.pathname === '/rest/2.0/xpan/file') {
      if (params['method'] === 'list') {
        z.strictObject({
          method: z.literal('list'),
          dir: readDirSchema.optional(),
          order: z.enum(['name', 'time', 'size']).optional(),
          desc: z.enum(['0', '1']).optional(),
          start: z.coerce.number().int().min(0).max(100000).optional(),
          limit: z.coerce.number().int().min(1).max(100).optional(),
          folder: z.enum(['0', '1']).optional(),
        }).parse(params);
        return 'children';
      }
      if (params['method'] === 'search') {
        z.strictObject({
          method: z.literal('search'),
          key: z.string().trim().min(1).max(200),
          dir: readDirSchema.optional(),
          page: z.coerce.number().int().min(1).max(1000).optional(),
          num: z.coerce.number().int().min(1).max(100).optional(),
          recursion: z.enum(['0', '1']).optional(),
        }).parse(params);
        return 'search';
      }
      throw new Error();
    }
    if (url.pathname === '/rest/2.0/xpan/multimedia') {
      z.strictObject({
        method: z.literal('filemetas'),
        fsids: z.string().regex(/^\[[1-9]\d{0,18}(?:,[1-9]\d{0,18}){0,49}\]$/),
        thumb: z.enum(['0', '1']).optional(),
        extra: z.enum(['0', '1']).optional(),
      }).parse(params);
      return 'page';
    }
    throw new Error();
  } catch {
    throw new ConnectionError('connection-invalid-read');
  }
}
