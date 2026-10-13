import type { ReadInput, ReadResult } from '../../shared/contracts/tools/read.ts';

export interface FileReader {
  read(
    input: ReadInput,
    scope: { workspaceRoot: string; signal: AbortSignal },
  ): Promise<ReadResult>;
}
export class FileReadError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'FileReadError';
  }
}
