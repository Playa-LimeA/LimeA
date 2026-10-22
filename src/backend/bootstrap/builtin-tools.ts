import { createAskTool } from '../../harness/tools/builtin/ask.ts';
import type { QuestionServicePort } from '../../harness/ports/question-service.ts';
import { createCommandTools } from '../../harness/tools/builtin/commands.ts';
import type { CommandService } from '../../application/commands/command-service.ts';
import { createReadTool } from '../../harness/tools/builtin/read.ts';
import { createGlobTool, createGrepTool } from '../../harness/tools/builtin/search.ts';
import { createFileSearch } from '../../infrastructure/filesystem/file-search.ts';
import { createRipgrepResolver } from '../../infrastructure/filesystem/ripgrep-runtime.ts';
import { createEditTool, createWriteTool } from '../../harness/tools/builtin/file-mutations.ts';
import { createFileReader } from '../../infrastructure/filesystem/file-reader.ts';
import { createFileMutationStore } from '../../infrastructure/filesystem/file-mutation-store.ts';
import { createWebFetchTool } from '../../harness/tools/builtin/web-fetch.ts';
import { createWebFetcher } from '../../infrastructure/web/web-fetcher.ts';

import { createWebSearchTool } from '../../harness/tools/builtin/web-search.ts';
import type { SearchService } from '../../application/search/search-service.ts';
import { createReadImageTool } from '../../harness/tools/builtin/read-image.ts';
import type { ImageReader } from '../../harness/ports/image-reader.ts';
import { createSkillTool } from '../../harness/tools/builtin/skill.ts';
import type { SkillReader } from '../../harness/ports/skill-reader.ts';

export function createBuiltinTools(
  commands?: CommandService,
  searchResources?: string,
  webSearch?: SearchService,
  images?: ImageReader,
  skills?: SkillReader,
  questions?: QuestionServicePort,
) {
  const fileMutations = createFileMutationStore();
  const search = createFileSearch({ grepBinary: createRipgrepResolver(searchResources) });
  return [
    ...(questions ? [createAskTool(questions)] : []),
    createReadTool(createFileReader()),
    ...(images ? [createReadImageTool(images)] : []),
    createGlobTool(search),
    createGrepTool(search),
    createEditTool(fileMutations),
    createWriteTool(fileMutations),
    createWebFetchTool(createWebFetcher()),
    ...(webSearch ? [createWebSearchTool(webSearch)] : []),
    ...(skills ? [createSkillTool(skills)] : []),
    ...(commands ? createCommandTools(commands) : []),
  ];
}
