import type { ReadInput, ReadResult } from '../../shared/contracts/tools/read.ts';
import type {
  WriteInput,
  EditInput,
  FileMutationResult,
} from '../../shared/contracts/tools/file-mutation.ts';

export interface FileReader {
  read(input: ReadInput, scope: FileReadScope): Promise<ReadResult>;
}
export interface FileSnapshot {
  filePath: string;
  content: string;
  revision: string;
  sizeBytes: number;
}
export interface FileTarget {
  /** 解析后的真实路径；工作区内为 realpath 结果。 */
  path: string;
  exists: boolean;
}
export interface FileMutationStore {
  /** 与 write 使用同一套解析规则，供工具在读取与记录前拿到真实路径。 */
  resolve(path: string, scope: FileReadScope): Promise<FileTarget>;
  read(path: string, scope: FileReadScope): Promise<FileSnapshot | null>;
  write(
    input: {
      path: string;
      content: string;
      expectedRevision: string | null;
      /** 调用方已解析的真实路径；提供时写入前做等值断言，不一致直接失败。 */
      resolvedPath?: string;
    },
    scope: FileReadScope,
  ): Promise<Pick<FileMutationResult, 'filePath' | 'bytesWritten'>>;
  /**
   * 删除文件：先改名为同目录临时文件再校验内容，校验不过用 link 原样放回，不覆盖外部重建的文件。
   * 仅用于撤销本轮新建的文件。
   */
  delete(
    input: {
      path: string;
      expectedSha: string;
      /** 调用方已解析的真实路径；提供时删除前做等值断言。 */
      resolvedPath?: string;
    },
    scope: FileReadScope,
  ): Promise<void>;
}
export type FileMutationInput = WriteInput | EditInput;
export interface FileReadScope {
  workspaceRoot: string;
  projectRoots?: readonly string[];
  signal: AbortSignal;
  fullAccess?: boolean;
  allowedFiles?: readonly string[];
  approvedFile?: string;
}
export class FileReadError extends Error {
  readonly code: string;
  /** 可选的补充信息，例如删除失败后残留的临时文件路径。 */
  readonly detail: string | undefined;
  constructor(code: string, detail?: string) {
    super(code);
    this.code = code;
    this.detail = detail;
    this.name = 'FileReadError';
  }
}
