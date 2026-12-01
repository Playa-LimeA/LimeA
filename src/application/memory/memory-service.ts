import type { MemoryStore } from '../ports/memory-store.ts';
import type { ChatModelConnection } from '../conversations/chat-service.ts';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import type { ModelTokenUsage } from '../../shared/contracts/model-attempts.ts';
import {
  memoryDraftSchema,
  memorySettingsInputSchema,
  type MemoryApi,
  type MemorySelection,
  type MemoryConnectionResolution,
  type MemoryJob,
} from '../../shared/contracts/memory.ts';
import {
  ContextCompactionError,
  summarizeContextPage,
} from '../conversations/context-compaction.ts';
import {
  buildMemoryRequest,
  memoryConnectionFingerprint,
  memoryRequestHash,
} from './memory-request.ts';

export class MemoryConnectionError extends Error {
  readonly code = 'memory-connection-changed';

  constructor() {
    super('请选择可用的整理模型');
  }
}

export function createMemoryService(options: {
  store: MemoryStore;
  resolveConnection: (selection: MemorySelection) => Promise<ChatModelConnection | null>;
  createModel: (connection: ChatModelConnection) => Promise<ModelDriver>;
  onError?: (code: string) => void;
  now?: () => number;
}) {
  const { store } = options,
    now = options.now ?? Date.now;
  let stopped = true,
    busy: Promise<void> | undefined,
    timer: ReturnType<typeof setTimeout> | undefined,
    active: AbortController | undefined;
  let scheduledAt = Infinity;
  let injectionOmissions: readonly string[] = [];
  const errorCode = (error: unknown): string => {
    const value = error as { detail?: { code?: string }; code?: string };
    return value?.detail?.code ?? value?.code ?? 'memory-request-failed';
  };
  const resolve = async (
    selection: MemorySelection,
  ): Promise<{
    connection: ChatModelConnection | null;
    resolution: MemoryConnectionResolution;
  }> => {
    try {
      const connection = await options.resolveConnection(selection);
      return connection
        ? {
            connection,
            resolution: {
              status: 'resolved',
              fingerprint: memoryConnectionFingerprint(connection),
            },
          }
        : { connection: null, resolution: { status: 'unavailable', code: 'model-not-configured' } };
    } catch (error) {
      return { connection: null, resolution: { status: 'unavailable', code: errorCode(error) } };
    }
  };
  const publish = async (job: MemoryJob) => {
    try {
      await store.publishMemoryJob(job);
    } catch (error) {
      await store.failMemoryJob({ ...job, reason: errorCode(error) });
    }
  };
  async function processOne(): Promise<void> {
    if (stopped) return;
    await store.cleanMemory({ now: now() });
    const settings = await store.getMemorySettings();
    if (!settings.enabled || !settings.modelSelection) return;
    const initial = await resolve(settings.modelSelection);
    if (stopped) return;
    let job = await store.claimMemoryJob({
      now: now(),
      expectedSettingsRevision: settings.revision,
      selection: settings.modelSelection,
      resolution: initial.resolution,
    });
    if (!job || stopped) return;
    if (job.state === 'result_ready') {
      await publish(job);
      return;
    }
    // Re-resolve immediately before a possible send. Never fall back to the active model.
    const current = await resolve(job.selection);
    if (stopped) return;
    job = await store.resumeBlockedMemoryJob({ ...job, resolution: current.resolution });
    if (job.state !== 'queued' || !current.connection || current.resolution.status !== 'resolved')
      return;
    let model: ModelDriver;
    try {
      model = await options.createModel(current.connection);
    } catch (error) {
      await store.resumeBlockedMemoryJob({
        ...job,
        resolution: { status: 'unavailable', code: errorCode(error) },
      });
      return;
    }
    if (!model.contextWindow || model.contextWindow < 4096) {
      await store.resumeBlockedMemoryJob({
        ...job,
        resolution: { status: 'unavailable', code: 'memory-window-unknown' },
      });
      return;
    }
    let request = job.request ?? buildMemoryRequest(job, model.contextWindow);
    while (!request && job.state === 'queued') {
      job = await store.trimMemoryJob({ ...job, sourceCount: job.sources.length - 1 });
      if (job.state === 'queued') request = buildMemoryRequest(job, model.contextWindow);
    }
    if (!request || job.state !== 'queued' || stopped) return;
    const frozen = request,
      hash = memoryRequestHash(frozen),
      controller = new AbortController();
    active = controller;
    let attemptId: string | undefined,
      startFailure: unknown,
      completeUsage: ModelTokenUsage | undefined,
      completed = false;
    try {
      const result = await summarizeContextPage({
        model,
        prompt: frozen.prompt,
        maxOutputTokens: frozen.maxOutputTokens,
        maxOutputBytes: frozen.maxOutputBytes,
        maxStreamingBytes: frozen.maxOutputBytes,
        signal: controller.signal,
        timeoutMs: frozen.timeoutMs,
        retryCount: 0,
        requestBudget: { remaining: 1 },
        onAttemptStart: async () => {
          if (stopped || controller.signal.aborted) throw new Error('memory-stopped');
          try {
            const started = await store.startMemoryAttempt({
              ...job!,
              request: frozen,
              requestHash: hash,
            });
            if (memoryRequestHash(started.request) !== hash)
              throw new Error('memory-request-mismatch');
            attemptId = started.attemptId;
          } catch (error) {
            startFailure = error;
            throw error;
          }
        },
      });
      completed = true;
      completeUsage = result.usage;
      const draft = memoryDraftSchema.parse(JSON.parse(result.text));
      if (!attemptId) throw new Error('memory-attempt-missing');
      await store.settleMemoryAttempt({
        attemptId,
        requestHash: hash,
        status: 'succeeded',
        result: draft,
        ...(result.usage ? { usage: result.usage } : {}),
      });
      await publish(job);
    } catch (error) {
      if (attemptId) {
        const usage =
          completeUsage ?? (error instanceof ContextCompactionError ? error.usage : undefined);
        await store.settleMemoryAttempt({
          attemptId,
          requestHash: hash,
          status: completed || usage ? 'failed' : 'unknown',
          ...(usage ? { usage } : {}),
          errorCode: errorCode(error),
        });
      } else if (startFailure) {
        await store.deferMemoryJob({ ...job, reason: errorCode(startFailure) });
      }
      options.onError?.(errorCode(startFailure ?? error));
    } finally {
      if (active === controller) active = undefined;
    }
  }
  function wake(delay = 0): void {
    if (stopped) return;
    // Continuous run completions must not postpone the periodic scan indefinitely.
    const deadline = Date.now() + delay;
    if (timer && scheduledAt <= deadline) return;
    if (timer) clearTimeout(timer);
    scheduledAt = deadline;
    timer = setTimeout(() => {
      timer = undefined;
      scheduledAt = Infinity;
      void run();
    }, delay);
    timer.unref?.();
  }
  async function run(): Promise<void> {
    if (stopped || busy) return busy;
    busy = processOne()
      .catch((error) => {
        options.onError?.(errorCode(error));
      })
      .finally(() => {
        busy = undefined;
        if (!stopped) wake(30_000);
      });
    return busy;
  }
  const api: MemoryApi = {
    getOverview: async (input) => ({
      ...(await store.getMemoryOverview(input)),
      injectionOmissions,
    }),
    async saveSettings(raw) {
      const input = memorySettingsInputSchema.parse(raw);
      const replay = await store.findMemoryMutation({
        requestKey: input.requestKey,
        request: { operation: 'settings', input },
      });
      if (replay) return replay;
      const connection = input.modelSelection ? await resolve(input.modelSelection) : null;
      if (input.enabled && connection?.resolution.status !== 'resolved')
        throw new MemoryConnectionError();
      const receipt = await store.updateMemorySettings({
        ...input,
        fingerprint:
          connection?.resolution.status === 'resolved' ? connection.resolution.fingerprint : null,
      });
      active?.abort();
      wake();
      return receipt;
    },
    ensureBucket: (input) => store.ensureMemoryBucket(input),
    async mutate(input) {
      const result = await store.mutateMemory(input);
      wake();
      return result;
    },
    async retry(input) {
      const result = await store.retryMemoryJob(input);
      wake();
      return result;
    },
    async dismiss(input) {
      const result = await store.dismissMemoryJob(input);
      wake();
      return result;
    },
    provenance: (input) => store.getMemoryProvenance(input),
    exportPage: (input) => store.exportMemoryPage(input),
    async purge(input) {
      const result = await store.purgeMemory(input);
      active?.abort();
      return result;
    },
  };
  return {
    api,
    wake,
    run,
    noteProjection(omitted: readonly string[]) {
      injectionOmissions = [...new Set(omitted)];
    },
    start() {
      stopped = false;
      wake();
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
    },
    async dispose() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      active?.abort();
      if (busy) {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            busy,
            new Promise<void>((resolve) => {
              timeout = setTimeout(resolve, 5000);
            }),
          ]);
        } finally {
          if (timeout) clearTimeout(timeout);
        }
      }
    },
  };
}
