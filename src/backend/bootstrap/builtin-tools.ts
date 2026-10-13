import { createReadTool } from '../../harness/tools/builtin/read.ts';
import { createFileReader } from '../../infrastructure/filesystem/file-reader.ts';

export function createBuiltinTools() {
  return [createReadTool(createFileReader())];
}
