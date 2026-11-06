import { randomUUID } from 'node:crypto';
import type { ModelAttemptStore } from '../ports/model-attempt-store.ts';
import type { ModelAttemptLifecycle } from '../ports/model-driver.ts';
import {
  emptyModelResponse,
  MODEL_DEFAULT_ATTEMPTS,
  MODEL_STEP_TIMEOUT_MS,
  type ModelAttempt,
  type ModelRetryState,
  type SaveModelRetryState,
} from '../../shared/contracts/model-attempts.ts';

export class ModelAttemptStorageError extends Error {
  constructor(options: ErrorOptions) {
    super('模型尝试状态未确认', options);
  }
}

/** 回调只持有权威策略与仓储；物理重试循环由注入的后台模型驱动执行。 */
export function createModelAttemptLifecycle(options: {
  store: ModelAttemptStore;
  runId: string;
  sessionId: string;
  stepId: string;
  stepOrdinal: number;
  signal: AbortSignal;
  timeoutMs?: number;
  maxAttempts?: number;
  baseDelayMs?: number;
  onAttempt?: (attempt: ModelAttempt) => Promise<void>;
  recoverReasoning?: (
    attempt: ModelAttempt,
    state: SaveModelRetryState,
  ) => Promise<ModelRetryState | null>;
}): ModelAttemptLifecycle {
  const budget = options.timeoutMs ?? MODEL_STEP_TIMEOUT_MS;
  const maxAttempts = options.maxAttempts ?? MODEL_DEFAULT_ATTEMPTS;
  const deadline = performance.now() + budget;
  const timeout = AbortSignal.timeout(budget);
  const signal = AbortSignal.any([options.signal, timeout]);
  let current: ModelAttempt | null = null;
  let state: ModelRetryState | null = null;
  const check = () => {
    if (signal.aborted || performance.now() >= deadline)
      throw new DOMException('Model step aborted', 'AbortError');
  };
  const save = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (cause) {
      throw new ModelAttemptStorageError({ cause });
    }
  };
  const update = async (
    patch: Pick<SaveModelRetryState, 'state' | 'stopReason' | 'nextAttemptAt'>,
  ) => {
    const attempt = current!;
    state = await save(() =>
      options.store.saveModelRetryState({
        runId: options.runId,
        stepId: options.stepId,
        attemptId: attempt.attemptId,
        attempt: attempt.attempt,
        maxAttempts,
        category: attempt.failure?.category ?? null,
        statusCode: attempt.response.statusCode,
        ...patch,
      }),
    );
    return state;
  };
  return {
    signal,
    maxAttempts,
    async beforeAttempt(attempt, model) {
      check();
      current = await save(() =>
        options.store.saveModelAttempt({
          ...model,
          attemptId: randomUUID(),
          runId: options.runId,
          sessionId: options.sessionId,
          stepId: options.stepId,
          stepOrdinal: options.stepOrdinal,
          attempt,
          maxAttempts,
          status: 'requesting',
          startedAt: Date.now(),
          finishedAt: null,
          outputCommitted: false,
          failure: null,
          response: emptyModelResponse(),
          usage: null,
        }),
      );
      if (options.onAttempt) await save(() => options.onAttempt!(current!));
      const next = await update({ state: 'requesting', stopReason: null, nextAttemptAt: null });
      check();
      return { state: next, timeoutMs: Math.max(1, Math.ceil(deadline - performance.now())) };
    },
    async commitOutput(kind = 'other') {
      check();
      if (
        !current ||
        (current.outputCommitted && (current.outputKind === 'other' || current.outputKind === kind))
      )
        return;
      current = await save(() =>
        options.store.saveModelAttempt({ ...current!, outputCommitted: true, outputKind: kind }),
      );
      check();
    },
    async finishAttempt(result) {
      if (!current) throw new Error('Missing model attempt');
      const status = signal.aborted
        ? timeout.aborted && !options.signal.aborted
          ? 'timeout'
          : 'cancelled'
        : result.status;
      current = await save(() =>
        options.store.saveModelAttempt({
          ...current!,
          ...result,
          usage: result.usage ?? null,
          status,
          finishedAt: Math.max(Date.now(), current!.startedAt),
        }),
      );
      return update({
        state: status === 'succeeded' ? 'completed' : 'requesting',
        stopReason: null,
        nextAttemptAt: null,
      });
    },
    async prepareRetry() {
      if (!current || current.status === 'requesting')
        throw new Error('Missing failed model attempt');
      if (
        signal.aborted ||
        performance.now() >= deadline ||
        (current.outputCommitted &&
          !(
            current.outputKind === 'reasoning' &&
            current.reasoningRecoveryAllowed &&
            options.recoverReasoning
          )) ||
        !current.failure?.retryable ||
        current.attempt >= maxAttempts
      )
        return null;
      const delay =
        current.response.retryAfterMs ?? (options.baseDelayMs ?? 2000) * 2 ** (current.attempt - 1);
      if (delay >= deadline - performance.now() || delay > 60_000) {
        await update({ state: 'failed', stopReason: 'wait-budget', nextAttemptAt: null });
        return null;
      }
      const waitUntil = performance.now() + delay;
      const patch = {
        state: 'waiting' as const,
        stopReason: null,
        nextAttemptAt: Date.now() + delay,
      };
      const next = current.outputCommitted
        ? await save(() =>
            options.recoverReasoning!(current!, {
              runId: options.runId,
              stepId: options.stepId,
              attemptId: current!.attemptId,
              attempt: current!.attempt,
              maxAttempts,
              category: current!.failure?.category ?? null,
              statusCode: current!.response.statusCode,
              ...patch,
            }),
          )
        : await update(patch);
      if (!next) return null;
      state = next;
      check();
      return { state: next, waitUntil };
    },
    async finishRetries() {
      if (!current) return null;
      if (current.status === 'succeeded') return state;
      if (state?.stopReason) return state;
      if (current.status === 'requesting') {
        current = await save(() =>
          options.store.saveModelAttempt({
            ...current!,
            status: timeout.aborted && !options.signal.aborted ? 'timeout' : 'cancelled',
            finishedAt: Math.max(Date.now(), current!.startedAt),
          }),
        );
      }
      const aborted = signal.aborted || performance.now() >= deadline;
      const timedOut =
        (timeout.aborted || performance.now() >= deadline) && !options.signal.aborted;
      return update({
        state: aborted
          ? timedOut
            ? 'timeout'
            : 'cancelled'
          : current.status === 'succeeded'
            ? 'completed'
            : 'failed',
        stopReason: aborted
          ? timedOut
            ? 'timeout'
            : 'cancelled'
          : current.status === 'succeeded'
            ? null
            : current.outputCommitted &&
                !(current.outputKind === 'reasoning' && current.reasoningRecoveryAllowed)
              ? 'output-committed'
              : !current.failure?.retryable
                ? 'not-retryable'
                : current.attempt >= maxAttempts
                  ? 'exhausted'
                  : 'not-retryable',
        nextAttemptAt: null,
      });
    },
  };
}
