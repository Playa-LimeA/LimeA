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
export interface FileMutationStore {
  read(path: string, scope: FileReadScope): Promise<FileSnapshot | null>;
  write(
    input: {
      path: string;
      content: string;
      expectedRevision: string | null;
    },
    scope: FileReadScope,
  ): Promise<Pick<FileMutationResult, 'filePath' | 'bytesWritten'>>;
}
export type FileMutationInput = WriteInput | EditInput;
export interface FileReadScope {
  workspaceRoot: string;
  signal: AbortSignal;
  fullAccess?: boolean;
  allowedFiles?: readonly string[];
  approvedFile?: string;
}
export class FileReadError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
    this.name = 'FileReadError';
  }
}
