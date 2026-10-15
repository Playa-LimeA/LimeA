import type { ReadInput, ReadResult } from '../../shared/contracts/tools/read.ts';

export interface FileReader {
  read(input: ReadInput, scope: FileReadScope): Promise<ReadResult>;
}
export interface FileReadScope {
  workspaceRoot: string;
  signal: AbortSignal;
  fullAccess?: boolean;
  allowedFiles?: readonly string[];
  approvedFile?: string;
}
export class FileReadError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'FileReadError';
  }
}
