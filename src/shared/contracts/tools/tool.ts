import { z } from 'zod';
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

export const toolNameSchema = z.enum(['Read', 'shell', 'job']);
export type ToolName = z.infer<typeof toolNameSchema>;
export type ToolInput = ReadInput | ShellInput | JobInput;
export type ToolResult = ReadResult | CommandResult | JobResult;
export type ToolResultSummary =
  | ReadResultSummary
  | Omit<CommandResult, 'stdout' | 'stderr'>
  | Omit<JobResult, 'stdout' | 'stderr'>;
export function parseToolInput(name: ToolName, value: unknown): ToolInput {
  return name === 'Read'
    ? readInputSchema.parse(value)
    : name === 'shell'
      ? shellInputSchema.parse(value)
      : jobInputSchema.parse(value);
}
export function parseToolResult(name: ToolName, value: unknown): ToolResult {
  const result =
    name === 'Read'
      ? readResultSchema.parse(value)
      : name === 'shell'
        ? commandResultSchema.parse(value)
        : jobResultSchema.parse(value);
  if (name !== 'Read' && new TextEncoder().encode(JSON.stringify(result)).byteLength > 30_000)
    throw new Error('tool-result-too-large');
  return result;
}
export function summarizeToolResult(result: ToolResult): ToolResultSummary {
  if (result.type === 'text') {
    const { content: _content, mtimeMs: _mtime, ...summary } = result;
    return summary;
  }
  const { stdout: _stdout, stderr: _stderr, ...summary } = result;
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
