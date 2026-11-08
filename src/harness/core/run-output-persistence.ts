import type { ModelRetryState } from '../../shared/contracts/model-attempts.ts';
import type { ChatMessagePart } from '../../shared/contracts/chat.ts';
import type { RunStore, SaveOutput } from '../ports/run-store.ts';
import type { ToolExecution, ToolStore } from '../ports/tool-store.ts';
import { ToolStorageError } from '../tools/dispatcher.ts';
import type { RunOutput } from './run-output.ts';

const PERSIST_INTERVAL_MS = 250;

/** One version ledger and in-flight write shared by snapshots, intents and recovery. */
export function createRunOutputPersistence(options: {
  runId: string;
  store: Pick<RunStore, 'saveOutput'>;
  output: RunOutput;
  abort: () => void;
  trace: (event: string, detail: Record<string, unknown>) => void;
}) {
  let revision = 0,
    attemptedRevision = 0,
    persistedChanges = 0;
  let failed = false,
    recovering = false;
  let pending: Promise<void> | undefined;
  const snapshot = (next: number) => ({
    runId: options.runId,
    revision: next,
    parts: options.output.snapshot(),
  });
  const persist = (): Promise<void> => {
    if (recovering || pending) return pending ?? Promise.resolve();
    if (failed || options.output.changes === persistedChanges) return Promise.resolve();
    const changes = options.output.changes;
    const next = revision + 1;
    attemptedRevision = next;
    const input = snapshot(next);
    pending = (async () => {
      try {
        await options.store.saveOutput(input);
        revision = next;
        persistedChanges = changes;
      } catch (error) {
        options.trace('run.save-output-error', { error, revision: next });
        failed = true;
        options.abort();
      }
    })().finally(() => {
      pending = undefined;
    });
    return pending;
  };
  const timer = setInterval(() => {
    void persist();
  }, PERSIST_INTERVAL_MS);
  return {
    get failed() {
      return failed;
    },
    get finalRevision() {
      return Math.max(revision, attemptedRevision) + 1;
    },
    markFailed() {
      failed = true;
    },
    stop() {
      clearInterval(timer);
    },
    wait: async () => {
      await pending;
    },
    persist,
    async checkpoint() {
      await pending;
      await persist();
      if (failed) throw new ToolStorageError();
    },
    async beginTool(
      store: ToolStore,
      input: Omit<Parameters<ToolStore['beginTool']>[0], 'parts' | 'revision'>,
    ): Promise<ToolExecution> {
      await pending;
      if (failed) throw new ToolStorageError();
      const changes = options.output.changes;
      const next = revision + 1;
      attemptedRevision = next;
      const savedInput = { ...input, ...snapshot(next) };
      let saved: ToolExecution | undefined;
      pending = (async () => {
        try {
          saved = await store.beginTool(savedInput);
          revision = next;
          persistedChanges = changes;
        } catch (error) {
          options.trace('run.begin-tool-error', {
            error,
            stepId: input.stepId,
            executionId: input.executionId,
          });
          failed = true;
          options.abort();
        }
      })().finally(() => {
        pending = undefined;
      });
      await pending;
      if (!saved || failed) throw new ToolStorageError();
      return saved;
    },
    async recoverAttempt(input: {
      prepare: () => boolean;
      write: (snapshot: SaveOutput & { parts: ChatMessagePart[] }) => Promise<ModelRetryState>;
      confirmed: () => void;
    }): Promise<ModelRetryState | null> {
      recovering = true;
      try {
        await pending;
        if (failed) throw new ToolStorageError();
        if (!input.prepare()) return null;
        const next = Math.max(revision, attemptedRevision) + 1;
        attemptedRevision = next;
        const operation = input.write(snapshot(next));
        // Timer callers never observe a rejected promise; the attempt lifecycle owns this error.
        pending = operation
          .then(
            () => {},
            () => {},
          )
          .finally(() => {
            pending = undefined;
          });
        const saved = await operation;
        await pending;
        revision = next;
        input.confirmed();
        persistedChanges = options.output.changes;
        return saved;
      } finally {
        recovering = false;
      }
    },
  };
}

export type RunOutputPersistence = ReturnType<typeof createRunOutputPersistence>;
