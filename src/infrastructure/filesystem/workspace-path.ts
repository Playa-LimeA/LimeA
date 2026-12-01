import { lstat, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import type { WorkspaceFileAccess } from '../../application/ports/workspace-paths.ts';

function inside(root: string, path: string): boolean {
  const difference = relative(root, path);
  return !isAbsolute(difference) && difference !== '..' && !difference.startsWith(`..${sep}`);
}
export async function canonicalWorkspace(path: string): Promise<string> {
  if (!isAbsolute(path) || path.includes('\0')) throw new FileReadError('workspace-invalid');
  const root = await realpath(path);
  if (!(await stat(root)).isDirectory()) throw new FileReadError('workspace-invalid');
  return root;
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

async function inProject(roots: readonly string[], requested: string, actual: string) {
  for (const root of roots) {
    if (
      inside(root, requested) &&
      inside(root, actual) &&
      (await canonicalWorkspace(root).catch(() => null)) === root
    )
      return true;
  }
  return false;
}
/** 同时核对词法路径及实际指向；不允许模型传入设备、ADS 或目录外链接。 */
export async function resolveWorkspaceFile(
  root: string,
  input: string,
  access: WorkspaceFileAccess = {},
): Promise<string> {
  if (
    input.includes('\0') ||
    (process.platform === 'win32' &&
      (input.replace(/^[a-z]:/i, '').includes(':') || /^\\\\[.?]\\/.test(input)))
  )
    throw new FileReadError('read-path-denied');
  if (!access.fullAccess || !isAbsolute(input)) {
    const canonicalRoot = await canonicalWorkspace(root);
    if (canonicalRoot !== root) throw new FileReadError('workspace-changed');
  }
  const requested = resolve(root, input);
  const roots = access.projectRoots ?? [root];
  if (
    !access.fullAccess &&
    !roots.some((base) => inside(base, requested)) &&
    !access.allowedFiles?.includes(requested)
  )
    throw new FileReadError('read-path-denied');
  const actual = await realpath(requested);
  if (
    !access.fullAccess &&
    !access.allowedFiles?.includes(actual) &&
    !(await inProject(roots, requested, actual))
  )
    throw new FileReadError('read-path-denied');
  return actual;
}

/** 写入目标只跟随已解析的父目录；目标本身若为符号链接则拒绝，避免替换或绕过授权。 */
export async function resolveWorkspaceTarget(
  root: string,
  input: string,
  access: WorkspaceFileAccess = {},
): Promise<{ path: string; exists: boolean }> {
  if (
    !input ||
    input.includes('\0') ||
    (process.platform === 'win32' &&
      (input.replace(/^[a-z]:/i, '').includes(':') || /^\\\\[.?]\\/.test(input)))
  )
    throw new FileReadError('file-write-path-denied');

  const canonicalRoot = await canonicalWorkspace(root);
  if (!access.fullAccess && canonicalRoot !== root) throw new FileReadError('workspace-changed');
  const requested = resolve(root, input);
  const parent = await realpath(dirname(requested)).catch((error: unknown) => {
    if (hasCode(error, 'ENOENT') || hasCode(error, 'ENOTDIR'))
      throw new FileReadError('file-parent-missing');
    throw error;
  });
  if (!(await stat(parent)).isDirectory()) throw new FileReadError('file-parent-missing');
  const candidate = join(parent, basename(requested));
  const allowed =
    access.fullAccess ||
    (access.projectRoots
      ? await inProject(access.projectRoots, requested, candidate)
      : inside(canonicalRoot, candidate)) ||
    access.allowedFiles?.some((path) =>
      process.platform === 'win32'
        ? path.toLowerCase() === candidate.toLowerCase()
        : path === candidate,
    );
  if (!allowed) throw new FileReadError('file-write-path-denied');

  try {
    const info = await lstat(candidate);
    if (info.isSymbolicLink()) throw new FileReadError('file-target-symlink');
    if (!info.isFile()) throw new FileReadError('file-target-invalid');
    return { path: await realpath(candidate), exists: true };
  } catch (error) {
    if (error instanceof FileReadError) throw error;
    if (hasCode(error, 'ENOENT')) return { path: candidate, exists: false };
    throw error;
  }
}

function hasCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}
