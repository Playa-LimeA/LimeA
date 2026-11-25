import { z } from 'zod';
import type { ContextAdditions } from '../../harness/ports/model-driver.ts';
import type { ToolDefinition, ToolScope } from '../../harness/ports/tool.ts';
import type { ToolStore } from '../../harness/ports/tool-store.ts';
import {
  memoryWriteTargetSchema,
  rememberInputSchema,
  updateMemoryInputSchema,
  type MemoryWriteTarget,
} from '../../shared/contracts/tools/memory.ts';
import type { MemoryStore } from '../ports/memory-store.ts';

const deliveredBuckets = z.array(z.object({ entries: z.array(memoryWriteTargetSchema) }));

export function createMemoryWriteTools(
  store: Pick<MemoryStore, 'executeMemoryWrite'> & Pick<ToolStore, 'getToolExecution'>,
) {
  const visible = new Map<string, { stepId: string; entries: MemoryWriteTarget[] }>();
  async function execute(scope: ToolScope, requested?: MemoryWriteTarget) {
    scope.signal.throwIfAborted();
    const { executionId, runId, stepId } = scope;
    if (!executionId || !runId || !stepId) throw new Error('memory-tool-missing-scope');
    const snapshot = visible.get(runId);
    const target =
      requested && snapshot?.stepId === stepId
        ? snapshot.entries.find(
            (entry) => entry.entryId === requested.entryId && entry.revision === requested.revision,
          )
        : undefined;
    try {
      return await store.executeMemoryWrite({
        executionId,
        ...(target ? { targetInStep: { ...target, stepId } } : {}),
      });
    } catch (error) {
      // The database can have committed both records even when the reply was lost.
      const saved = await store.getToolExecution(executionId).catch(() => null);
      if (saved?.result?.type === 'memory-write') return saved.result;
      throw error;
    }
  }

  const rules =
    'Only save a lasting global preference explicitly requested by the current user. Copy the requested new preference verbatim, excluding command words and outer quotes. Only saved or unchanged means the operation succeeded.';
  const definitions: ToolDefinition[] = [
    {
      name: 'Remember',
      inputSchema: rememberInputSchema,
      description: 'Add one global preference without changing existing entries. ' + rules,
      async execute(_input, scope) {
        return execute(scope);
      },
    },
    {
      name: 'UpdateMemory',
      inputSchema: updateMemoryInputSchema,
      description:
        'Replace one existing global preference. Use the entryId and revision from this step’s supplied memory. If the target is ambiguous, ask the user which visible entry they mean. On conflict, do not fall back to Remember. ' +
        rules,
      async execute(input, scope) {
        const { entryId, revision } = updateMemoryInputSchema.parse(input);
        return execute(scope, { entryId, revision });
      },
    },
  ];
  return {
    definitions,
    acceptContext(runId: string, stepId: string, receipt: ContextAdditions['receipt']) {
      const buckets = deliveredBuckets.safeParse(receipt.details['buckets']);
      if (receipt.omitted.includes('context-budget-rejected') || !buckets.success) {
        visible.delete(runId);
        return;
      }
      visible.set(runId, { stepId, entries: buckets.data.flatMap((bucket) => bucket.entries) });
    },
    finished(runId: string) {
      visible.delete(runId);
    },
  };
}
