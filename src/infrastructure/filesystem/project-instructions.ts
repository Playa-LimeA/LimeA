import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import { join, relative } from 'node:path';
import { canonicalWorkspace, fileIdentity, resolveWorkspaceFile } from './workspace-path.ts';

const FILE_NAME = 'AGENTS.md';
const MAX_BYTES = 16 * 1024;
const DEADLINE_MS = 300;

export type ProjectInstructionsReadSkipReason =
  | 'workspace-changed'
  | 'file-changed'
  | 'path-denied'
  | 'not-regular-file'
  | 'too-large'
  | 'invalid-text'
  | 'timeout'
  | 'permission-denied'
  | 'io-failed';

class ReadSkipped extends Error {
  readonly reason: ProjectInstructionsReadSkipReason;

  constructor(reason: ProjectInstructionsReadSkipReason) {
    super(reason);
    this.reason = reason;
  }
}

function errorCode(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
}

function skippedReason(error: unknown): ProjectInstructionsReadSkipReason {
  if (error instanceof ReadSkipped) return error.reason;
  switch (errorCode(error)) {
    case 'workspace-changed':
    case 'workspace-invalid':
      return 'workspace-changed';
    case 'ENOENT':
    case 'ENOTDIR':
      return 'file-changed';
    case 'ELOOP':
    case 'read-path-denied':
      return 'path-denied';
    case 'EACCES':
    case 'EPERM':
      return 'permission-denied';
    default:
      return 'io-failed';
  }
}

async function readRoot(root: string) {
  const info = await fs.lstat(root);
  if (!info.isDirectory() || (await canonicalWorkspace(root)) !== root)
    throw new ReadSkipped('workspace-changed');
  return info;
}

async function readFile(root: string, signal: AbortSignal): Promise<string | undefined> {
  const rootInfo = await readRoot(root);
  signal.throwIfAborted();
  const path = join(root, FILE_NAME);
  const entry = await fs.lstat(path).catch((error: unknown) => {
    if (errorCode(error) === 'ENOENT') return undefined;
    throw error;
  });
  if (!entry) return undefined;
  if (entry.isSymbolicLink()) throw new ReadSkipped('path-denied');
  if (!entry.isFile()) throw new ReadSkipped('not-regular-file');
  // 硬链接的其他入口可能在项目范围之外，无法证明仅凭此路径即可自动读取。
  if (entry.nlink !== 1) throw new ReadSkipped('path-denied');
  if (entry.size > MAX_BYTES) throw new ReadSkipped('too-large');

  const identity = fileIdentity(entry);
  const verifyPath = async () => {
    if (relative(path, await resolveWorkspaceFile(root, FILE_NAME)))
      throw new ReadSkipped('path-denied');
  };
  await verifyPath();
  signal.throwIfAborted();
  const handle = await fs.open(
    path,
    constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const verify = async () => {
      signal.throwIfAborted();
      const currentRoot = await readRoot(root);
      if (currentRoot.dev !== rootInfo.dev || currentRoot.ino !== rootInfo.ino)
        throw new ReadSkipped('workspace-changed');
      await verifyPath();
      const current = await fs.lstat(path);
      const opened = await handle.stat();
      if (current.nlink !== 1 || opened.nlink !== 1) throw new ReadSkipped('path-denied');
      if (
        !current.isFile() ||
        !opened.isFile() ||
        fileIdentity(current) !== identity ||
        fileIdentity(opened) !== identity
      )
        throw new ReadSkipped('file-changed');
      signal.throwIfAborted();
    };
    await verify();

    // 额外一字节用来区分恰好达到上限和读取中增长。
    const bytes = Buffer.alloc(MAX_BYTES + 1);
    let length = 0;
    while (length < bytes.length) {
      signal.throwIfAborted();
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > MAX_BYTES) throw new ReadSkipped('too-large');
    await verify();
    if (length !== entry.size) throw new ReadSkipped('file-changed');

    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
    } catch {
      throw new ReadSkipped('invalid-text');
    }
    if (text.includes('\0')) throw new ReadSkipped('invalid-text');
    return text.trim() ? text : undefined;
  } finally {
    await handle.close();
  }
}

/** 项目说明是可选输入。截止后不采纳迟到读取，也不延长模型等待。 */
export async function loadProjectInstructions(
  workspaceRoot: string,
  signal: AbortSignal,
  reportSkipped?: (reason: ProjectInstructionsReadSkipReason) => void,
): Promise<string | undefined> {
  signal.throwIfAborted();
  const deadline = new AbortController();
  const readSignal = AbortSignal.any([signal, deadline.signal]);
  const stopped = Promise.withResolvers<never>();
  const stop = () => stopped.reject(readSignal.reason);
  readSignal.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(() => deadline.abort(new ReadSkipped('timeout')), DEADLINE_MS);
  try {
    const text = await Promise.race([readFile(workspaceRoot, readSignal), stopped.promise]);
    signal.throwIfAborted();
    return text;
  } catch (error) {
    signal.throwIfAborted();
    try {
      reportSkipped?.(skippedReason(error));
    } catch {
      // 诊断不可用时仍继续正式回复。
    }
    return undefined;
  } finally {
    clearTimeout(timer);
    readSignal.removeEventListener('abort', stop);
  }
}
