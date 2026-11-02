import { createAskTool } from '../../harness/tools/builtin/ask.ts';
import { createPopQuizTool } from '../../harness/tools/builtin/pop-quiz.ts';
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
import { createTodoTool } from '../../harness/tools/builtin/todo.ts';
import type { TodoStore } from '../../harness/ports/todo-store.ts';
import type { ToolDefinition } from '../../harness/ports/tool.ts';
import type { SkillReader } from '../../harness/ports/skill-reader.ts';
import type { FileChangeRecorder } from '../../harness/ports/file-change-recorder.ts';
import type { FileMutationStore } from '../../harness/ports/file-reader.ts';

export function createBuiltinTools(options: {
  commands?: CommandService;
  searchResources?: string;
  webSearch?: SearchService;
  images?: ImageReader;
  skills?: SkillReader;
  questions?: QuestionServicePort;
  todos?: TodoStore;
  /** 装配层构造好的定时任务工具（依赖自动化服务与会话查询）。 */
  automationTool?: ToolDefinition;
  fileChanges?: FileChangeRecorder;
  /** 与撤销服务共用同一份磁盘写入实现。 */
  fileMutations?: FileMutationStore;
}) {
  const {
    commands,
    searchResources,
    webSearch,
    images,
    skills,
    questions,
    fileChanges,
    todos,
    automationTool,
  } = options;
  const fileMutations = options.fileMutations ?? createFileMutationStore();
  const search = createFileSearch({ grepBinary: createRipgrepResolver(searchResources) });
  return [
    ...(questions ? [createAskTool(questions)] : []),
    ...(questions ? [createPopQuizTool(questions)] : []),
    ...(todos ? [createTodoTool(todos)] : []),
    ...(automationTool ? [automationTool] : []),
    createReadTool(createFileReader()),
    ...(images ? [createReadImageTool(images)] : []),
    createGlobTool(search),
    createGrepTool(search),
    createEditTool(fileMutations, fileChanges),
    createWriteTool(fileMutations, fileChanges),
    createWebFetchTool(createWebFetcher()),
    ...(webSearch ? [createWebSearchTool(webSearch)] : []),
    ...(skills ? [createSkillTool(skills)] : []),
    ...(commands ? createCommandTools(commands) : []),
  ];
}
