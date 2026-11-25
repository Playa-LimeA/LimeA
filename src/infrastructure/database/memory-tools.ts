import type { DatabaseSync } from 'node:sqlite';
import {
  isMemoryWriteTool,
  rememberInputSchema,
  updateMemoryInputSchema,
  type MemoryWriteResult,
  type MemoryWriteTarget,
} from '../../shared/contracts/tools/memory.ts';
import type { SyncMemoryStore } from '../../application/ports/memory-store.ts';
import { ensureBucket, readMemorySettings } from './memory-common.ts';
import { mutateMemoryInTransaction } from './memory-management.ts';
import { directMemoryUserInput, requestedMemoryWrite } from './memory-tool-source.ts';
import { createToolRepositories } from './tool-executions.ts';
import { fail, StorageError } from './errors.ts';

const profileBucket = (db: DatabaseSync) =>
  db
    .prepare("SELECT enabled FROM memory_buckets WHERE kind='profile' AND scope_key='global'")
    .get();

function allowedRequest(db: DatabaseSync, runId: string) {
  const settings = readMemorySettings(db);
  if (!settings.enabled || !settings.profileEnabled || profileBucket(db)?.['enabled'] === 0)
    return null;
  const steered = db
    .prepare(
      "SELECT 1 FROM session_inputs WHERE target_run_id=? AND state IN ('steering','frozen','requested','delivered') LIMIT 1",
    )
    .get(runId);
  if (steered) return null;
  const message = directMemoryUserInput(db, runId);
  return message ? requestedMemoryWrite(message) : null;
}

function failure(
  status: Exclude<MemoryWriteResult['status'], 'saved' | 'unchanged'>,
): MemoryWriteResult {
  return { type: 'memory-write', status };
}

function savePreference(
  db: DatabaseSync,
  executionId: string,
  runId: string,
  name: string,
  raw: unknown,
  visibleTarget?: MemoryWriteTarget,
): MemoryWriteResult {
  const request = allowedRequest(db, runId);
  if (!request || request.name !== name) return failure('not-authorized');
  const update = name === 'UpdateMemory' ? updateMemoryInputSchema.parse(raw) : undefined;
  const { text } = update ?? rememberInputSchema.parse(raw);
  if (request.text !== text) return failure('not-authorized');
  if (
    update &&
    db
      .prepare(
        "SELECT 1 FROM tool_executions WHERE run_id=? AND name='UpdateMemory' AND status='succeeded' AND json_extract(result_json,'$.status') IN ('saved','unchanged') LIMIT 1",
      )
      .get(runId)
  )
    return failure('not-authorized');
  if (
    update &&
    (visibleTarget?.entryId !== update.entryId || visibleTarget.revision !== update.revision)
  )
    return failure('target-unavailable');

  const bucket = ensureBucket(db, 'profile', 'global');
  const entry = update
    ? bucket.entries.find((item) => item.entryId === update.entryId)
    : bucket.entries.find((item) => item.text === text);
  if (update && entry?.revision !== update.revision) return failure('conflict');
  if (entry?.text === text)
    return {
      type: 'memory-write',
      status: 'unchanged',
      entryId: entry.entryId,
      revision: entry.revision,
    };

  try {
    const receipt = mutateMemoryInTransaction(
      db,
      {
        requestKey: 'memory-tool:' + executionId,
        bucketId: bucket.bucketId,
        expectedVersion: bucket.version,
        op: update ? 'edit' : 'add',
        ...(update ? { target: { entryId: update.entryId, revision: update.revision } } : {}),
        text,
      },
      !update,
    );
    return {
      type: 'memory-write',
      status: 'saved',
      entryId: receipt.entryId!,
      revision: (update?.revision ?? 0) + 1,
    };
  } catch (error) {
    if (error instanceof StorageError && error.detail.code === 'memory-capacity-exceeded')
      return failure('full');
    throw error;
  }
}

export function createMemoryWriteRepositories(
  db: DatabaseSync,
  transact: <T>(action: () => T) => T,
): Pick<SyncMemoryStore, 'getMemoryWriteTool' | 'executeMemoryWrite'> {
  // The outer transaction owns both the preference and the existing tool terminal record.
  const tools = createToolRepositories(db, (action) => action());
  return {
    getMemoryWriteTool: (runId) => allowedRequest(db, runId)?.name ?? null,
    executeMemoryWrite({ executionId, targetInStep }) {
      return transact(() => {
        const tool = tools.getToolExecution(executionId);
        if (!tool || !isMemoryWriteTool(tool.name)) fail('tool-missing', '缺少记忆工具执行记录');
        if (tool.result?.type === 'memory-write') return tool.result;
        if (tool.status !== 'running') fail('tool-finished', '记忆工具尚未领取或已结束');
        const result = savePreference(
          db,
          executionId,
          tool.runId,
          tool.name,
          tool.input,
          targetInStep?.stepId === tool.stepId ? targetInStep : undefined,
        );
        tools.finishTool({ executionId, status: 'succeeded', result });
        return result;
      });
    },
  };
}
