import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { FileReadError } from '../../harness/ports/file-reader.ts';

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
