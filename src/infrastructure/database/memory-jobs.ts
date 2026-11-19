import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  MEMORY_LIMITS,
  memoryDraftSchema,
  memoryRequestSchema,
  type MemoryBucket,
  type MemorySettings,
  type MemoryJob,
  type MemoryJobState,
  type MemoryLease,
  type MemoryEntry,
  type MemorySourceRecord,
  type MemorySelection,
} from '../../shared/contracts/memory.ts';
import {
  modelTokenUsageSchema,
  type ModelTokenUsage,
} from '../../shared/contracts/model-attempts.ts';
import type { SyncMemoryStore } from '../../application/ports/memory-store.ts';
import {
  findMutation,
  memoryBytes,
  memoryHash,
  memoryRow,
  memoryRows,
  readMemoryBucket,
  readMemorySettings,
  saveMutation,
  touchMemory,
} from './memory-common.ts';
import { materializeMemorySource } from './memory-sources.ts';
import { fail } from './errors.ts';

export interface MemoryJobRow {
  job_id: string;
  bucket_id: string;
  learning_epoch: number;
  settings_revision: number;
  base_version: number;
  lease_generation: number;
  rules_version: number;
  state: MemoryJobState;
  source_ids_json: string;
  base_revisions_json: string;
  model_selection_json: string;
  model_fingerprint: string;
  request_json: string | null;
  request_hash: string | null;
  result_json: string | null;
  result_hash: string | null;
  result_attempt_id: string | null;
  created_at: number;
  updated_at: number;
  error_code: string | null;
}
function observedUsage(usage: ModelTokenUsage | null) {
  return {
    units: Math.max(
      usage?.totalTokens ?? 0,
      (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0),
    ),
    complete:
      usage?.totalTokens != null || (usage?.inputTokens != null && usage?.outputTokens != null),
  };
}
export function memoryJobRow(db: DatabaseSync, jobId: string): MemoryJobRow {
  const row = memoryRow<MemoryJobRow>(db, 'SELECT * FROM memory_jobs WHERE job_id=?', jobId);
  if (!row) fail('memory-source-stale', '记忆任务已不存在');
  return row;
}
export function memoryJobValid(db: DatabaseSync, row: MemoryJobRow, lease?: MemoryLease): boolean {
  const settings = readMemorySettings(db),
    bucket = readMemoryBucket(db, row.bucket_id);
  return (
    settings.enabled &&
    bucket.enabled &&
    settings[`${bucket.kind}Enabled`] &&
    row.settings_revision === settings.revision &&
    row.rules_version === settings.rulesVersion &&
    row.model_fingerprint === settings.modelFingerprint &&
    bucket.epoch === row.learning_epoch &&
    bucket.version === row.base_version &&
    bucket.leaseGeneration === row.lease_generation &&
    (!lease ||
      (row.learning_epoch === lease.epoch &&
        row.base_version === lease.baseVersion &&
        row.lease_generation === lease.leaseGeneration &&
        row.settings_revision === lease.settingsRevision))
  );
}
export function readMemoryJob(db: DatabaseSync, jobId: string, includeContent = true): MemoryJob {
  const r = memoryJobRow(db, jobId),
    bucket = readMemoryBucket(db, r.bucket_id);
  const revisions = JSON.parse(r.base_revisions_json) as { entryId: string; revision: number }[];
  const base: MemoryEntry[] = includeContent
    ? revisions.flatMap((ref) => {
        const e = memoryRow<Omit<MemoryEntry, 'locked'> & { locked: number }>(
          db,
          'SELECT r.entry_id AS entryId,r.revision,r.body AS text,r.classification,e.locked,e.position,e.updated_at AS updatedAt FROM memory_entry_revisions r JOIN memory_entries e ON e.entry_id=r.entry_id WHERE r.bucket_id=? AND r.entry_id=? AND r.revision=? AND r.body IS NOT NULL',
          r.bucket_id,
          ref.entryId,
          ref.revision,
        );
        return e ? [{ ...e, locked: Boolean(e.locked) }] : [];
      })
    : [];
  const sources = includeContent
    ? (JSON.parse(r.source_ids_json) as string[]).flatMap((sourceId) => {
        const source = db
          .prepare('SELECT payload_json FROM memory_sources WHERE source_id=?')
          .get(sourceId);
        return source?.['payload_json']
          ? [JSON.parse(String(source['payload_json'])) as MemorySourceRecord]
          : [];
      })
    : [];
  return {
    jobId,
    bucketId: r.bucket_id,
    kind: bucket.kind,
    epoch: r.learning_epoch,
    baseVersion: r.base_version,
    leaseGeneration: r.lease_generation,
    settingsRevision: r.settings_revision,
    state: r.state,
    selection: JSON.parse(r.model_selection_json) as MemorySelection,
    fingerprint: r.model_fingerprint,
    base,
    sources,
    request:
      includeContent && r.request_json
        ? memoryRequestSchema.parse(JSON.parse(r.request_json))
        : null,
    errorCode: r.error_code,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    attempts: Number(
      db.prepare('SELECT count(*) AS n FROM memory_attempts WHERE job_id=?').get(jobId)!['n'],
    ),
  };
}
function prepareSources(db: DatabaseSync, row: MemoryJobRow): void {
  if (row.request_json) return;
  const kept: string[] = [];
  let total = 0;
  for (const sourceId of JSON.parse(row.source_ids_json) as string[]) {
    const payload = materializeMemorySource(db, sourceId);
    if (!payload) continue;
    const bytes = memoryBytes(payload);
    if (total + bytes > MEMORY_LIMITS.sourceBytes) {
      db.prepare(
        "UPDATE memory_sources SET state='pending',job_id=NULL WHERE source_id=? AND state='claimed'",
      ).run(sourceId);
      continue;
    }
    kept.push(sourceId);
    total += bytes;
  }
  if (kept.length)
    db.prepare('UPDATE memory_jobs SET source_ids_json=? WHERE job_id=?').run(
      JSON.stringify(kept),
      row.job_id,
    );
  else
    db.prepare(
      "UPDATE memory_jobs SET state='stale',error_code='no_valid_sources',updated_at=? WHERE job_id=?",
    ).run(Date.now(), row.job_id);
}
function createBatchJob(
  db: DatabaseSync,
  bucket: MemoryBucket,
  settings: MemorySettings,
  sourceIds: string[],
  now: number,
  connected: boolean,
): MemoryJob {
  const jobId = randomUUID(),
    generation = bucket.leaseGeneration + 1;
  db.prepare('UPDATE memory_buckets SET lease_generation=? WHERE bucket_id=?').run(
    generation,
    bucket.bucketId,
  );
  db.prepare(
    `INSERT INTO memory_jobs(job_id,bucket_id,learning_epoch,settings_revision,base_version,lease_generation,rules_version,state,source_ids_json,base_revisions_json,model_selection_json,model_fingerprint,created_at,updated_at,error_code) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    jobId,
    bucket.bucketId,
    bucket.epoch,
    settings.revision,
    bucket.version,
    generation,
    settings.rulesVersion,
    connected ? 'queued' : 'blocked_connection',
    JSON.stringify(sourceIds),
    JSON.stringify(bucket.entries.map((e) => ({ entryId: e.entryId, revision: e.revision }))),
    JSON.stringify(settings.modelSelection),
    settings.modelFingerprint!,
    now,
    now,
    connected ? null : 'memory-connection-changed',
  );
  for (const sourceId of sourceIds)
    db.prepare(
      "UPDATE memory_sources SET state='claimed',reason='batch_counted',job_id=? WHERE source_id=?",
    ).run(jobId, sourceId);
  if (connected) prepareSources(db, memoryJobRow(db, jobId));
  return readMemoryJob(db, jobId, connected);
}
function invalidateJob(db: DatabaseSync, row: MemoryJobRow, reason: string): void {
  db.prepare(
    "UPDATE memory_jobs SET state='stale',error_code=?,request_json=NULL,result_json=NULL,updated_at=? WHERE job_id=?",
  ).run(reason, Date.now(), row.job_id);
  db.prepare(
    "UPDATE memory_sources SET state='skipped',reason=? WHERE job_id=? AND state IN ('claimed','failed','unknown')",
  ).run(reason, row.job_id);
}
function retireExpiredSources(db: DatabaseSync, row: MemoryJobRow, now: number): boolean {
  const ids = JSON.parse(row.source_ids_json) as string[];
  const valid = ids.filter((id) =>
    Boolean(
      db
        .prepare(
          "SELECT 1 FROM memory_sources WHERE source_id=? AND job_id=? AND learning_epoch=? AND state='claimed' AND attempts_spent<3 AND completed_at>=?",
        )
        .get(id, row.job_id, row.learning_epoch, now - MEMORY_LIMITS.expiryMs),
    ),
  );
  if (valid.length === ids.length && ids.length) return false;
  for (const id of valid)
    db.prepare("UPDATE memory_sources SET state='pending',job_id=NULL WHERE source_id=?").run(id);
  invalidateJob(db, row, 'source_expired');
  touchMemory(db);
  return true;
}
const jobAction = z
  .object({
    requestKey: z.string().min(1).max(128),
    jobId: z.string().min(1).max(128),
    expectedState: z.enum([
      'queued',
      'requesting',
      'result_ready',
      'published',
      'noop',
      'failed',
      'unknown',
      'stale',
      'blocked_connection',
    ]),
  })
  .strict();
export function createMemoryJobs(
  db: DatabaseSync,
  transact: <T>(fn: () => T) => T,
): Pick<
  SyncMemoryStore,
  | 'trimMemoryJob'
  | 'deferMemoryJob'
  | 'failMemoryJob'
  | 'claimMemoryJob'
  | 'getMemoryJob'
  | 'resumeBlockedMemoryJob'
  | 'startMemoryAttempt'
  | 'settleMemoryAttempt'
  | 'retryMemoryJob'
  | 'dismissMemoryJob'
  | 'skipMemoryJob'
  | 'recoverMemoryJobs'
  | 'cleanMemory'
> {
  return {
    trimMemoryJob(input) {
      return transact(() => {
        const row = memoryJobRow(db, input.jobId);
        const ids = JSON.parse(row.source_ids_json) as string[];
        if (
          row.state !== 'queued' ||
          row.request_json ||
          !memoryJobValid(db, row, input) ||
          !Number.isInteger(input.sourceCount) ||
          input.sourceCount < 0 ||
          input.sourceCount >= ids.length
        )
          fail('memory-source-stale', '不能改变已冻结请求的来源');
        for (const [index, id] of ids.entries()) {
          if (index < input.sourceCount) continue;
          if (input.sourceCount === 0 && index === 0)
            db.prepare(
              "UPDATE memory_sources SET state='skipped',reason='source_window_too_small' WHERE source_id=?",
            ).run(id);
          else
            db.prepare(
              "UPDATE memory_sources SET state='pending',job_id=NULL WHERE source_id=? AND state='claimed'",
            ).run(id);
        }
        if (input.sourceCount > 0)
          db.prepare('UPDATE memory_jobs SET source_ids_json=? WHERE job_id=?').run(
            JSON.stringify(ids.slice(0, input.sourceCount)),
            row.job_id,
          );
        else
          db.prepare(
            "UPDATE memory_jobs SET state='stale',error_code='source_window_too_small',updated_at=? WHERE job_id=?",
          ).run(Date.now(), row.job_id);
        touchMemory(db);
        return readMemoryJob(db, row.job_id);
      });
    },
    deferMemoryJob(input) {
      transact(() => {
        const row = memoryJobRow(db, input.jobId);
        if (row.state === 'queued' && memoryJobValid(db, row, input)) {
          if (input.reason === 'memory-source-stale') {
            if (!retireExpiredSources(db, row, Date.now())) invalidateJob(db, row, 'source_stale');
            touchMemory(db);
            return;
          }
          db.prepare('UPDATE memory_jobs SET error_code=?,updated_at=? WHERE job_id=?').run(
            input.reason,
            Date.now(),
            row.job_id,
          );
          touchMemory(db);
        }
      });
    },
    failMemoryJob(input) {
      transact(() => {
        const row = memoryJobRow(db, input.jobId);
        if (row.state === 'result_ready' && memoryJobValid(db, row, input)) {
          db.prepare(
            "UPDATE memory_jobs SET state='failed',result_json=NULL,result_attempt_id=NULL,error_code=?,updated_at=? WHERE job_id=?",
          ).run(input.reason, Date.now(), row.job_id);
          db.prepare(
            "UPDATE memory_sources SET state='failed',reason=? WHERE job_id=? AND state='claimed'",
          ).run(input.reason, row.job_id);
          touchMemory(db);
        }
      });
    },
    getMemoryJob: ({ jobId }) => readMemoryJob(db, jobId),
    claimMemoryJob(input) {
      return transact(() => {
        const settings = readMemorySettings(db);
        if (
          !settings.enabled ||
          !settings.modelSelection ||
          input.expectedSettingsRevision !== settings.revision ||
          JSON.stringify(input.selection) !== JSON.stringify(settings.modelSelection)
        )
          return null;
        const existing = memoryRow<{ job_id: string }>(
          db,
          "SELECT job_id FROM memory_jobs WHERE state IN ('queued','blocked_connection','result_ready') ORDER BY CASE state WHEN 'result_ready' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END,created_at LIMIT 1",
        );
        if (existing) {
          const row = memoryJobRow(db, existing.job_id);
          if (row.state === 'result_ready') return readMemoryJob(db, row.job_id);
          if (!memoryJobValid(db, row)) {
            invalidateJob(db, row, 'source_stale');
            touchMemory(db);
          } else if (!retireExpiredSources(db, row, input.now))
            return readMemoryJob(db, row.job_id);
        }
        const cutoff = input.now - MEMORY_LIMITS.expiryMs;
        const expired = db
          .prepare(
            "UPDATE memory_sources SET state='skipped',reason='expired',payload_json=NULL WHERE source_id IN (SELECT source_id FROM memory_sources WHERE state='pending' AND completed_at<? LIMIT 100)",
          )
          .run(cutoff);
        const candidates = memoryRows<{ bucket_id: string; kind: MemoryJob['kind'] }>(
          db,
          `SELECT b.bucket_id,b.kind FROM memory_sources s JOIN memory_buckets b ON b.bucket_id=s.bucket_id
           WHERE s.state='pending' AND s.reason IS NOT 'batch_counted' AND s.completed_at>=? AND b.enabled=1
             AND s.learning_epoch=b.learning_epoch AND s.settings_revision=?
             AND NOT EXISTS(SELECT 1 FROM memory_jobs j WHERE j.bucket_id=b.bucket_id AND
               (j.state IN ('queued','requesting','result_ready','blocked_connection') OR (j.state='unknown' AND j.learning_epoch=b.learning_epoch)))
           GROUP BY b.bucket_id HAVING count(*)>=? ORDER BY min(s.completed_at),b.bucket_id`,
          cutoff,
          settings.revision,
          MEMORY_LIMITS.batchSources,
        );
        if (expired.changes || candidates.length) touchMemory(db);
        for (const candidate of candidates) {
          if (!settings[`${candidate.kind}Enabled`]) continue;
          const bucket = readMemoryBucket(db, candidate.bucket_id);
          if (
            bucket.entries.filter((e) => e.locked).reduce((n, e) => n + [...e.text].length, 0) >=
              MEMORY_LIMITS.characters[bucket.kind] ||
            bucket.entries.filter((e) => e.locked).length >= MEMORY_LIMITS.entries
          ) {
            db.prepare(
              "UPDATE memory_sources SET state='skipped',reason='locked_capacity_full' WHERE bucket_id=? AND state='pending'",
            ).run(bucket.bucketId);
            continue;
          }
          // Count each eligible turn once, including turns deferred by a later size check.
          const pending = memoryRows<{ source_id: string }>(
            db,
            `SELECT source_id FROM memory_sources WHERE bucket_id=? AND state='pending' AND reason IS NOT 'batch_counted'
             AND learning_epoch=? AND settings_revision=? AND completed_at>=? ORDER BY completed_at,source_id`,
            bucket.bucketId,
            bucket.epoch,
            settings.revision,
            cutoff,
          );
          const fresh: string[] = [];
          for (const { source_id } of pending) {
            if (materializeMemorySource(db, source_id)) fresh.push(source_id);
            if (fresh.length === MEMORY_LIMITS.batchSources) break;
          }
          if (fresh.length < MEMORY_LIMITS.batchSources) continue;
          const countTurn = db.prepare(
            "UPDATE memory_sources SET reason='batch_counted' WHERE source_id=?",
          );
          for (const id of fresh) countTurn.run(id);
          const sources = memoryRows<{ source_id: string }>(
            db,
            `SELECT source_id FROM memory_sources WHERE bucket_id=? AND state='pending' AND reason='batch_counted'
             AND learning_epoch=? AND settings_revision=? AND completed_at>=? ORDER BY completed_at,source_id LIMIT ?`,
            bucket.bucketId,
            bucket.epoch,
            settings.revision,
            cutoff,
            MEMORY_LIMITS.batchSources,
          ).map((s) => s.source_id);
          const connected =
            input.resolution.status === 'resolved' &&
            input.resolution.fingerprint === settings.modelFingerprint;
          return createBatchJob(db, bucket, settings, sources, input.now, connected);
        }
        return null;
      });
    },
    resumeBlockedMemoryJob(input) {
      return transact(() => {
        const row = memoryJobRow(db, input.jobId);
        if (!['queued', 'blocked_connection'].includes(row.state))
          return readMemoryJob(db, row.job_id);
        if (!memoryJobValid(db, row, input) || Date.now() - row.created_at > MEMORY_LIMITS.expiryMs)
          invalidateJob(db, row, 'source_stale');
        else if (retireExpiredSources(db, row, Date.now())) return readMemoryJob(db, row.job_id);
        else {
          const connected =
            input.resolution.status === 'resolved' &&
            input.resolution.fingerprint === row.model_fingerprint;
          db.prepare('UPDATE memory_jobs SET state=?,error_code=?,updated_at=? WHERE job_id=?').run(
            connected ? 'queued' : 'blocked_connection',
            connected
              ? null
              : input.resolution.status === 'unavailable'
                ? input.resolution.code
                : 'memory-connection-changed',
            Date.now(),
            row.job_id,
          );
          if (connected) prepareSources(db, row);
        }
        touchMemory(db);
        return readMemoryJob(db, row.job_id);
      });
    },
    startMemoryAttempt(input) {
      // Commit permanent expiry before reporting failure: throwing inside the billing
      // transaction would roll back retirement and leave an unsendable queued job.
      const retired = transact(() => {
        const row = memoryJobRow(db, input.jobId);
        return (
          row.state === 'queued' &&
          memoryJobValid(db, row, input) &&
          retireExpiredSources(db, row, Date.now())
        );
      });
      if (retired) fail('memory-source-stale', '来源已过期，仍有效的来源已重新排队');
      return transact(() => {
        const row = memoryJobRow(db, input.jobId);
        if (row.state !== 'queued' || !memoryJobValid(db, row, input))
          fail('memory-source-stale', '记忆任务已失效');
        if (Date.now() - row.created_at > MEMORY_LIMITS.expiryMs)
          fail('memory-source-stale', '任务已过期');
        if (db.prepare("SELECT 1 FROM memory_attempts WHERE state='requesting'").get())
          fail('memory-attempt-busy', '已有整理请求尚未结束');
        const request = memoryRequestSchema.parse(
          row.request_json ? JSON.parse(row.request_json) : input.request,
        );
        const hash = memoryHash(request);
        if (
          hash !== input.requestHash ||
          (input.request && memoryHash(memoryRequestSchema.parse(input.request)) !== hash) ||
          (row.request_hash && row.request_hash !== hash)
        )
          fail('memory-output-invalid', '冻结请求摘要不一致');
        if (
          request.modelFingerprint !== row.model_fingerprint ||
          JSON.stringify(request.sourceIds) !== row.source_ids_json ||
          JSON.stringify(request.baseRevisions) !== row.base_revisions_json ||
          memoryBytes(request.prompt) > MEMORY_LIMITS.inputBytes ||
          request.estimatedInputTokens + 1024 + 512 > request.contextWindow ||
          memoryBytes(request.prompt) + 1024 > Math.floor(request.contextWindow * 0.8)
        )
          fail('memory-capacity-exceeded', '整理请求不符合冻结范围或窗口预算');
        for (const sourceId of request.sourceIds) {
          const source = db
            .prepare(
              'SELECT state,job_id,learning_epoch,attempts_spent,completed_at FROM memory_sources WHERE source_id=?',
            )
            .get(sourceId);
          if (
            !source ||
            source['state'] !== 'claimed' ||
            source['job_id'] !== row.job_id ||
            source['learning_epoch'] !== row.learning_epoch ||
            Number(source['attempts_spent']) >= 3 ||
            Date.now() - Number(source['completed_at']) > MEMORY_LIMITS.expiryMs
          )
            fail('memory-source-stale', '来源不可重试');
        }
        const ordinal =
          Number(
            db.prepare('SELECT count(*) AS n FROM memory_attempts WHERE job_id=?').get(row.job_id)![
              'n'
            ],
          ) + 1;
        if (ordinal > 3) fail('memory-source-stale', '整理尝试次数已用尽');
        const now = Date.now(),
          day = new Date(now).toISOString().slice(0, 10);
        const attemptId = randomUUID();
        db.prepare(
          "INSERT INTO memory_attempts(attempt_id,job_id,ordinal,state,request_hash,quota_day,reserved_units,started_at) VALUES(?,?,?,'requesting',?,?,0,?)",
        ).run(attemptId, row.job_id, ordinal, hash, day, now);
        db.prepare(
          `INSERT INTO memory_quota_days(day,reserved_calls,unknown_attempts,updated_at) VALUES(?,1,1,?)
           ON CONFLICT(day) DO UPDATE SET reserved_calls=reserved_calls+1,unknown_attempts=unknown_attempts+1,updated_at=excluded.updated_at`,
        ).run(day, now);
        db.prepare(
          "UPDATE memory_jobs SET request_json=?,request_hash=?,state='requesting',error_code=NULL,updated_at=? WHERE job_id=?",
        ).run(JSON.stringify(request), hash, now, row.job_id);
        for (const id of request.sourceIds)
          db.prepare(
            'UPDATE memory_sources SET attempts_spent=attempts_spent+1 WHERE source_id=?',
          ).run(id);
        touchMemory(db);
        return { attemptId, request };
      });
    },
    settleMemoryAttempt(input) {
      transact(() => {
        const attempt = db
          .prepare('SELECT * FROM memory_attempts WHERE attempt_id=?')
          .get(input.attemptId);
        if (!attempt) return;
        if (attempt['request_hash'] !== input.requestHash)
          fail('memory-output-invalid', '请求身份不匹配');
        const prior = attempt['usage_json']
          ? modelTokenUsageSchema.parse(JSON.parse(String(attempt['usage_json'])))
          : null;
        const received = input.usage ? modelTokenUsageSchema.parse(input.usage) : null;
        const usage = received
          ? (Object.fromEntries(
              Object.entries(received).map(([key, value]) => {
                const previous = prior?.[key as keyof ModelTokenUsage] ?? null;
                return [
                  key,
                  value == null ? previous : previous == null ? value : Math.max(value, previous),
                ];
              }),
            ) as ModelTokenUsage)
          : null;
        if (usage && JSON.stringify(usage) !== JSON.stringify(prior)) {
          const oldUsage = observedUsage(prior),
            nextUsage = observedUsage(usage);
          const old = oldUsage.units,
            next = nextUsage.units,
            reserve = Number(attempt['reserved_units']);
          db.prepare(
            'UPDATE memory_quota_days SET known_tokens=known_tokens+?,charged_units=charged_units+?,unknown_attempts=unknown_attempts-?,updated_at=? WHERE day=?',
          ).run(
            next - old,
            Math.max(reserve, next) - Math.max(reserve, old),
            Number(!oldUsage.complete && nextUsage.complete),
            Date.now(),
            attempt['quota_day']!,
          );
          db.prepare('UPDATE memory_attempts SET usage_json=? WHERE attempt_id=?').run(
            JSON.stringify(usage),
            input.attemptId,
          );
        }
        if (attempt['state'] !== 'requesting') {
          touchMemory(db);
          return;
        }
        db.prepare(
          'UPDATE memory_attempts SET state=?,finished_at=?,error_code=? WHERE attempt_id=?',
        ).run(input.status, Date.now(), input.errorCode ?? null, input.attemptId);
        if (attempt['purged']) {
          db.prepare('DELETE FROM memory_attempts WHERE attempt_id=?').run(input.attemptId);
          touchMemory(db);
          return;
        }
        const row = memoryJobRow(db, String(attempt['job_id']));
        if (!memoryJobValid(db, row) || row.state === 'stale') {
          invalidateJob(db, row, 'source_stale');
          touchMemory(db);
          return;
        }
        if (input.status === 'succeeded') {
          const result = memoryDraftSchema.parse(input.result);
          if (memoryBytes(result) > MEMORY_LIMITS.outputBytes)
            fail('memory-output-invalid', '整理输出超限');
          db.prepare(
            "UPDATE memory_jobs SET state='result_ready',result_json=?,result_hash=?,result_attempt_id=?,updated_at=? WHERE job_id=?",
          ).run(
            JSON.stringify(result),
            memoryHash(result),
            input.attemptId,
            Date.now(),
            row.job_id,
          );
        } else {
          const state = input.status === 'unknown' ? 'unknown' : 'failed';
          db.prepare('UPDATE memory_jobs SET state=?,error_code=?,updated_at=? WHERE job_id=?').run(
            state,
            input.errorCode ?? input.status,
            Date.now(),
            row.job_id,
          );
          db.prepare("UPDATE memory_sources SET state=? WHERE job_id=? AND state='claimed'").run(
            state,
            row.job_id,
          );
        }
        touchMemory(db);
      });
    },
    retryMemoryJob(raw) {
      const input = jobAction.extend({ acknowledgeUnknown: z.boolean() }).parse(raw);
      return transact(() => {
        const request = { operation: 'retry', input },
          replay = findMutation(db, input.requestKey, request);
        if (replay) return replay;
        const row = memoryJobRow(db, input.jobId);
        if (row.state !== input.expectedState || !['failed', 'unknown'].includes(row.state))
          fail('memory-version-conflict', '任务状态已改变');
        if (row.state === 'unknown' && !input.acknowledgeUnknown)
          fail('memory-attempt-unknown', '须确认可能产生重复费用');
        const bucket = readMemoryBucket(db, row.bucket_id);
        const sameAdmission = memoryJobValid(db, {
          ...row,
          base_version: bucket.version,
          lease_generation: bucket.leaseGeneration,
        });
        if (
          !sameAdmission ||
          !row.request_json ||
          Date.now() - row.created_at > MEMORY_LIMITS.expiryMs
        )
          fail('memory-source-stale', '旧任务不可重试，请保留当前记忆或放弃此批');
        if (
          Number(
            db.prepare('SELECT count(*) AS n FROM memory_attempts WHERE job_id=?').get(row.job_id)![
              'n'
            ],
          ) >= 3
        )
          fail('memory-source-stale', '尝试次数已用尽');
        if (
          db
            .prepare(
              `SELECT 1 FROM memory_jobs WHERE bucket_id=? AND job_id<>? AND
               (state IN ('queued','requesting','result_ready','blocked_connection') OR (state='unknown' AND learning_epoch=?))`,
            )
            .get(row.bucket_id, row.job_id, row.learning_epoch)
        )
          fail('memory-version-conflict', '该范围正在处理其他来源');
        const sourceIds = JSON.parse(row.source_ids_json) as string[];
        if (
          !sourceIds.length ||
          sourceIds.some(
            (id) =>
              !db
                .prepare(
                  "SELECT 1 FROM memory_sources WHERE source_id=? AND job_id=? AND learning_epoch=? AND state IN ('failed','unknown') AND attempts_spent<3 AND completed_at>=?",
                )
                .get(id, row.job_id, bucket.epoch, Date.now() - MEMORY_LIMITS.expiryMs),
          )
        )
          fail('memory-source-stale', '来源已过期或尝试次数已用尽');
        if (!memoryJobValid(db, row)) {
          // The user explicitly requested another attempt against the newer baseline.
          db.prepare(
            "UPDATE memory_jobs SET state='stale',request_json=NULL,result_json=NULL,error_code='baseline_requeued',updated_at=? WHERE job_id=?",
          ).run(Date.now(), row.job_id);
          createBatchJob(db, bucket, readMemorySettings(db), sourceIds, Date.now(), true);
          const receipt = { version: bucket.version, jobId: row.job_id };
          saveMutation(db, input.requestKey, request, 'retry', receipt);
          return receipt;
        }
        db.prepare(
          "UPDATE memory_jobs SET state='queued',error_code=NULL,updated_at=? WHERE job_id=?",
        ).run(Date.now(), row.job_id);
        db.prepare(
          "UPDATE memory_sources SET state='claimed' WHERE job_id=? AND state IN ('failed','unknown')",
        ).run(row.job_id);
        const receipt = { version: row.base_version, jobId: row.job_id };
        saveMutation(db, input.requestKey, request, 'retry', receipt);
        return receipt;
      });
    },
    dismissMemoryJob(raw) {
      const input = jobAction.parse(raw);
      return transact(() => {
        const request = { operation: 'dismiss', input },
          replay = findMutation(db, input.requestKey, request);
        if (replay) return replay;
        const row = memoryJobRow(db, input.jobId);
        if (
          row.state !== input.expectedState ||
          !['queued', 'blocked_connection', 'failed', 'unknown'].includes(row.state)
        )
          fail('memory-version-conflict', '任务不可放弃');
        invalidateJob(db, row, 'user_dismissed');
        const receipt = { version: row.base_version, jobId: row.job_id };
        saveMutation(db, input.requestKey, request, 'dismiss', receipt);
        return receipt;
      });
    },
    skipMemoryJob(input) {
      transact(() => {
        const row = memoryJobRow(db, input.jobId);
        if (memoryJobValid(db, row, input) && ['queued', 'result_ready'].includes(row.state))
          invalidateJob(db, row, input.reason);
        touchMemory(db);
      });
    },
    recoverMemoryJobs() {
      transact(() => {
        db.prepare(
          "UPDATE memory_attempts SET state='unknown',finished_at=?,error_code='process_interrupted' WHERE state='requesting'",
        ).run(Date.now());
        db.prepare(
          "UPDATE memory_jobs SET state='unknown',error_code='process_interrupted',updated_at=? WHERE state='requesting'",
        ).run(Date.now());
        db.prepare(
          "UPDATE memory_sources SET state='unknown' WHERE state='claimed' AND job_id IN (SELECT job_id FROM memory_jobs WHERE state='unknown')",
        ).run();
        for (const r of memoryRows<MemoryJobRow>(
          db,
          "SELECT * FROM memory_jobs WHERE state IN ('queued','requesting','result_ready','unknown','blocked_connection','failed')",
        ))
          if (!memoryJobValid(db, r)) {
            const bucket = readMemoryBucket(db, r.bucket_id);
            if (
              !['failed', 'unknown'].includes(r.state) ||
              !memoryJobValid(db, {
                ...r,
                base_version: bucket.version,
                lease_generation: bucket.leaseGeneration,
              })
            )
              invalidateJob(db, r, 'source_stale');
          }
        // Older versions could queue a job after a single turn. Rebatch unsent work
        // without replaying frozen retries or counting new, size-limited batches twice.
        for (const row of memoryRows<MemoryJobRow>(
          db,
          `SELECT * FROM memory_jobs j WHERE state IN ('queued','blocked_connection') AND request_json IS NULL
           AND NOT EXISTS (SELECT 1 FROM memory_attempts a WHERE a.job_id=j.job_id)
           AND NOT EXISTS (SELECT 1 FROM memory_sources s WHERE s.job_id=j.job_id AND s.reason='batch_counted')`,
        )) {
          db.prepare(
            "UPDATE memory_sources SET state='pending',job_id=NULL WHERE job_id=? AND state='claimed'",
          ).run(row.job_id);
          invalidateJob(db, row, 'batch_requeued');
        }
        db.prepare('DELETE FROM memory_attempts WHERE purged=1').run();
        touchMemory(db);
      });
    },
    cleanMemory({ now }) {
      transact(() => {
        const before = db.prepare('SELECT total_changes() AS n').get()!['n'];
        db.prepare(
          "UPDATE memory_sources SET state='skipped',reason='expired',payload_json=NULL WHERE source_id IN (SELECT source_id FROM memory_sources WHERE state='pending' AND completed_at<? LIMIT 100)",
        ).run(now - MEMORY_LIMITS.expiryMs);
        db.prepare(
          `UPDATE memory_jobs SET request_json=NULL,result_json=NULL WHERE job_id IN (SELECT job_id FROM memory_jobs WHERE ((state IN ('published','noop','stale') AND updated_at<?) OR (state IN ('failed','unknown') AND created_at<?)) AND (request_json IS NOT NULL OR result_json IS NOT NULL) LIMIT 100)`,
        ).run(now - 86400_000, now - MEMORY_LIMITS.expiryMs);
        db.prepare(
          `UPDATE memory_sources SET payload_json=NULL WHERE source_id IN (SELECT s.source_id FROM memory_sources s LEFT JOIN memory_jobs j ON j.job_id=s.job_id WHERE s.payload_json IS NOT NULL AND ((s.state IN ('processed','skipped') AND s.completed_at<?) OR (s.state IN ('failed','unknown') AND s.completed_at<?)) AND (j.state IS NULL OR j.state<>'result_ready') LIMIT 100)`,
        ).run(now - 86400_000, now - MEMORY_LIMITS.expiryMs);
        db.prepare(
          `UPDATE memory_entry_revisions SET body=NULL,redacted_at=? WHERE rowid IN (SELECT r.rowid FROM memory_entry_revisions r JOIN memory_entries e ON e.entry_id=r.entry_id WHERE r.body IS NOT NULL AND (e.state='deleted' OR e.current_revision<>r.revision) AND r.created_at<? LIMIT 100)`,
        ).run(now, now - 86400_000);
        // Keep every job reachable from any retained revision. Source tombstones still
        // prevent history replay after unreferenced terminal request metadata expires.
        const garbage = db
          .prepare(
            "SELECT job_id FROM memory_jobs j WHERE state IN ('published','noop','stale') AND updated_at<? AND NOT EXISTS(SELECT 1 FROM memory_entry_revisions r WHERE r.origin_job_id=j.job_id) AND NOT EXISTS(SELECT 1 FROM memory_attempts a WHERE a.job_id=j.job_id AND a.state='requesting') LIMIT 100",
          )
          .all(now - 90 * 86400_000);
        for (const row of garbage) {
          db.prepare('UPDATE memory_jobs SET result_attempt_id=NULL WHERE job_id=?').run(
            row['job_id']!,
          );
          db.prepare('UPDATE memory_sources SET job_id=NULL WHERE job_id=?').run(row['job_id']!);
          db.prepare('DELETE FROM memory_attempts WHERE job_id=?').run(row['job_id']!);
          db.prepare('DELETE FROM memory_jobs WHERE job_id=?').run(row['job_id']!);
        }
        if (db.prepare('SELECT total_changes() AS n').get()!['n'] !== before) touchMemory(db);
      });
    },
  };
}
