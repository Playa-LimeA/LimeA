import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { SyncMemoryStore } from '../../application/ports/memory-store.ts';
import {
  MEMORY_LIMITS,
  memoryDraftSchema,
  type MemoryEntry,
} from '../../shared/contracts/memory.ts';
import {
  insertMemoryRevision,
  memoryHash,
  readMemoryBucket,
  touchMemory,
} from './memory-common.ts';
import { memoryJobRow, memoryJobValid } from './memory-jobs.ts';
import { fail } from './errors.ts';

export function createMemoryPublisher(
  db: DatabaseSync,
  transact: <T>(fn: () => T) => T,
): Pick<SyncMemoryStore, 'publishMemoryJob'> {
  return {
    publishMemoryJob(input) {
      transact(() => {
        const job = memoryJobRow(db, input.jobId);
        if (['published', 'noop', 'stale'].includes(job.state)) return;
        if (job.state !== 'result_ready' || !job.result_json)
          fail('memory-output-invalid', '尚无完整整理结果');
        if (!memoryJobValid(db, job, input)) {
          db.prepare(
            "UPDATE memory_jobs SET state='stale',request_json=NULL,result_json=NULL,error_code='source_stale',updated_at=? WHERE job_id=?",
          ).run(Date.now(), job.job_id);
          db.prepare(
            "UPDATE memory_sources SET state='skipped',reason='source_stale' WHERE job_id=? AND state='claimed'",
          ).run(job.job_id);
          touchMemory(db);
          return;
        }
        const attempt = db
          .prepare(
            "SELECT * FROM memory_attempts WHERE attempt_id=? AND job_id=? AND state='succeeded'",
          )
          .get(job.result_attempt_id, job.job_id);
        const draft = memoryDraftSchema.parse(JSON.parse(job.result_json));
        if (!attempt || memoryHash(draft) !== job.result_hash)
          fail('memory-output-invalid', '整理结果校验失败');
        const sourceIds = JSON.parse(job.source_ids_json) as string[];
        for (const id of sourceIds) {
          const source = db.prepare('SELECT * FROM memory_sources WHERE source_id=?').get(id);
          if (
            !source ||
            source['bucket_id'] !== job.bucket_id ||
            source['learning_epoch'] !== job.learning_epoch ||
            source['job_id'] !== job.job_id ||
            source['state'] !== 'claimed'
          )
            fail('memory-source-stale', '发布来源不匹配');
        }
        const bucket = readMemoryBucket(db, job.bucket_id),
          base = bucket.entries;
        if (
          JSON.stringify(base.map((e) => ({ entryId: e.entryId, revision: e.revision }))) !==
          job.base_revisions_json
        )
          fail('memory-source-stale', '发布基线已改变');
        const automatic = base.filter((e) => !e.locked),
          ids = [...draft.keepIds, ...draft.replace.map((e) => e.entryId), ...draft.dropIds];
        if (
          new Set(ids).size !== ids.length ||
          ids.length !== automatic.length ||
          ids.some((id) => !automatic.some((e) => e.entryId === id)) ||
          draft.keepIds.length + draft.replace.length + draft.add.length > MEMORY_LIMITS.entries
        )
          fail('memory-output-invalid', '输出必须恰好覆盖未锁定基线，不能伪造条目标识');
        const replacements = new Map(draft.replace.map((e) => [e.entryId, e]));
        const candidates: MemoryEntry[] = [
          ...base.filter((e) => e.locked),
          ...automatic.filter((e) => draft.keepIds.includes(e.entryId)),
          ...automatic.flatMap((e) => {
            const r = replacements.get(e.entryId);
            return r
              ? [{ ...e, text: r.text, classification: r.classification, revision: e.revision + 1 }]
              : [];
          }),
          ...draft.add.map((e, index) => ({
            ...e,
            entryId: randomUUID(),
            revision: 1,
            locked: false,
            position: base.length + index,
            updatedAt: Date.now(),
          })),
        ];
        const selected: MemoryEntry[] = [];
        let characters = 0,
          omitted = 0;
        for (const entry of candidates) {
          const size = [...entry.text].length;
          if (
            characters + size > MEMORY_LIMITS.characters[bucket.kind] ||
            selected.length >= MEMORY_LIMITS.entries
          ) {
            if (entry.locked) fail('memory-capacity-exceeded', '人工记忆超出容量');
            omitted++;
            continue;
          }
          selected.push(entry);
          characters += size;
        }
        const changed =
          selected.length > 0 &&
          (selected.length !== base.length ||
            selected.some(
              (e) =>
                !base.some(
                  (old) =>
                    old.entryId === e.entryId &&
                    old.text === e.text &&
                    old.classification === e.classification,
                ),
            ));
        if (changed) {
          for (const old of base)
            if (!selected.some((e) => e.entryId === old.entryId))
              db.prepare(
                "UPDATE memory_entries SET state='deleted',updated_at=? WHERE entry_id=?",
              ).run(Date.now(), old.entryId);
          for (const [position, entry] of selected.entries()) {
            const prior = base.find((e) => e.entryId === entry.entryId);
            if (prior && prior.text === entry.text && prior.classification === entry.classification)
              continue;
            insertMemoryRevision(
              db,
              bucket.bucketId,
              { ...entry, position },
              { jobId: job.job_id },
            );
          }
          db.prepare(
            'UPDATE memory_buckets SET version=version+1,updated_at=? WHERE bucket_id=?',
          ).run(Date.now(), bucket.bucketId);
        }
        db.prepare(
          "UPDATE memory_sources SET state='processed',reason=NULL WHERE job_id=? AND state='claimed'",
        ).run(job.job_id);
        db.prepare('UPDATE memory_jobs SET state=?,error_code=?,updated_at=? WHERE job_id=?').run(
          changed ? 'published' : 'noop',
          omitted ? 'capacity_omitted' : null,
          Date.now(),
          job.job_id,
        );
        touchMemory(db);
      });
    },
  };
}
