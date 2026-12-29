import {
  computerTools,
  requestComputerSchema,
  isComputerTool,
  computerInputSchema,
  computerResultSchema,
  type ComputerInput,
  type ComputerResult,
} from '../computer-use.ts';
import {
  mcpToolNameSchema,
  mcpInputSchema,
  mcpResultSchema,
  isMcpToolName,
  type McpResult,
} from '../mcp.ts';
import {
  contextArchiveInputSchema,
  parseContextArchiveResult,
  type ContextArchiveInput,
  type ContextArchiveResult,
  type ContextArchiveResultSummary,
} from './context-archive.ts';
import {
  knowledgeTools,
  isKnowledgeTool,
  knowledgeToolSchemas,
  knowledgeToolResultSchema,
  type KnowledgeToolInput,
  type KnowledgeToolResult,
} from './knowledge.ts';
import {
  browserTools,
  isBrowserTool,
  browserToolSchemas,
  browserResultSchema,
  type BrowserInput,
  type BrowserResult,
} from '../browser.ts';
import {
  isAgentTool,
  spawnAgentSchema,
  getAgentSchema,
  sendAgentSchema,
  waitAgentsSchema,
  stopAgentSchema,
  agentToolResultSchema,
  type AgentToolInput,
  type AgentToolResult,
} from '../subagents.ts';
import {
  pluginToolNameSchema,
  pluginToolInputSchema,
  pluginToolResultSchema,
  isPluginToolName,
  type PluginToolResult,
} from './plugin.ts';
import {
  parseAskInput,
  parseAskResult,
  parseTeamWorkAskInput,
  teamWorkAnswerInputSchema,
  teamWorkAnswerResultSchema,
  type AskInput,
  type AskResult,
} from './ask.ts';
import {
  parsePopQuizInput,
  parsePopQuizResult,
  type PopQuizInput,
  type PopQuizResult,
} from './pop-quiz.ts';
import {
  webSearchInputSchema,
  webSearchResultSchema,
  type WebSearchInput,
  type WebSearchResult,
  type WebSearchResultSummary,
} from './web-search.ts';
import {
  teamLetterInput,
  teamMemberList,
  teamMemberQuery,
  teamReceipt,
  type TeamLetterInput,
  type TeamMemberList,
  type TeamMemberQuery,
  type TeamReceipt,
} from '../team-messaging.ts';
import {
  teamSkillInstallInputSchema,
  teamSkillInstallResultSchema,
  teamSkillListInputSchema,
  teamSkillListResultSchema,
  type TeamSkillInstallResult,
  type TeamSkillListInput,
  type TeamSkillListResult,
} from '../team-skills.ts';
import {
  teamWorkDispatchInputSchema,
  teamWorkReceiptSchema,
  teamWorkStatusInputSchema,
  teamWorkStatusResultSchema,
  type TeamWorkDispatchInput,
} from '../team-work.ts';
import { z } from 'zod';
import {
  imageReadInputSchema,
  imageReadResultSchema,
  type ImageReadInput,
  type ImageReadResult,
} from './image-read.ts';
import {
  globInputSchema,
  globResultSchema,
  grepInputSchema,
  grepResultSchema,
  type GlobInput,
  type GrepInput,
  type SearchResult,
  type SearchResultSummary,
} from './search.ts';
import {
  readInputSchema,
  readResultSchema,
  type ReadInput,
  type ReadResult,
  type ReadResultSummary,
  type ToolStatus,
} from './read.ts';
import {
  COMMAND_MODEL_MAX_BYTES,
  shellInputSchema,
  commandResultSchema,
  jobInputSchema,
  jobResultSchema,
  type ShellInput,
  type JobInput,
  type CommandResult,
  type JobResult,
} from '../commands.ts';

import {
  editInputSchema,
  fileMutationResultSchema,
  writeInputSchema,
  type EditInput,
  type FileMutationResult,
  type WriteInput,
} from './file-mutation.ts';
import {
  webFetchInputSchema,
  webFetchResultSchema,
  type WebFetchInput,
  type WebFetchResult,
  type WebFetchResultSummary,
} from './web-fetch.ts';
import {
  todoInputSchema,
  todoResultSchema,
  type TodoInput,
  type TodoResult,
  type TodoResultSummary,
} from './todo.ts';
import {
  automationToolInputSchema,
  automationToolResultSchema,
  groupScheduleToolInputSchema,
  type AutomationToolInput,
  type AutomationToolResult,
  type AutomationToolResultSummary,
} from './automation.ts';
import {
  skillInputSchema,
  skillResultSchema,
  type SkillInput,
  type SkillResult,
  type SkillResultSummary,
} from './skill.ts';

import {
  generateImageInput,
  generatedImageResult,
  generatedImageReceipt,
  type GenerateImageInput,
  type GeneratedImageResult,
} from '../image-generation.ts';

import {
  isMemoryWriteTool,
  memoryWriteResultSchema,
  memoryWriteTools,
  rememberInputSchema,
  updateMemoryInputSchema,
  type MemoryWriteInput,
  type MemoryWriteResult,
} from './memory.ts';

const builtinToolNameSchema = z.enum([
  'ContextArchive',
  ...memoryWriteTools,
  ...knowledgeTools,
  ...computerTools,
  ...browserTools,
  'SpawnAgent',
  'GetAgent',
  'SendAgent',
  'WaitAgents',
  'StopAgent',
  'Ask',
  'PopQuiz',
  'Read',
  'ReadImage',
  'Glob',
  'Grep',
  'Edit',
  'Write',
  'WebFetch',
  'WebSearch',
  'TeamMessage',
  'ListTeamMembers',
  'ListSkills',
  'InstallSkill',
  'TeamWorkDispatch',
  'TeamWorkStatus',
  'TeamWorkAnswer',
  'GenerateImage',
  'Skill',
  'shell',
  'job',
  'Todo',
  'Automation',
  'GroupSchedule',
]);
export const toolNameSchema = z.union([
  builtinToolNameSchema,
  pluginToolNameSchema,
  mcpToolNameSchema,
]);
export type ToolName = z.infer<typeof toolNameSchema>;
export type BuiltinToolInput =
  | ContextArchiveInput
  | MemoryWriteInput
  | KnowledgeToolInput
  | ComputerInput
  | BrowserInput
  | AgentToolInput
  | AskInput
  | PopQuizInput
  | ReadInput
  | ImageReadInput
  | GlobInput
  | GrepInput
  | EditInput
  | WriteInput
  | TeamMemberQuery
  | TeamSkillListInput
  | TeamLetterInput
  | TeamWorkDispatchInput
  | z.infer<typeof teamWorkAnswerInputSchema>
  | z.infer<typeof teamWorkStatusInputSchema>
  | GenerateImageInput
  | WebSearchInput
  | WebFetchInput
  | SkillInput
  | ShellInput
  | JobInput
  | TodoInput
  | AutomationToolInput
  | z.infer<typeof groupScheduleToolInputSchema>;
export type ToolInput = BuiltinToolInput | Record<string, import('@limea/plugin-api').JsonValue>;
export type ToolResult =
  | ContextArchiveResult
  | MemoryWriteResult
  | KnowledgeToolResult
  | ComputerResult
  | BrowserResult
  | AgentToolResult
  | AskResult
  | PopQuizResult
  | ReadResult
  | ImageReadResult
  | SearchResult
  | FileMutationResult
  | TeamMemberList
  | TeamSkillListResult
  | TeamSkillInstallResult
  | TeamReceipt
  | z.infer<typeof teamWorkReceiptSchema>
  | z.infer<typeof teamWorkStatusResultSchema>
  | z.infer<typeof teamWorkAnswerResultSchema>
  | GeneratedImageResult
  | WebSearchResult
  | WebFetchResult
  | SkillResult
  | CommandResult
  | JobResult
  | TodoResult
  | AutomationToolResult
  | PluginToolResult
  | McpResult;
export type ToolResultSummary =
  | ContextArchiveResultSummary
  | MemoryWriteResult
  | KnowledgeToolResult
  | ComputerResult
  | BrowserResult
  | AgentToolResult
  | AskResult
  | PopQuizResult
  | ReadResultSummary
  | ImageReadResult
  | SearchResultSummary
  | TeamMemberList
  | TeamSkillListResult
  | TeamSkillInstallResult
  | FileMutationResult
  | TeamReceipt
  | z.infer<typeof teamWorkReceiptSchema>
  | z.infer<typeof teamWorkStatusResultSchema>
  | z.infer<typeof teamWorkAnswerResultSchema>
  | GeneratedImageResult
  | WebSearchResultSummary
  | WebFetchResultSummary
  | SkillResultSummary
  | Omit<CommandResult, 'stdout' | 'stderr'>
  | Omit<JobResult, 'stdout' | 'stderr'>
  | TodoResultSummary
  | AutomationToolResultSummary
  | PluginToolResult
  | McpResult;
export function parseToolInput(name: ToolName, value: unknown): ToolInput {
  if (isMcpToolName(name)) return mcpInputSchema.parse(value);
  if (name === 'ContextArchive') return contextArchiveInputSchema.parse(value);
  if (name === 'Remember') return rememberInputSchema.parse(value);
  if (name === 'UpdateMemory') return updateMemoryInputSchema.parse(value);
  if (isKnowledgeTool(name)) return knowledgeToolSchemas[name].parse(value);
  if (name === 'ComputerControl' && requestComputerSchema.safeParse(value).success)
    return { action: 'request' };
  if (isComputerTool(name)) return computerInputSchema.parse(value);
  if (isBrowserTool(name)) return browserToolSchemas[name].parse(value);
  if (isAgentTool(name))
    return {
      SpawnAgent: spawnAgentSchema,
      GetAgent: getAgentSchema,
      SendAgent: sendAgentSchema,
      WaitAgents: waitAgentsSchema,
      StopAgent: stopAgentSchema,
    }[name].parse(value);
  if (isPluginToolName(name)) return pluginToolInputSchema.parse(value);
  if (name === 'Ask') {
    if (typeof value === 'object' && value !== null && 'roleAnswers' in value)
      return parseTeamWorkAskInput(value);
    return parseAskInput(value);
  }
  if (name === 'PopQuiz') return parsePopQuizInput(value);
  if (name === 'ReadImage') return imageReadInputSchema.parse(value);
  if (name === 'ListTeamMembers') return teamMemberQuery.parse(value);
  if (name === 'ListSkills') return teamSkillListInputSchema.parse(value);
  if (name === 'InstallSkill') return teamSkillInstallInputSchema.parse(value);
  if (name === 'TeamMessage') return teamLetterInput.parse(value);
  if (name === 'TeamWorkDispatch') return teamWorkDispatchInputSchema.parse(value);
  if (name === 'TeamWorkStatus') return teamWorkStatusInputSchema.parse(value);
  if (name === 'TeamWorkAnswer') return teamWorkAnswerInputSchema.parse(value);
  if (name === 'GenerateImage') return generateImageInput.parse(value);
  if (name === 'WebSearch') return webSearchInputSchema.parse(value);
  if (name === 'Glob') return globInputSchema.parse(value);
  if (name === 'Grep') return grepInputSchema.parse(value);
  if (name === 'WebFetch') return webFetchInputSchema.parse(value);
  if (name === 'Skill') return skillInputSchema.parse(value);
  if (name === 'Todo') return todoInputSchema.parse(value);
  if (name === 'Automation') return automationToolInputSchema.parse(value);
  if (name === 'GroupSchedule') return groupScheduleToolInputSchema.parse(value);
  return name === 'Read'
    ? readInputSchema.parse(value)
    : name === 'Edit'
      ? editInputSchema.parse(value)
      : name === 'Write'
        ? writeInputSchema.parse(value)
        : name === 'shell'
          ? shellInputSchema.parse(value)
          : jobInputSchema.parse(value);
}
export function parseToolResult(name: ToolName, value: unknown): ToolResult {
  if (isMcpToolName(name)) return mcpResultSchema.parse(value);
  if (name === 'ContextArchive') return parseContextArchiveResult(value);
  if (isMemoryWriteTool(name)) return memoryWriteResultSchema.parse(value);
  if (isKnowledgeTool(name)) {
    const result = knowledgeToolResultSchema.parse(value);
    if (new TextEncoder().encode(JSON.stringify(result)).byteLength > 30000)
      throw new Error('tool-result-too-large');
    return result;
  }
  if (isComputerTool(name)) return computerResultSchema.parse(value);
  if (name === 'BrowserScreenshot') return imageReadResultSchema.parse(value);
  if (isBrowserTool(name)) return browserResultSchema.parse(value);
  if (isAgentTool(name)) return agentToolResultSchema.parse(value);
  if (isPluginToolName(name)) return pluginToolResultSchema.parse(value);
  if (name === 'Ask') return parseAskResult(value);
  if (name === 'PopQuiz') return parsePopQuizResult(value);
  if (name === 'ReadImage') return imageReadResultSchema.parse(value);
  if (name === 'Todo') return todoResultSchema.parse(value);
  if (name === 'ListTeamMembers') return teamMemberList.parse(value);
  if (name === 'ListSkills') return teamSkillListResultSchema.parse(value);
  if (name === 'InstallSkill') return teamSkillInstallResultSchema.parse(value);
  if (name === 'TeamMessage') return teamReceipt.parse(value);
  if (name === 'TeamWorkDispatch') return teamWorkReceiptSchema.parse(value);
  if (name === 'TeamWorkStatus') return teamWorkStatusResultSchema.parse(value);
  if (name === 'TeamWorkAnswer') return teamWorkAnswerResultSchema.parse(value);
  if (name === 'GenerateImage') return generatedImageResult.parse(value);
  if (name === 'Automation' || name === 'GroupSchedule')
    return automationToolResultSchema.parse(value);
  const result =
    name === 'WebSearch'
      ? webSearchResultSchema.parse(value)
      : name === 'Glob'
        ? globResultSchema.parse(value)
        : name === 'Grep'
          ? grepResultSchema.parse(value)
          : name === 'Read'
            ? readResultSchema.parse(value)
            : name === 'Edit' || name === 'Write'
              ? fileMutationResultSchema.parse(value)
              : name === 'WebFetch'
                ? webFetchResultSchema.parse(value)
                : name === 'Skill'
                  ? skillResultSchema.parse(value)
                  : name === 'shell'
                    ? commandResultSchema.parse(value)
                    : jobResultSchema.parse(value);
  const resultLimit = name === 'shell' || name === 'job' ? COMMAND_MODEL_MAX_BYTES : 30_000;
  if (name !== 'Read' && new TextEncoder().encode(JSON.stringify(result)).byteLength > resultLimit)
    throw new Error('tool-result-too-large');
  return result;
}
export function summarizeToolResult(result: ToolResult): ToolResultSummary {
  if (result.type === 'context-archive') {
    const { content: _content, data: _data, ...summary } = result;
    return summary;
  }
  if (result.type === 'knowledge') {
    const { content: _content, ...summary } = result;
    return summary;
  }
  if (result.type === 'computer') return result;
  if (result.type === 'browser') return { ...result, content: result.content.slice(0, 2000) };
  if (result.type === 'subagents') return result;
  if (result.type === 'mcp') return result;
  if (result.type === 'plugin') return result;
  if (
    result.type === 'ask-answer' ||
    result.type === 'pop-quiz-answer' ||
    result.type === 'pop-quiz-graded'
  )
    return result;
  if (
    result.type === 'team-letter' ||
    result.type === 'team-members' ||
    result.type === 'team-skill-list' ||
    result.type === 'team-skill-install'
  )
    return result;
  if (
    result.type === 'team-work-task' ||
    result.type === 'team-work-status' ||
    result.type === 'team-work-answer'
  )
    return result;
  if (result.type === 'generated-image' || result.type === 'image-reference') return result;
  if (result.type === 'web-search') {
    const { sources, ...summary } = result;
    return { ...summary, sourceCount: sources.length };
  }
  if (result.type === 'text') {
    const { content: _content, mtimeMs: _mtime, revision: _revision, ...summary } = result;
    return summary;
  }
  if (result.type === 'file-mutation') return result;
  if (result.type === 'todo' || result.type === 'memory-write') return result;
  if (result.type === 'automation') return result;
  if (result.type === 'glob') {
    const { files: _files, ...summary } = result;
    return summary;
  }
  if (result.type === 'grep') {
    const { files: _files, entries: _entries, ...summary } = result;
    return summary;
  }
  if (result.type === 'web-fetch') {
    const { content: _content, ...summary } = result;
    return summary;
  }
  if (result.type === 'skill') {
    const { content: _content, references, scripts, assets, ...summary } = result;
    return {
      ...summary,
      referenceCount: references.length,
      scriptCount: scripts.length,
      assetCount: assets.length,
    };
  }
  const { stdout: _stdout, stderr: _stderr, ...summary } = result;
  return summary;
}

/** 图片执行标识只用于历史还原；Diff 预览只供界面展示。 */
export function modelVisibleToolResult(
  result: ToolResult,
  executionId?: string,
):
  | ToolResult
  | ReturnType<typeof generatedImageReceipt>
  | (ImageReadResult & { imageExecutionId: string }) {
  if (result.type === 'generated-image') return generatedImageReceipt(result);
  if (result.type === 'image-reference' && executionId)
    return { ...result, imageExecutionId: executionId };
  if (result.type !== 'file-mutation' || !result.diffPreview) return result;
  const { diffPreview: _diffPreview, ...summary } = result;
  return summary;
}
export interface ChatToolView {
  executionId: string;
  stepId: string;
  callId: string;
  name: ToolName;
  status: ToolStatus;
  approvalPending?: boolean;
  pluginDecision?: 'approved' | 'denied';
  questionPending?: boolean;
  /** A durable answer may outlive an interrupted tool before its final result is written. */
  savedAskResult?: AskResult;
  /** 仅用于展示数据库已确认的批改；中断等待不抹掉已保存结果。 */
  savedQuizGrades?: import('./pop-quiz.ts').PopQuizGrade[];
  inputText: string;
  input?: ToolInput;
  result?: ToolResultSummary;
  errorCode?: string;
  errorMessage?: string;
  startedAt: number | null;
  finishedAt: number | null;
}
