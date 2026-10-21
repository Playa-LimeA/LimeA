import { constants } from 'node:fs';
import { lstat, open, opendir, stat } from 'node:fs/promises';
import { join, relative, sep, extname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { canonicalWorkspace, resolveWorkspaceFile } from './workspace-path.ts';
import {
  FileBrowserError,
  FILE_LIMITS,
  normalizeRelativePath,
  relativePathSchema,
  type DirectoryEntry,
  type PreviewResult,
} from '../../shared/contracts/files.ts';

export function browserFailure(error: unknown): FileBrowserError {
  if (error instanceof FileBrowserError) return error;
  const code = error && typeof error === 'object' && 'code' in error ? error.code : '';
  return new FileBrowserError(
    code === 'ENOENT' || code === 'ENOTDIR' || code === 'read-file-missing'
      ? 'entry-missing'
      : code === 'EACCES' || code === 'EPERM'
        ? 'permission-denied'
        : code === 'read-path-denied'
          ? 'path-denied'
          : code === 'workspace-changed'
            ? 'workspace-changed'
            : code === 'workspace-invalid'
              ? 'workspace-unavailable'
              : 'io-failed',
  );
}
export function relativeBrowserPath(root: string, path: string): string {
  return normalizeRelativePath(relative(root, path).split(sep).join('/'));
}
export async function resolveBrowserPath(root: string, path: string): Promise<string> {
  relativePathSchema.parse(path);
  // 不跟随任何一段链接，包括仍指向根内的链接。
  let candidate = root;
  if (path !== '.')
    for (const part of path.split('/')) {
      candidate = join(candidate, part);
      if ((await lstat(candidate)).isSymbolicLink()) throw new FileBrowserError('path-denied');
    }
  return resolveWorkspaceFile(root, path);
}
export function fileIdentity(info: {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}): string {
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
}
export async function browserRootIdentity(root: string): Promise<string> {
  if ((await canonicalWorkspace(root)) !== root) throw new FileBrowserError('workspace-changed');
  const info = await stat(root);
  return `${info.dev}:${info.ino}`;
}
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base', usage: 'sort' });
export async function readBrowserDirectory(root: string, requested: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const path = await resolveBrowserPath(root, requested);
  const before = await stat(path);
  if (!before.isDirectory()) throw new FileBrowserError('not-regular-file');
  const entries: DirectoryEntry[] = [];
  let bytes = 0;
  let exceeded: 'items' | 'bytes' | undefined;
  const directory = await opendir(path, { bufferSize: 512 });
  try {
    for await (const entry of directory) {
      signal.throwIfAborted();
      const relativePath = relativeBrowserPath(root, join(path, entry.name));
      // 当前协议不表示 Windows 设备/ADS 等名称，也不把 POSIX 反斜杠悄悄改成路径段。
      if (!relativePathSchema.safeParse(relativePath).success) continue;
      let kind: DirectoryEntry['kind'] = entry.isSymbolicLink()
        ? 'symlink'
        : entry.isDirectory()
          ? 'directory'
          : entry.isFile()
            ? 'file'
            : 'unknown';
      if (kind === 'unknown') {
        const info = await lstat(join(path, entry.name)).catch(() => null);
        kind = info?.isSymbolicLink()
          ? 'symlink'
          : info?.isDirectory()
            ? 'directory'
            : info?.isFile()
              ? 'file'
              : 'unknown';
      }
      const item = { relativePath, name: entry.name, kind };
      bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
      if (entries.length >= FILE_LIMITS.directoryItems || bytes > FILE_LIMITS.directoryBytes) {
        exceeded = entries.length >= FILE_LIMITS.directoryItems ? 'items' : 'bytes';
        break;
      }
      entries.push(item);
    }
  } finally {
    await directory.close().catch(() => {}); // for-await 同样负责正常关闭。
  }
  if ((await resolveBrowserPath(root, requested)) !== path)
    throw new FileBrowserError('version-changed');
  const after = await stat(path);
  if (before.dev !== after.dev || before.ino !== after.ino)
    throw new FileBrowserError('version-changed');
  const observedCount = entries.length + (exceeded ? 1 : 0);
  if (exceeded)
    return {
      relativePath: relativeBrowserPath(root, path),
      kind: 'too-large' as const,
      entries: [],
      observedCount,
      limitReason: exceeded,
    };
  entries.sort(
    (a, b) =>
      Number(b.kind === 'directory') - Number(a.kind === 'directory') ||
      collator.compare(a.name, b.name) ||
      (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0),
  );
  return {
    relativePath: relativeBrowserPath(root, path),
    kind: 'complete' as const,
    entries,
    totalCount: entries.length,
  };
}

const languages: Record<string, string> = {
  '.ts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript',
  '.jsx': 'tsx',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.json': 'json',
  '.css': 'css',
  '.md': 'markdown',
  '.html': 'html',
  '.htm': 'html',
  '.svg': 'html',
  '.py': 'python',
  '.sh': 'shellscript',
  '.bash': 'shellscript',
};
export interface PreviewPosition {
  byteOffset: number;
  startLine: number;
  identity?: string;
}
export async function readBrowserPreview(
  root: string,
  requested: string,
  position: PreviewPosition,
  signal: AbortSignal,
): Promise<{ result: PreviewResult; next?: PreviewPosition; identity: string }> {
  signal.throwIfAborted();
  const path = await resolveBrowserPath(root, requested);
  if (!(await stat(path)).isFile()) throw new FileBrowserError('not-regular-file');
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const before = await handle.stat();
    if (!before.isFile()) throw new FileBrowserError('not-regular-file');
    const identity = fileIdentity(before);
    if (position.identity && position.identity !== identity)
      throw new FileBrowserError('version-changed');
    const verify = async () => {
      signal.throwIfAborted();
      if ((await resolveBrowserPath(root, requested)) !== path)
        throw new FileBrowserError('version-changed');
      const current = await stat(path);
      if (fileIdentity(await handle.stat()) !== identity || fileIdentity(current) !== identity)
        throw new FileBrowserError('version-changed');
    };
    await verify();
    const sample = Buffer.alloc(8192);
    const sampled = (await handle.read(sample, 0, sample.length, 0)).bytesRead;
    const first = sample.subarray(0, sampled);
    const base = {
      previewId: randomUUID(),
      fileVersion: randomUUID(),
      relativePath: relativeBrowserPath(root, path),
      size: before.size,
    };
    const contentBudget = Math.min(
      FILE_LIMITS.previewBytes,
      FILE_LIMITS.previewBytes + 8192 - Buffer.byteLength(JSON.stringify(base)) - 1024,
    );
    const finish = async (result: PreviewResult, next?: PreviewPosition) => {
      await verify();
      return { result, identity, ...(next ? { next } : {}) };
    };
    if (
      first.length >= 2 &&
      ((first[0] === 0xff && first[1] === 0xfe) || (first[0] === 0xfe && first[1] === 0xff))
    )
      return await finish({
        ...base,
        kind: 'unsupported',
        encodingHint: 'UTF-16',
        supportedEncodings: ['UTF-8'],
      });
    const controls = first.reduce(
      (count, byte) => count + Number(byte < 32 && byte !== 9 && byte !== 10 && byte !== 13),
      0,
    );
    if (first.includes(0) || (sampled > 0 && controls / sampled > 0.3))
      return await finish({
        ...base,
        kind: 'binary',
        reason: first.includes(0) ? 'nul' : 'control-characters',
      });
    const bom =
      position.byteOffset === 0 && first[0] === 0xef && first[1] === 0xbb && first[2] === 0xbf
        ? 3
        : 0;
    const start = position.byteOffset + bom;
    const buffer = Buffer.alloc(Math.min(FILE_LIMITS.scanBytes, Math.max(0, before.size - start)));
    let length = 0;
    while (length < buffer.length) {
      signal.throwIfAborted();
      const read = await handle.read(
        buffer,
        length,
        Math.min(65536, buffer.length - length),
        start + length,
      );
      if (!read.bytesRead) break;
      length += read.bytesRead;
    }
    const eof = start + length >= before.size;
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
        buffer.subarray(0, length),
        { stream: !eof },
      );
    } catch {
      return await finish({
        ...base,
        kind: 'unsupported',
        encodingHint: 'unknown',
        supportedEncodings: ['UTF-8'],
      });
    }
    let offset = 0,
      outputBytes = 0,
      lines = 0;
    let content = '';
    let reason: 'lines' | 'bytes' | 'long-line' | 'scan-limit' | undefined;
    while (offset < text.length) {
      const newline = text.indexOf('\n', offset);
      const end = newline < 0 ? text.length : newline + 1;
      const line = text.slice(offset, end);
      const lineBytes = Buffer.byteLength(line);
      const wireBytes = Buffer.byteLength(JSON.stringify(line)) - 2;
      if (lineBytes > FILE_LIMITS.lineBytes) {
        let prefix = '',
          prefixBytes = 0;
        for (const character of line) {
          const count = Buffer.byteLength(JSON.stringify(character)) - 2;
          if (
            prefixBytes + count > FILE_LIMITS.lineBytes ||
            outputBytes + prefixBytes + count > contentBudget
          )
            break;
          prefix += character;
          prefixBytes += count;
        }
        content += prefix;
        reason = 'long-line';
        break;
      }
      if (newline < 0 && !eof) {
        reason = 'scan-limit';
        break;
      }
      if (lines >= FILE_LIMITS.previewLines) {
        reason = 'lines';
        break;
      }
      if (outputBytes + wireBytes > contentBudget) {
        reason = 'bytes';
        break;
      }
      content += line;
      outputBytes += wireBytes;
      offset = end;
      lines++;
    }
    if (!reason && !eof) reason = 'scan-limit';
    const next =
      reason && reason !== 'long-line' && offset > 0
        ? {
            byteOffset: start + Buffer.byteLength(text.slice(0, offset)),
            startLine: position.startLine + lines,
            identity,
          }
        : undefined;
    return await finish(
      {
        ...base,
        kind: reason ? 'truncated' : 'text',
        content,
        startLine: position.startLine,
        encoding: 'UTF-8',
        language: languages[extname(path).toLowerCase()] ?? 'text',
        ...(reason ? { reason } : {}),
      },
      next,
    );
  } finally {
    await handle.close();
  }
}
