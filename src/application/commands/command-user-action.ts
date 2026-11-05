import type { CommandStore } from '../../harness/ports/command-store.ts';
import type { CommandRuntimeRequest } from '../../shared/contracts/command-runtime.ts';

/** Persist intent first; natural completion after commit is already a successful end. */
export async function performCommandUserAction(
  store: Pick<CommandStore, 'commandUserAction'>,
  cancelRun: (runId: string) => Promise<void>,
  input: CommandRuntimeRequest,
) {
  const snapshot = await store.commandUserAction(input);
  if (input.action === 'release-end' && snapshot.runId) {
    try {
      await cancelRun(snapshot.runId);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'run-not-active'))
        throw error;
    }
  }
  return snapshot;
}
