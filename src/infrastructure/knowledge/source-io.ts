import { constants } from 'node:fs';
import { lstat, open, opendir, realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { extname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';

export const KNOWLEDGE_SOURCE_BYTES = 50 * 1024 * 1024;
export const KNOWLEDGE_SOURCE_CHUNK_BYTES = 256 * 1024;
export type KnowledgeSourceFormat = 'text' | 'markdown' | 'pdf';
export class KnowledgeSourceError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
    this.name = 'KnowledgeSourceError';
  }
}
type Identity = { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number };
export function knowledgeFileIdentity(info: Identity): string {
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
}
function rootIdentity(info: Identity): string {
  return `${info.dev}:${info.ino}`;
}
function equalPath(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}
function checkPath(path: string): void {
  if (
    !isAbsolute(path) ||
    path.includes('\0') ||
    (process.platform === 'win32' &&
      (/^\\\\[.?]\\/.test(path) || path.replace(/^[a-z]:/i, '').includes(':')))
  )
    throw new KnowledgeSourceError('path-denied');
}
/** This consumes an already authorized path; it never grants path access itself. */
async function checkedPath(approvedPath: string, relativePath = '.'): Promise<string> {
  checkPath(approvedPath);
  const root = resolve(approvedPath);
  const candidate = resolve(root, relativePath);
  const delta = relative(root, candidate);
  if (isAbsolute(delta) || delta === '..' || delta.startsWith(`..${sep}`))
    throw new KnowledgeSourceError('path-denied');
  checkPath(candidate);
  // Reject junctions and symlinks in every path component, including the authorized root.
  let current = parse(candidate).root;
  for (const component of relative(current, candidate).split(sep).filter(Boolean)) {
    current = join(current, component);
    if ((await lstat(current)).isSymbolicLink()) throw new KnowledgeSourceError('link-denied');
  }
  if (!equalPath(await realpath(candidate), candidate))
    throw new KnowledgeSourceError('path-changed');
  return candidate;
}
export function knowledgeSourceFormat(path: string): KnowledgeSourceFormat | undefined {
  const extension = extname(path).toLowerCase();
  return extension === '.pdf'
    ? 'pdf'
    : extension === '.md' || extension === '.markdown'
      ? 'markdown'
      : extension === '.txt' || extension === '.text'
        ? 'text'
        : undefined;
}
export async function inspectApprovedSource(approvedPath: string) {
  const path = await checkedPath(approvedPath);
  const info = await stat(path);
  if (!info.isFile() && !info.isDirectory()) throw new KnowledgeSourceError('not-regular-source');
  return {
    approvedPath: path,
    rootIdentity: rootIdentity(info),
    identity: knowledgeFileIdentity(info),
    kind: info.isDirectory() ? ('directory' as const) : ('file' as const),
    byteLength: info.size,
    format: knowledgeSourceFormat(path),
  };
}
export interface KnowledgeScanEntry {
  relativePath: string;
  kind: 'file' | 'directory' | 'unsupported' | 'rejected' | 'failed';
  identity?: string;
  byteLength?: number;
  format?: KnowledgeSourceFormat;
  reason?: string;
}
export interface KnowledgeDirectoryCursor {
  directoryIdentity: string;
  offset: number;
}
/** A page is committed by the caller together with its directory queue and cursor. */
export async function scanKnowledgeDirectoryPage(input: {
  approvedPath: string;
  rootIdentity: string;
  relativeDirectory?: string;
  cursor?: KnowledgeDirectoryCursor;
  limit?: number;
  signal: AbortSignal;
}) {
  input.signal.throwIfAborted();
  const directoryPath = await checkedPath(input.approvedPath, input.relativeDirectory);
  if (rootIdentity(await stat(input.approvedPath)) !== input.rootIdentity)
    throw new KnowledgeSourceError('root-changed');
  const before = await stat(directoryPath);
  if (!before.isDirectory()) throw new KnowledgeSourceError('not-directory');
  const identity = knowledgeFileIdentity(before);
  if (input.cursor && input.cursor.directoryIdentity !== identity)
    throw new KnowledgeSourceError('directory-changed');
  const offset = input.cursor?.offset ?? 0;
  const limit = input.limit ?? 100;
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    throw new KnowledgeSourceError('invalid-page');
  const entries: KnowledgeScanEntry[] = [];
  const directory = await opendir(directoryPath, { bufferSize: 128 });
  let observed = 0;
  let more = false;
  try {
    for await (const entry of directory) {
      input.signal.throwIfAborted();
      if (observed++ < offset) continue;
      if (entries.length === limit) {
        more = true;
        break;
      }
      const path = join(directoryPath, entry.name);
      const relativePath = relative(input.approvedPath, path).split(sep).join('/');
      try {
        const info = await lstat(path);
        if (info.isSymbolicLink()) {
          entries.push({ relativePath, kind: 'rejected', reason: 'link-denied' });
          continue;
        }
        await checkedPath(input.approvedPath, relativePath);
        const format = knowledgeSourceFormat(path);
        entries.push({
          relativePath,
          identity: knowledgeFileIdentity(info),
          byteLength: info.size,
          ...(format ? { format } : {}),
          kind: info.isDirectory()
            ? 'directory'
            : !info.isFile() || !format
              ? 'unsupported'
              : info.size > KNOWLEDGE_SOURCE_BYTES
                ? 'rejected'
                : 'file',
          ...(!info.isDirectory() && (!info.isFile() || !format)
            ? { reason: 'unsupported-type' }
            : info.size > KNOWLEDGE_SOURCE_BYTES && info.isFile()
              ? { reason: 'source-byte-limit' }
              : {}),
        });
      } catch (error) {
        entries.push({ relativePath, kind: 'failed', reason: sourceFailureCode(error) });
      }
    }
  } finally {
    await directory.close().catch(() => {});
  }
  input.signal.throwIfAborted();
  if (
    (await checkedPath(input.approvedPath, input.relativeDirectory)) !== directoryPath ||
    knowledgeFileIdentity(await stat(directoryPath)) !== identity ||
    rootIdentity(await stat(input.approvedPath)) !== input.rootIdentity ||
    observed < offset
  )
    throw new KnowledgeSourceError('directory-changed');
  return {
    entries,
    directoryIdentity: identity,
    ...(more
      ? { nextCursor: { directoryIdentity: identity, offset: offset + entries.length } }
      : {}),
  };
}
export function sourceFailureCode(error: unknown): string {
  if (error instanceof KnowledgeSourceError) return error.code;
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string')
    return error.code;
  return 'source-io-failed';
}
/** Bytes are staging-only until this function returns after its final identity checks. */
export async function copyKnowledgeSource(input: {
  approvedPath: string;
  rootIdentity: string;
  relativePath?: string;
  expectedIdentity: string;
  signal: AbortSignal;
  onChunk: (chunk: Uint8Array, index: number) => Promise<void>;
}) {
  input.signal.throwIfAborted();
  const path = await checkedPath(input.approvedPath, input.relativePath);
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new KnowledgeSourceError('not-regular-file');
    if (info.size > KNOWLEDGE_SOURCE_BYTES) throw new KnowledgeSourceError('source-byte-limit');
    const verify = async () => {
      input.signal.throwIfAborted();
      if (
        rootIdentity(await stat(input.approvedPath)) !== input.rootIdentity ||
        (await checkedPath(input.approvedPath, input.relativePath)) !== path ||
        knowledgeFileIdentity(await stat(path)) !== input.expectedIdentity ||
        knowledgeFileIdentity(await handle.stat()) !== input.expectedIdentity
      )
        throw new KnowledgeSourceError('source-changed');
    };
    await verify();
    const hash = createHash('sha256');
    let byteLength = 0;
    let index = 0;
    while (byteLength < info.size) {
      input.signal.throwIfAborted();
      const bytes = Buffer.alloc(Math.min(KNOWLEDGE_SOURCE_CHUNK_BYTES, info.size - byteLength));
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, byteLength);
      if (!bytesRead) throw new KnowledgeSourceError('source-changed');
      const chunk = bytes.subarray(0, bytesRead);
      hash.update(chunk);
      await input.onChunk(chunk, index++);
      byteLength += bytesRead;
    }
    await verify();
    const format = knowledgeSourceFormat(path);
    if (!format) throw new KnowledgeSourceError('unsupported-type');
    return { sha256: hash.digest('hex'), byteLength, chunks: index, format };
  } finally {
    await handle.close();
  }
}
