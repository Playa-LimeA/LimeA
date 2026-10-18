import type {
  GlobInput,
  GlobResult,
  GrepInput,
  GrepResult,
} from '../../shared/contracts/tools/search.ts';
import type { FileReadScope } from './file-reader.ts';
import { FileReadError } from './file-reader.ts';

export interface FileSearchScope extends FileReadScope {
  approvedSearchPath?: string;
}
export interface FileSearch {
  glob(input: GlobInput, scope: FileSearchScope): Promise<GlobResult>;
  grep(input: GrepInput, scope: FileSearchScope): Promise<GrepResult>;
}
export class FileSearchError extends FileReadError {
  constructor(code: string) {
    super(code);
    this.name = 'FileSearchError';
  }
}
