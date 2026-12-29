import { McpError } from '../../shared/contracts/mcp.ts';
import { isAgentTool } from '../../shared/contracts/subagents.ts';
import { isKnowledgeTool, KnowledgeError } from '../../shared/contracts/tools/knowledge.ts';
import { ContextArchiveError } from '../../shared/contracts/tools/context-archive.ts';
import { BrowserError, isBrowserTool } from '../../shared/contracts/browser.ts';
import { FileReadError } from '../ports/file-reader.ts';
import type { ToolScope } from '../ports/tool.ts';
import { CommandError } from '../../shared/contracts/commands.ts';
import type { ToolDefinition } from '../ports/tool.ts';
import type { ToolExecution, ToolStore } from '../ports/tool-store.ts';
import { parseToolInput } from '../../shared/contracts/tools/tool.ts';
import { AskError } from '../../shared/contracts/tools/ask.ts';
import { SkillError } from '../../shared/contracts/skills.ts';

export class ToolStorageError extends Error {
  constructor() {
    super('conversation-storage-failed');
  }
}
export async function confirmToolWrite<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch {
    throw new ToolStorageError();
  }
}
export async function dispatchTool(options: {
  record: ToolExecution;
  input: unknown;
  invalid?: boolean;
  definition: ToolDefinition;
  store: ToolStore;
  readToolEffectStatus?:
    | ((
        executionId: string,
        source: string,
      ) => Promise<
        | 'not-sent'
        | 'pending'
        | 'responded'
        | 'completed'
        | 'failed'
        | 'unknown'
        | 'resolved'
        | null
      >)
    | undefined;
  readConnectionWriteStatus?:
    | ((
        executionId: string,
      ) => Promise<'pending' | 'completed' | 'failed' | 'unknown' | 'resolved' | null>)
    | undefined;
  workspaceRoot: string;
  signal: AbortSignal;
  context?: Partial<ToolScope>;
  authorize?: (
    record: ToolExecution,
    signal: AbortSignal,
    onPending: () => Promise<void>,
  ) => Promise<ToolScope>;
  acquireWrite?: () => Promise<() => void>;
  publish: (record: ToolExecution) => void;
}): Promise<ToolExecution> {
  let parsed: { success: true; data: ReturnType<typeof parseToolInput> } | { success: false };
  try {
    parsed = { success: true, data: parseToolInput(options.record.name, options.input) };
  } catch {
    parsed = { success: false };
  }
  const prefix = options.record.name.startsWith('Computer')
    ? 'computer'
    : options.record.name.startsWith('mcp_')
      ? 'mcp'
      : options.record.name === 'ContextArchive'
        ? 'context-archive'
        : isKnowledgeTool(options.record.name)
          ? 'knowledge'
          : isBrowserTool(options.record.name)
            ? 'browser'
            : isAgentTool(options.record.name)
              ? 'subagent'
              : options.record.name.startsWith('plugin_')
                ? 'plugin'
                : options.record.name === 'Ask'
                  ? 'ask'
                  : options.record.name === 'PopQuiz'
                    ? 'pop-quiz'
                    : options.record.name === 'ReadImage' || options.record.name === 'GenerateImage'
                      ? 'image'
                      : options.record.name === 'Glob'
                        ? 'glob'
                        : options.record.name === 'Grep'
                          ? 'grep'
                          : options.record.name === 'Read'
                            ? 'read'
                            : options.record.name === 'Edit'
                              ? 'edit'
                              : options.record.name === 'Write'
                                ? 'write'
                                : options.record.name === 'WebFetch'
                                  ? 'web-fetch'
                                  : options.record.name === 'WebSearch'
                                    ? 'search'
                                    : options.record.name === 'Skill'
                                      ? 'skill'
                                      : options.record.name === 'Todo'
                                        ? 'todo'
                                        : options.record.name === 'Automation' ||
                                            options.record.name === 'GroupSchedule'
                                          ? 'automation'
                                          : 'command';
  const queued = await confirmToolWrite(() =>
    options.store.queueTool({
      executionId: options.record.executionId,
      ...(parsed.success ? { input: parsed.data } : {}),
      ...(!parsed.success || options.invalid ? { errorCode: prefix + '-invalid-input' } : {}),
    }),
  );
  options.publish(queued);
  if (queued.status !== 'queued' || options.signal.aborted) return queued;
  let result: ToolExecution;
  let releaseWrite: (() => void) | undefined;
  let claimedForExecution = false;
  let executionSignal = options.signal;
  try {
    const scope = options.authorize
      ? await options.authorize(queued, options.signal, async () => {
          const record = await confirmToolWrite(() =>
            options.store.getToolExecution(queued.executionId),
          );
          if (!record) throw new ToolStorageError();
          options.publish(record);
        })
      : { workspaceRoot: options.workspaceRoot, signal: options.signal };
    if (scope.signal !== options.signal)
      executionSignal = AbortSignal.any([options.signal, scope.signal]);
    if (
      executionSignal.aborted &&
      (options.record.name === 'Ask' || options.record.name === 'PopQuiz')
    )
      throw new AskError('ask-cancelled');
    if (executionSignal.aborted && isBrowserTool(options.record.name))
      throw new BrowserError('browser-operation-cancelled');
    if (executionSignal.aborted)
      throw new FileReadError(
        options.record.name === 'Glob' || options.record.name === 'Grep'
          ? 'search-cancelled'
          : options.record.name === 'Edit' || options.record.name === 'Write'
            ? 'file-write-cancelled'
            : 'read-cancelled',
      );
    releaseWrite = await options.acquireWrite?.();
    const claimed = await confirmToolWrite(() => options.store.claimTool(queued.executionId));
    options.publish(claimed.record);
    if (!claimed.claimed) {
      if (!['succeeded', 'failed', 'cancelled'].includes(claimed.record.status))
        throw new ToolStorageError();
      return claimed.record;
    }
    executionSignal.throwIfAborted();
    claimedForExecution = true;
    const output = await options.definition.execute(claimed.record.input, {
      ...options.context,
      ...scope,
      onStateChanged: async () => {
        const current = await confirmToolWrite(() =>
          options.store.getToolExecution(queued.executionId),
        );
        if (!current) throw new ToolStorageError();
        options.publish(current);
      },
      executionId: claimed.record.executionId,
      runId: claimed.record.runId,
      signal: executionSignal,
    });
    result = await confirmToolWrite(() =>
      options.store.finishTool({
        executionId: queued.executionId,
        status: 'succeeded',
        result: output,
      }),
    );
  } catch (error) {
    if (error instanceof ToolStorageError) throw error;
    const scheduleTimeCode =
      options.record.name === 'GroupSchedule' &&
      error instanceof Error &&
      'code' in error &&
      (error.code === 'automation-schedule-stale' || error.code === 'automation-schedule-empty')
        ? error.code
        : undefined;
    let code =
      error instanceof McpError ||
      error instanceof ContextArchiveError ||
      error instanceof KnowledgeError ||
      error instanceof BrowserError ||
      error instanceof FileReadError ||
      error instanceof CommandError ||
      error instanceof SkillError ||
      error instanceof AskError
        ? error.code
        : prefix + '-io-failed';
    if (scheduleTimeCode) code = scheduleTimeCode;
    const requiresWriteConfirmation = options.definition.requiresWriteOutcomeConfirmation === true;
    let uncertainWrite =
      ['connection-write-unknown', 'mcp-result-unknown'].includes(code) &&
      requiresWriteConfirmation;
    if (requiresWriteConfirmation && claimedForExecution) {
      try {
        // A completed request is still an unknown tool outcome when the handler did
        // not return successfully: a model retry could duplicate its side effect.
        const source = options.definition.effectSource;
        const reader = source ? options.readToolEffectStatus : options.readConnectionWriteStatus;
        const status = source
          ? await options.readToolEffectStatus?.(queued.executionId, source)
          : await options.readConnectionWriteStatus?.(queued.executionId);
        if (!reader || (status !== null && status !== 'failed' && status !== 'not-sent'))
          uncertainWrite = true;
      } catch {
        uncertainWrite = true;
      }
      if (uncertainWrite)
        code =
          options.definition.effectSource === 'computer-use'
            ? 'computer-result-unknown'
            : options.definition.effectSource === 'mcp'
              ? 'mcp-result-unknown'
              : options.definition.effectSource === 'image-generation'
                ? 'image-result-unknown'
                : 'connection-write-unknown';
    }
    result = await confirmToolWrite(() =>
      options.store.finishTool({
        executionId: queued.executionId,
        status:
          (error instanceof BrowserError && error.uncertain) ||
          uncertainWrite ||
          (options.record.name.startsWith('plugin_') &&
            error instanceof FileReadError &&
            error.code === 'connection-write-unknown')
            ? 'unknown'
            : executionSignal.aborted ||
                code === 'ask-cancelled' ||
                code === 'read-cancelled' ||
                code === 'image-cancelled' ||
                code === 'file-write-cancelled' ||
                code === 'search-cancelled' ||
                code === 'browser-approval-cancelled'
              ? 'cancelled'
              : 'failed',
        errorCode: code,
        ...(error instanceof FileReadError && error.detail
          ? { errorMessage: error.detail.slice(0, 2048) }
          : {}),
        ...((scheduleTimeCode && error instanceof Error) ||
        error instanceof ContextArchiveError ||
        error instanceof KnowledgeError ||
        error instanceof CommandError ||
        error instanceof BrowserError ||
        (isAgentTool(options.record.name) && error instanceof Error)
          ? { errorMessage: error.message.slice(0, 2048) }
          : {}),
      }),
    );
  } finally {
    releaseWrite?.();
  }
  options.publish(result);
  return result;
}
