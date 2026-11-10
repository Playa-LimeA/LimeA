import { lstat, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { FileReadError } from '../../harness/ports/file-reader.ts';

function inside(root: string, path: string): boolean {
  const difference = relative(root, path);
  return !isAbsolute(difference) && difference !== '..' && !difference.startsWith(`..${sep}`);
}
// 授权范围沿用两种分隔符的上跳检查；工作区路径自身按本机分隔符解析。
export function isWithinGrant(root: string, path: string) {
  const child = relative(root, path);
  return (
    child === '' ||
    (!isAbsolute(child) && child !== '..' && !child.startsWith('..\\') && !child.startsWith('../'))
  );
}

/** 路径等值判断：Windows 不区分大小写，其余平台按字节比较。 */
export function pathsMatch(left: string, right: string): boolean {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}
export async function canonicalWorkspace(path: string): Promise<string> {
  if (!isAbsolute(path) || path.includes('\0')) throw new FileReadError('workspace-invalid');
  const root = await realpath(path);
  if (!(await stat(root)).isDirectory()) throw new FileReadError('workspace-invalid');
  return root;
}
/** 同时核对词法路径及实际指向；不允许模型传入设备、ADS 或目录外链接。 */
export async function resolveWorkspaceFile(
  root: string,
  input: string,
  access: { fullAccess?: boolean; allowedFiles?: readonly string[] } = {},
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
  if (!access.fullAccess && !inside(root, requested) && !access.allowedFiles?.includes(requested))
    throw new FileReadError('read-path-denied');
  const actual = await realpath(requested);
  if (!access.fullAccess && !inside(root, actual) && !access.allowedFiles?.includes(actual))
    throw new FileReadError('read-path-denied');
  return actual;
}

/** 写入目标只跟随已解析的父目录；目标本身若为符号链接则拒绝，避免替换或绕过授权。 */
export async function resolveWorkspaceTarget(
  root: string,
  input: string,
  access: { fullAccess?: boolean; allowedFiles?: readonly string[] } = {},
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
    inside(canonicalRoot, candidate) ||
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
