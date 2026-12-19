import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { FileSearchScope } from '../../harness/ports/file-search.ts';
import { FileSearchError } from '../../harness/ports/file-search.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import { resolveWorkspaceFile } from './workspace-path.ts';

export function searchInside(root: string, path: string): boolean {
  const child = relative(root, path);
  return !isAbsolute(child) && child !== '..' && !child.startsWith(`..${sep}`);
}
export function sameSearchPath(left: string, right: string): boolean {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}
export function searchFailure(error: unknown): Error {
  if (error instanceof FileSearchError) return error;
  if (error instanceof FileReadError)
    return new FileSearchError(
      error.code === 'workspace-changed' ? error.code : 'search-path-denied',
    );
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  if (code === 'path-changed') return new FileSearchError('search-path-changed');
  return new FileSearchError(
    code === 'ENOENT' || code === 'ENOTDIR'
      ? 'search-path-missing'
      : code === 'EACCES' || code === 'EPERM'
        ? 'search-permission-denied'
        : 'search-io-failed',
  );
}
export async function resolveSearchTarget(
  input: string,
  scope: FileSearchScope,
  directoryOnly: boolean,
) {
  try {
    if (scope.signal.aborted) throw new FileSearchError('search-cancelled');
    const requested = resolve(scope.workspaceRoot, input);
    const path = await resolveWorkspaceFile(scope.workspaceRoot, requested, {
      ...(scope.projectRoots ? { projectRoots: scope.projectRoots } : {}),
      ...(scope.fullAccess ? { fullAccess: true } : {}),
      ...(scope.approvedSearchPath ? { allowedFiles: [scope.approvedSearchPath] } : {}),
    });
    if ((await lstat(requested)).isSymbolicLink()) throw new FileSearchError('search-path-denied');
    const info = await lstat(path);
    if (directoryOnly && !info.isDirectory()) throw new FileSearchError('search-not-directory');
    if (!info.isDirectory() && !info.isFile()) throw new FileSearchError('search-invalid-target');
    return { path, kind: info.isDirectory() ? ('directory' as const) : ('file' as const) };
  } catch (error) {
    throw searchFailure(error);
  }
}
/** Recheck canonical paths before consuming or returning entries; never follow a changed link. */
export async function inspectSearchEntry(root: string, path: string) {
  const actualRoot = await realpath(root);
  const info = await lstat(path);
  const actual = await realpath(path);
  if (
    info.isSymbolicLink() ||
    !sameSearchPath(actualRoot, root) ||
    !sameSearchPath(actual, path) ||
    !searchInside(root, actual)
  )
    throw new FileSearchError('search-path-changed');
  return info;
}
export function displaySearchPath(workspace: string, path: string): string {
  return searchInside(workspace, path) ? relative(workspace, path).split(sep).join('/') : path;
}
