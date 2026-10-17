import { createCommandTools } from '../../harness/tools/builtin/commands.ts';
import type { CommandService } from '../../application/commands/command-service.ts';
import { createReadTool } from '../../harness/tools/builtin/read.ts';
import { createEditTool, createWriteTool } from '../../harness/tools/builtin/file-mutations.ts';
import { createFileReader } from '../../infrastructure/filesystem/file-reader.ts';
import { createFileMutationStore } from '../../infrastructure/filesystem/file-mutation-store.ts';

export function createBuiltinTools(commands?: CommandService) {
  const fileMutations = createFileMutationStore();
  return [
    createReadTool(createFileReader()),
    createEditTool(fileMutations),
    createWriteTool(fileMutations),
    ...(commands ? createCommandTools(commands) : []),
  ];
}
