import type { FileSearchScope } from '../../harness/ports/file-search.ts';
import type { FileReadScope } from '../../harness/ports/file-reader.ts';

export type WorkspaceFileAccess = Pick<
  FileReadScope,
  'fullAccess' | 'allowedFiles' | 'projectRoots'
>;

/** 授权时访问磁盘的路径解析；实现同时核对词法路径与实际指向，拒绝设备、ADS 与目录外链接。 */
export interface WorkspacePaths {
  /** 工作区的真实路径；不是绝对路径或不是目录时以 `workspace-invalid` 拒绝。 */
  canonicalWorkspace(path: string): Promise<string>;
  /** 读取目标的真实路径；越界以 `read-path-denied` 拒绝。 */
  resolveFile(root: string, input: string, access?: WorkspaceFileAccess): Promise<string>;
  /** 写入目标：只跟随已解析的父目录，目标本身为链接时拒绝；越界以 `file-write-path-denied` 拒绝。 */
  resolveTarget(
    root: string,
    input: string,
    access?: WorkspaceFileAccess,
  ): Promise<{ path: string; exists: boolean }>;
  resolveSearchTarget(
    input: string,
    scope: FileSearchScope,
    directoryOnly: boolean,
  ): Promise<{ path: string; kind: 'directory' | 'file' }>;
}
