import { randomUUID } from 'node:crypto';
import { isTeamDirectSession } from '../../shared/contracts/team-direct.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  MEMORY_LIMITS,
  memoryKindSchema,
  memoryMutationSchema,
  memorySettingsInputSchema,
  type MemoryEntry,
  type MemoryMutation,
} from '../../shared/contracts/memory.ts';
import type { SyncMemoryStore } from '../../application/ports/memory-store.ts';
import {
  cutoffMemory,
  ensureBucket,
  findMutation,
  insertMemoryRevision,
  memoryRow,
  readMemoryBucket,
  readMemorySettings,
  saveMutation,
  touchMemory,
} from './memory-common.ts';
import { directMemoryUserInput } from './memory-tool-source.ts';
import { memoryRunKinds } from './memory-sources.ts';
import { fail } from './errors.ts';

/** Caller owns the transaction, including any durable tool receipt. */
export function mutateMemoryInTransaction(
  db: DatabaseSync,
  input: MemoryMutation,
  preservePending = false,
) {
  const request = { operation: 'mutate', input };
  const replay = findMutation(db, input.requestKey, request);
  if (replay) return replay;
  const bucket = readMemoryBucket(db, input.bucketId);
  if (bucket.version !== input.expectedVersion)
    fail('memory-version-conflict', '记忆已更新，请刷新后重试');
  const target = input.target && bucket.entries.find((e) => e.entryId === input.target!.entryId);
  if (
    ['edit', 'delete', 'lock', 'unlock'].includes(input.op) &&
    (!target || target.revision !== input.target?.revision)
  )
    fail('memory-version-conflict', '目标条目已改变');
  if (['add', 'edit'].includes(input.op) && !input.text)
    fail('memory-output-invalid', '记忆正文不能为空');
  const entries = bucket.entries.filter((e) => e.entryId !== target?.entryId);
  let changed: MemoryEntry | undefined;
  if (['add', 'edit', 'lock', 'unlock'].includes(input.op)) {
    changed = {
      entryId: target?.entryId ?? randomUUID(),
      revision: (target?.revision ?? 0) + 1,
      text: input.text ?? target!.text,
      classification: input.classification ?? target?.classification ?? 'preference',
      locked: input.op !== 'unlock',
      position: target?.position ?? Math.max(-1, ...entries.map((e) => e.position)) + 1,
      updatedAt: Date.now(),
    };
    entries.push(changed);
    if (
      entries.length > MEMORY_LIMITS.entries ||
      entries.reduce((n, e) => n + [...e.text].length, 0) > MEMORY_LIMITS.characters[bucket.kind]
    )
      fail('memory-capacity-exceeded', '该范围记忆已满，请缩短正文或删除条目');
  }
  let skipped = 0;
  if (preservePending)
    db.prepare('UPDATE memory_buckets SET version=version+1,updated_at=? WHERE bucket_id=?').run(
      Date.now(),
      bucket.bucketId,
    );
  else skipped = cutoffMemory(db, bucket.bucketId, 'manual_cutoff');
  const mutationId = randomUUID();
  const receipt = {
    bucketId: bucket.bucketId,
    version: bucket.version + 1,
    epoch: bucket.epoch + Number(!preservePending),
    skipped,
    ...(changed ? { entryId: changed.entryId } : {}),
  };
  saveMutation(db, input.requestKey, request, input.op, receipt, mutationId, input.target);
  if (input.op === 'reset') {
    db.prepare("UPDATE memory_entries SET state='deleted',updated_at=? WHERE bucket_id=?").run(
      Date.now(),
      bucket.bucketId,
    );
    db.prepare('UPDATE memory_entry_revisions SET body=NULL,redacted_at=? WHERE bucket_id=?').run(
      Date.now(),
      bucket.bucketId,
    );
  } else if (input.op === 'enable' || input.op === 'disable') {
    db.prepare('UPDATE memory_buckets SET enabled=? WHERE bucket_id=?').run(
      Number(input.op === 'enable'),
      bucket.bucketId,
    );
  } else {
    if (target)
      db.prepare('UPDATE memory_entry_revisions SET body=NULL,redacted_at=? WHERE entry_id=?').run(
        Date.now(),
        target.entryId,
      );
    if (input.op === 'delete')
      db.prepare("UPDATE memory_entries SET state='deleted',updated_at=? WHERE entry_id=?").run(
        Date.now(),
        target!.entryId,
      );
    if (changed) insertMemoryRevision(db, bucket.bucketId, changed, { mutationId });
  }
  return receipt;
}

export function createMemoryManagement(
  db: DatabaseSync,
  transact: <T>(fn: () => T) => T,
): Pick<
  SyncMemoryStore,
  | 'getMemorySettings'
  | 'findMemoryMutation'
  | 'updateMemorySettings'
  | 'ensureMemoryBucket'
  | 'getMemorySnapshot'
  | 'mutateMemory'
  | 'purgeMemory'
> {
  return {
    getMemorySettings: () => readMemorySettings(db),
    findMemoryMutation: (input) => findMutation(db, input.requestKey, input.request),
    updateMemorySettings(raw) {
      const { fingerprint, ...request } = raw;
      const input = memorySettingsInputSchema.parse(request);
      return transact(() => {
        const replay = findMutation(db, input.requestKey, { operation: 'settings', input });
        if (replay) return replay;
        const settings = readMemorySettings(db);
        if (settings.revision !== input.expectedRevision)
          fail('memory-version-conflict', '记忆设置已更新，请刷新');
        if (
          input.enabled &&
          (!input.modelSelection || !fingerprint || !/^[a-f0-9]{64}$/.test(fingerprint))
        )
          fail('memory-connection-changed', '请选择可用的整理模型');
        const values = [
          Number(input.enabled),
          Number(input.profileEnabled),
          Number(input.workspaceEnabled),
          Number(input.characterEnabled),
          Number(input.enabled && input.pluginsEnabled),
        ];
        db.prepare(
          'UPDATE memory_settings SET revision=revision+1,enabled=?,profile_enabled=?,workspace_enabled=?,character_enabled=?,plugins_enabled=?,model_selection_json=?,model_fingerprint=?,updated_at=? WHERE id=1',
        ).run(
          ...values,
          input.modelSelection ? JSON.stringify(input.modelSelection) : null,
          fingerprint,
          Date.now(),
        );
        let skipped = 0;
        for (const row of db.prepare('SELECT bucket_id FROM memory_buckets').all())
          skipped += cutoffMemory(db, String(row['bucket_id']), 'settings_changed');
        const receipt = { version: settings.revision + 1, skipped };
        saveMutation(db, input.requestKey, { operation: 'settings', input }, 'settings', receipt);
        return receipt;
      });
    },
    ensureMemoryBucket(raw) {
      const input = z
        .object({ kind: memoryKindSchema, scopeKey: z.string().min(1).max(128) })
        .strict()
        .parse(raw);
      return transact(() => {
        if (input.kind === 'character' && input.scopeKey === BLANK_CHARACTER_ID)
          fail('memory-source-stale', '空白角色不保存角色记忆');
        if (
          input.kind === 'profile'
            ? input.scopeKey !== 'global'
            : !db
                .prepare(
                  input.kind === 'workspace'
                    ? 'SELECT 1 FROM workspaces WHERE workspace_id=?'
                    : 'SELECT 1 FROM character_library WHERE character_id=?',
                )
                .get(input.scopeKey)
        )
          fail('memory-source-stale', '记忆范围不存在');
        const bucket = ensureBucket(db, input.kind, input.scopeKey);
        touchMemory(db);
        return bucket;
      });
    },
    getMemorySnapshot({ runId, teamProfileOnly }) {
      const settings = readMemorySettings(db);
      if (!settings.enabled || (teamProfileOnly && !settings.profileEnabled))
        return { settings, buckets: [] };
      const teamSession = teamProfileOnly
        ? db.prepare('SELECT session_id FROM runs WHERE run_id=?').get(runId)?.['session_id']
        : undefined;
      const scopes = teamProfileOnly
        ? typeof teamSession === 'string' &&
          isTeamDirectSession(teamSession) &&
          directMemoryUserInput(db, runId) !== null
          ? [{ kind: 'profile' as const, key: 'global' }]
          : []
        : memoryRunKinds(db, runId);
      const buckets = scopes.flatMap((scope) => {
        if (!settings[`${scope.kind}Enabled`]) return [];
        const row = db
          .prepare(
            'SELECT bucket_id FROM memory_buckets WHERE kind=? AND scope_key=? AND enabled=1',
          )
          .get(scope.kind, scope.key);
        return row ? [readMemoryBucket(db, String(row['bucket_id']))] : [];
      });
      return { settings, buckets };
    },
    mutateMemory(raw) {
      const input = memoryMutationSchema.parse(raw);
      return transact(() => mutateMemoryInTransaction(db, input));
    },
    purgeMemory(raw) {
      const input = z
        .object({
          requestKey: z.string().min(1).max(128),
          expectedRevision: z.number().int().nonnegative(),
        })
        .strict()
        .parse(raw);
      return transact(() => {
        const request = { operation: 'purge', input };
        const replay = findMutation(db, input.requestKey, request);
        if (replay) return replay;
        const settings = readMemorySettings(db);
        if (settings.revision !== input.expectedRevision)
          fail('memory-version-conflict', '设置已改变，请刷新后清除');
        db.prepare(
          'UPDATE memory_settings SET enabled=0,plugins_enabled=0,revision=revision+1,model_selection_json=NULL,model_fingerprint=NULL WHERE id=1',
        ).run();
        db.prepare('UPDATE memory_jobs SET result_attempt_id=NULL').run();
        db.prepare(
          "UPDATE memory_attempts SET job_id=NULL,purged=1 WHERE state='requesting'",
        ).run();
        db.prepare('DELETE FROM memory_attempts WHERE purged=0').run();
        db.prepare('DELETE FROM memory_entry_revisions').run();
        db.prepare('DELETE FROM memory_entries').run();
        db.prepare('DELETE FROM memory_sources').run();
        db.prepare('DELETE FROM memory_jobs').run();
        db.prepare('DELETE FROM memory_run_scopes').run();
        db.prepare('DELETE FROM memory_buckets').run();
        db.prepare('DELETE FROM memory_mutations').run();
        const receipt = { version: settings.revision + 1 };
        saveMutation(db, input.requestKey, request, 'purge', receipt);
        return receipt;
      });
    },
  };
}

export function requireMemoryRevision(
  db: DatabaseSync,
  entryId: string,
  revision: number,
  bucketId: string,
): { origin_job_id: string | null; origin_mutation_id: string | null } {
  const r = memoryRow<{ origin_job_id: string | null; origin_mutation_id: string | null }>(
    db,
    'SELECT origin_job_id,origin_mutation_id FROM memory_entry_revisions WHERE bucket_id=? AND entry_id=? AND revision=?',
    bucketId,
    entryId,
    revision,
  );
  if (!r) fail('memory-source-stale', '来源修订不存在');
  return r;
}
