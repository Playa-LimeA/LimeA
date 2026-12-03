import { retryWithExponentialBackoff } from '@ai-sdk/provider-utils';
import type { ModelDriver, ModelEvent, ModelRetryPlan } from '../../harness/ports/model-driver.ts';
import { ModelAttemptStorageError } from '../../harness/core/model-attempt-lifecycle.ts';
import {
  createModelFailureCapture,
  type ModelFailureCapture,
} from '../../integrations/models/model-failure.ts';
import { MODEL_STEP_TIMEOUT_MS, type ModelAttempt } from '../../shared/contracts/model-attempts.ts';
import { modelCompletionFailure } from '../../harness/core/model-completion.ts';

type DriverInput = Parameters<ModelDriver['stream']>[0];
type TerminalEvent = Extract<ModelEvent, { type: 'finish' | 'error' | 'aborted' }>;
class AttemptFailure extends Error {
  readonly event: Extract<ModelEvent, { type: 'error' }>;
  readonly facts: Pick<ModelAttempt, 'attemptId' | 'failure' | 'response'>;
  constructor(
    event: Extract<ModelEvent, { type: 'error' }>,
    facts: Pick<ModelAttempt, 'attemptId' | 'failure' | 'response'>,
  ) {
    super(event.code);
    this.event = event;
    this.facts = facts;
  }
}
class AttemptAbort extends Error {
  constructor() {
    super('Model step aborted');
    this.name = 'AbortError';
  }
}
class RetryFailure extends Error {
  readonly cause: unknown;
  readonly errors: readonly unknown[];
  readonly reason: string;
  constructor(errors: readonly unknown[], reason: string) {
    super('Model request attempts ended');
    this.errors = errors;
    this.reason = reason;
    this.cause = errors.at(-1);
  }
}

/** 唯一物理重试循环；通过内核注入回调获得准入和已提交事实，自己不访问数据库。 */
export async function* retryModelStream(options: {
  input: DriverInput;
  model: Pick<
    ModelAttempt,
    | 'providerId'
    | 'providerName'
    | 'modelId'
    | 'modelName'
    | 'protocol'
    | 'contextBreakdown'
    | 'skillPreloadTokens'
    | 'maxOutputTokens'
    | 'reasoningRecoveryAllowed'
  >;
  secrets: readonly string[];
  failureDetail?: 'metadata-only';
  runAttempt: (request: {
    signal: AbortSignal;
    timeoutMs: number;
    capture: ModelFailureCapture;
  }) => AsyncIterable<ModelEvent>;
}): AsyncGenerator<ModelEvent> {
  const lifecycle = options.input.attemptLifecycle;
  const captureAttempt = () => createModelFailureCapture(options.secrets, options.failureDetail);
  if (!lifecycle) {
    yield* options.runAttempt({
      signal: options.input.signal,
      timeoutMs: options.input.timeoutMs ?? MODEL_STEP_TIMEOUT_MS,
      capture: captureAttempt(),
    });
    return;
  }
  const stopped = new AbortController();
  const signal = AbortSignal.any([stopped.signal, lifecycle.signal]);
  const bridge = new TransformStream<ModelEvent, ModelEvent>(
    undefined,
    { highWaterMark: 1 },
    { highWaterMark: 0 },
  );
  const writer = bridge.writable.getWriter();
  const reader = bridge.readable.getReader();
  let attempt = 0;
  let plan: ModelRetryPlan | null = null;
  let terminal: TerminalEvent | null = null;
  let consumerClosed = false;
  const send = async (event: ModelEvent) => {
    if (!consumerClosed) await writer.write(event);
  };
  const retry = retryWithExponentialBackoff({
    maxRetries: lifecycle.maxAttempts - 1,
    initialDelayInMs: 2000,
    backoffFactor: 2,
    abortSignal: signal,
    shouldRetry: async (error) => {
      if (!(error instanceof AttemptFailure) || signal.aborted) return false;
      plan = await lifecycle.prepareRetry();
      if (!plan) return false;
      await send({ type: 'model-retry-scheduled', state: plan.state });
      return true;
    },
    getDelayInMs: () => {
      if (!plan) throw new Error('Missing committed retry plan');
      return Math.max(0, plan.waitUntil - performance.now());
    },
    createRetryError: ({ errors, reason }) => new RetryFailure(errors, reason),
  });
  const work = (async () => {
    let fatal: unknown;
    try {
      await retry(async () => {
        if (signal.aborted) throw new AttemptAbort();
        const grant = await lifecycle.beforeAttempt(++attempt, options.model);
        await send({ type: 'model-attempt-started', state: grant.state });
        const capture = captureAttempt();
        let hasText = false;
        let hasToolCalls = false;
        let ended = false;
        terminal = null;
        try {
          for await (const event of options.runAttempt({
            signal,
            timeoutMs: grant.timeoutMs,
            capture,
          })) {
            if (event.type === 'finish' || event.type === 'error' || event.type === 'aborted') {
              terminal = event;
              break;
            }
            await lifecycle.commitOutput(
              event.type === 'reasoning-start' ||
                event.type === 'reasoning-delta' ||
                event.type === 'reasoning-end'
                ? 'reasoning'
                : 'other',
            );
            if (event.type === 'text-delta' && event.delta.trim()) hasText = true;
            if (event.type === 'tool-call') hasToolCalls = true;
            await send(event);
          }
          if (!terminal)
            terminal = signal.aborted
              ? { type: 'aborted', reason: 'cancelled' }
              : { type: 'error', code: 'invalid-response' };
          const completion = terminal.type === 'aborted' ? undefined : terminal;
          const completionFailure =
            terminal.type === 'finish' &&
            modelCompletionFailure({
              finishReason: terminal.finishReason,
              hasText,
              hasToolCalls,
              // 交互工具的缺失调用由运行内核按当前回合策略纠正。
              allowEmpty: Boolean(options.input.interactionInstructions),
            });
          if (completionFailure) {
            terminal = { type: 'error', code: completionFailure };
            capture.failure = {
              phase: 'stream',
              category: 'protocol',
              retryable: false,
              providerCode: completionFailure,
              message: null,
            };
          }
          if (terminal.type === 'error' && !capture.failure)
            capture.inspect(undefined, terminal.code);
          const result = await lifecycle.finishAttempt({
            status:
              terminal.type === 'finish'
                ? 'succeeded'
                : terminal.type === 'aborted'
                  ? terminal.reason === 'timeout'
                    ? 'timeout'
                    : 'cancelled'
                  : 'failed',
            response: capture.response,
            failure: terminal.type === 'error' ? capture.failure : null,
            usage: completion?.usage ?? null,
            finishReason: completion?.finishReason ?? null,
            rawFinishReason: completion?.rawFinishReason ?? null,
          });
          ended = true;
          await send({ type: 'model-attempt-finished', state: result });
          if (terminal.type === 'error')
            throw new AttemptFailure(
              terminal,
              structuredClone({
                attemptId: result.attemptId,
                failure: capture.failure,
                response: capture.response,
              }),
            );
          if (terminal.type === 'aborted') throw new AttemptAbort();
        } catch (error) {
          if (
            error instanceof AttemptFailure ||
            error instanceof AttemptAbort ||
            error instanceof ModelAttemptStorageError
          )
            throw error;
          if (ended) throw error;
          const failure = signal.aborted ? null : capture.inspect(error);
          const result = await lifecycle.finishAttempt({
            status: signal.aborted ? 'cancelled' : 'failed',
            failure,
            response: capture.response,
          });
          await send({ type: 'model-attempt-finished', state: result });
          if (signal.aborted) throw new AttemptAbort();
          terminal = { type: 'error', code: 'request-failed' };
          throw new AttemptFailure(
            terminal,
            structuredClone({
              attemptId: result.attemptId,
              failure: capture.failure,
              response: capture.response,
            }),
          );
        }
      });
    } catch (error) {
      const last = error instanceof RetryFailure ? error.errors.at(-1) : error;
      if (last instanceof ModelAttemptStorageError) fatal = last;
      else if (last instanceof AttemptFailure) terminal = last.event;
      else if (!signal.aborted && !(last instanceof Error && last.name === 'AbortError'))
        fatal = last;
    }
    try {
      if (fatal) throw fatal;
      const state = await lifecycle.finishRetries();
      if (state) {
        await send({ type: 'model-retry-stopped', state });
        if (state.state === 'timeout' || state.state === 'cancelled')
          terminal = {
            type: 'aborted',
            reason: state.state === 'timeout' ? 'timeout' : 'cancelled',
          };
      }
      if (terminal) await send(terminal);
      await writer.close();
    } catch (error) {
      await writer.abort(error).catch(() => {});
    }
  })();
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      yield next.value;
    }
  } finally {
    consumerClosed = true;
    stopped.abort();
    await reader.cancel().catch(() => {});
    await work;
    reader.releaseLock();
    writer.releaseLock();
  }
}
