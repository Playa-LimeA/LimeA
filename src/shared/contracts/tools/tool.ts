import {
  webSearchInputSchema,
  webSearchResultSchema,
  type WebSearchInput,
  type WebSearchResult,
  type WebSearchResultSummary,
} from './web-search.ts';
import { z } from 'zod';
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

export const toolNameSchema = z.enum([
  'Read',
  'Glob',
  'Grep',
  'Edit',
  'Write',
  'WebFetch',
  'WebSearch',
  'shell',
  'job',
]);
export type ToolName = z.infer<typeof toolNameSchema>;
export type ToolInput =
  | ReadInput
  | GlobInput
  | GrepInput
  | EditInput
  | WriteInput
  | WebSearchInput
  | WebFetchInput
  | ShellInput
  | JobInput;
export type ToolResult =
  | ReadResult
  | SearchResult
  | FileMutationResult
  | WebSearchResult
  | WebFetchResult
  | CommandResult
  | JobResult;
export type ToolResultSummary =
  | ReadResultSummary
  | SearchResultSummary
  | FileMutationResult
  | WebSearchResultSummary
  | WebFetchResultSummary
  | Omit<CommandResult, 'stdout' | 'stderr'>
  | Omit<JobResult, 'stdout' | 'stderr'>;
export function parseToolInput(name: ToolName, value: unknown): ToolInput {
  if (name === 'WebSearch') return webSearchInputSchema.parse(value);
  if (name === 'Glob') return globInputSchema.parse(value);
  if (name === 'Grep') return grepInputSchema.parse(value);
  if (name === 'WebFetch') return webFetchInputSchema.parse(value);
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
                : name === 'shell'
                  ? commandResultSchema.parse(value)
                  : jobResultSchema.parse(value);
  if (name !== 'Read' && new TextEncoder().encode(JSON.stringify(result)).byteLength > 30_000)
    throw new Error('tool-result-too-large');
  return result;
}
export function summarizeToolResult(result: ToolResult): ToolResultSummary {
  if (result.type === 'web-search') {
    const { sources, ...summary } = result;
    return { ...summary, sourceCount: sources.length };
  }
  if (result.type === 'text') {
    const { content: _content, mtimeMs: _mtime, revision: _revision, ...summary } = result;
    return summary;
  }
  if (result.type === 'file-mutation') return result;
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
  const { stdout: _stdout, stderr: _stderr, ...summary } = result;
  return summary;
}

/** Diff 预览只供界面展示，避免把整段代码差异再次塞进模型上下文。 */
export function modelVisibleToolResult(result: ToolResult): ToolResult {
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
  inputText: string;
  input?: ToolInput;
  result?: ToolResultSummary;
  errorCode?: string;
  errorMessage?: string;
  startedAt: number | null;
  finishedAt: number | null;
}
