import { createCommandTools } from '../../harness/tools/builtin/commands.ts';
import type { CommandService } from '../../application/commands/command-service.ts';
import { createReadTool } from '../../harness/tools/builtin/read.ts';
import { createFileReader } from '../../infrastructure/filesystem/file-reader.ts';

export function createBuiltinTools(commands?: CommandService) {
  return [createReadTool(createFileReader()), ...(commands ? createCommandTools(commands) : [])];
}
