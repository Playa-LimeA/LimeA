import type { RunRecord, RunStore } from '../ports/run-store.ts';
import type { RunCoordination } from '../ports/run-coordination.ts';
import type { ModelAttemptStore } from '../ports/model-attempt-store.ts';
import type { ToolStore } from '../ports/tool-store.ts';
import type { RunEvent } from '../ports/run-events.ts';
import { confirmToolWrite, ToolStorageError } from '../tools/dispatcher.ts';
import { resolveRunOutcome, type ExecutionOutcome } from './run-outcome.ts';
import type { RunOutput } from './run-output.ts';
import type { RunOutputPersistence } from './run-output-persistence.ts';
import type { RunTrace } from './run-types.ts';

/** Publishes terminal events only after the durable result and tool facts are confirmed. */
export async function finishRun(args: {
  candidate: ExecutionOutcome;
  record: RunRecord;
  controller: AbortController;
  output: RunOutput;
  persistence: RunOutputPersistence;
  options: {
    store: Pick<RunStore, 'finishRun'>;
    attempts?: Pick<ModelAttemptStore, 'getModelRetryState'>;
    coordination?: Pick<RunCoordination, 'finishing'>;
    tools?: { store: Pick<ToolStore, 'getToolExecution'> } | undefined;
  };
  supportsRequestRetry: boolean | undefined;
  useSignalForOutcome?: boolean;
  notify: (event: RunEvent) => void;
  trace: RunTrace;
  notifyUnconfirmed: () => void;
}) {
  const {
    candidate,
    record,
    controller,
    output,
    persistence,
    options,
    notify,
    trace,
    notifyUnconfirmed,
  } = args;
  const identity = {
    sessionId: record.sessionId,
    runId: record.runId,
    messageId: record.outputMessageId,
  };
  const parts = output.parts;
  try {
    await options.coordination?.finishing(record);
  } catch {
    persistence.markFailed();
  }
  persistence.stop();
  await persistence.wait();
  for (const part of output.parts) if (part.state === 'streaming') output.flushTrailing(part);
  await persistence.persist();
  const outcome = resolveRunOutcome({
    candidate,
    storageFailed: persistence.failed,
    aborted: args.useSignalForOutcome !== false && controller.signal.aborted,
    boundaryError: output.boundaryError,
  });
  const { status, errorCode } = outcome;
  output.finish(status);
  controller.abort();
  // 失败回执不能证明快照未提交；用更高版本收尾，兼容已写入但回执丢失。
  const finalRevision = persistence.finalRevision;
  trace('run.finishing', {
    status,
    errorCode,
    persistFailed: persistence.failed,
    revision: finalRevision,
    parts: parts.map((part) => ({
      kind: part.kind,
      state: part.state,
      toolStatus: part.tool?.status,
    })),
  });
  try {
    const finished = await options.store.finishRun({
      runId: record.runId,
      revision: finalRevision,
      parts: output.snapshot(),
      status,
      ...(errorCode === undefined ? {} : { errorCode }),
    });
    if (options.attempts && args.supportsRequestRetry) {
      const state = await options.attempts.getModelRetryState(record.runId);
      if (state) notify({ ...identity, type: 'model-request-updated', state });
    }
    trace('run.saved-terminal', { status: finished.status, errorCode: finished.errorCode });
    if (
      finished.status === 'completed' ||
      finished.status === 'cancelled' ||
      finished.status === 'failed'
    ) {
      // 收尾事务后核对工具事实，修正“结果已提交但回执丢失”的展示副本。
      for (const part of parts)
        if (part.tool && options.tools) {
          const executionId = part.tool.executionId;
          const saved = await confirmToolWrite(async () => {
            const value = await options.tools!.store.getToolExecution(executionId);
            if (!value) throw new ToolStorageError();
            return value;
          });
          output.reconcileTool(part, saved);
        }
      notify({
        type: 'run-finished',
        sessionId: record.sessionId,
        runId: record.runId,
        messageId: record.outputMessageId,
        status: finished.status,
        parts: output.snapshot(),
        ...(finished.errorCode === null ? {} : { errorCode: finished.errorCode }),
      });
    } else notifyUnconfirmed();
  } catch (error) {
    trace('run.finish-storage-error', { error });
    notifyUnconfirmed();
  }
}
