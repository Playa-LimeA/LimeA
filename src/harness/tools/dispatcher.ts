import { FileReadError } from '../ports/file-reader.ts';
import type { FileReadScope } from '../ports/file-reader.ts';
import type { ToolDefinition } from '../ports/tool.ts';
import type { ToolExecution, ToolStore } from '../ports/tool-store.ts';
import { readInputSchema } from '../../shared/contracts/tools/read.ts';

export { MAX_RUN_TOOL_CALLS, MAX_RUN_MODEL_STEPS } from '../ports/tool-store.ts';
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
  workspaceRoot: string;
  signal: AbortSignal;
  authorize?: (
    record: ToolExecution,
    signal: AbortSignal,
    onPending: () => Promise<void>,
  ) => Promise<FileReadScope>;
  publish: (record: ToolExecution) => void;
}): Promise<ToolExecution> {
  const parsed = readInputSchema.safeParse(options.input);
  const queued = await confirmToolWrite(() =>
    options.store.queueTool({
      executionId: options.record.executionId,
      ...(parsed.success ? { input: parsed.data } : {}),
      ...(!parsed.success || options.invalid ? { errorCode: 'read-invalid-input' } : {}),
    }),
  );
  options.publish(queued);
  if (queued.status !== 'queued' || options.signal.aborted) return queued;
  let result: ToolExecution;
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
    if (options.signal.aborted) throw new FileReadError('read-cancelled');
    const claimed = await confirmToolWrite(() => options.store.claimTool(queued.executionId));
    options.publish(claimed.record);
    if (!claimed.claimed) {
      if (!['succeeded', 'failed', 'cancelled'].includes(claimed.record.status))
        throw new ToolStorageError();
      return claimed.record;
    }
    const output = await options.definition.execute(claimed.record.input, scope);
    result = await confirmToolWrite(() =>
      options.store.finishTool({
        executionId: queued.executionId,
        status: 'succeeded',
        result: output,
      }),
    );
  } catch (error) {
    if (error instanceof ToolStorageError) throw error;
    const code = error instanceof FileReadError ? error.code : 'read-io-failed';
    result = await confirmToolWrite(() =>
      options.store.finishTool({
        executionId: queued.executionId,
        status: code === 'read-cancelled' ? 'cancelled' : 'failed',
        errorCode: code,
      }),
    );
  }
  options.publish(result);
  return result;
}
