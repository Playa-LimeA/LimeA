import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { SyncMemoryStore } from '../../application/ports/memory-store.ts';
import type { MemoryProvenanceNode, MemoryUsageDay } from '../../shared/contracts/memory.ts';
import { memoryRows, readMemoryBucket, readMemorySettings } from './memory-common.ts';
import { readMemoryJob } from './memory-jobs.ts';
import { requireMemoryRevision } from './memory-management.ts';
import { fail } from './errors.ts';

const exportTables = [
  'memory_settings',
  'memory_buckets',
  'memory_entries',
  'memory_entry_revisions',
  'memory_sources',
  'memory_jobs',
  'memory_attempts',
  'memory_mutations',
  'memory_quota_days',
] as const;
export function createMemoryReaders(
  db: DatabaseSync,
): Pick<SyncMemoryStore, 'getMemoryOverview' | 'getMemoryProvenance' | 'exportMemoryPage'> {
  return {
    getMemoryOverview(raw) {
      const input = z
        .object({ cursor: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional() })
        .strict()
        .parse(raw ?? {});
      const offset = input.cursor ?? 0;
      const buckets = db
        .prepare('SELECT bucket_id FROM memory_buckets ORDER BY kind,scope_key LIMIT 101 OFFSET ?')
        .all(offset);
      const jobs = db
        .prepare(
          'SELECT job_id FROM memory_jobs ORDER BY created_at DESC,job_id DESC LIMIT 101 OFFSET ?',
        )
        .all(offset);
      return {
        nextCursor: buckets.length > 100 || jobs.length > 100 ? offset + 100 : null,
        settings: readMemorySettings(db),
        buckets: buckets.slice(0, 100).map((r) => readMemoryBucket(db, String(r['bucket_id']))),
        jobs: jobs.slice(0, 100).map((r) => readMemoryJob(db, String(r['job_id']), false)),
        usage: memoryRows<MemoryUsageDay>(
          db,
          'SELECT day,reserved_calls AS reservedCalls,charged_units AS chargedUnits,known_tokens AS knownTokens,unknown_attempts AS unknownAttempts FROM memory_quota_days ORDER BY day DESC LIMIT 90',
        ),
        skipped: memoryRows<{ reason: string; count: number }>(
          db,
          "SELECT coalesce(reason,'unknown') AS reason,count(*) AS count FROM memory_sources WHERE state='skipped' GROUP BY reason",
        ),
      };
    },
    getMemoryProvenance(raw) {
      const input = z
        .object({
          bucketId: z.string().min(1).max(128),
          entryId: z.string().min(1).max(128),
          revision: z.number().int().positive(),
          cursor: z.number().int().nonnegative().optional(),
        })
        .strict()
        .parse(raw);
      requireMemoryRevision(db, input.entryId, input.revision, input.bucketId);
      const items = memoryRows<{
        kind: MemoryProvenanceNode['type'];
        id: string;
        revision: number;
      }>(
        db,
        `WITH RECURSIVE edges(pk,pi,pr,ck,ci,cr) AS (
        SELECT 'revision',entry_id,revision,CASE WHEN origin_job_id IS NULL THEN 'manual' ELSE 'job' END,coalesce(origin_job_id,origin_mutation_id),0 FROM memory_entry_revisions WHERE bucket_id=?
        UNION ALL SELECT 'job',j.job_id,0,'revision',json_extract(p.value,'$.entryId'),json_extract(p.value,'$.revision') FROM memory_jobs j,json_each(j.base_revisions_json) p WHERE j.bucket_id=?
        UNION ALL SELECT 'job',j.job_id,0,'source',p.value,0 FROM memory_jobs j,json_each(j.source_ids_json) p WHERE j.bucket_id=?
        UNION ALL SELECT 'manual',m.mutation_id,0,'revision',m.target_entry_id,m.expected_entry_revision FROM memory_mutations m JOIN memory_entry_revisions r ON r.bucket_id=m.bucket_id AND r.entry_id=m.target_entry_id AND r.revision=m.expected_entry_revision WHERE m.bucket_id=?
      ),walk(kind,id,revision) AS (SELECT 'revision',?,? UNION SELECT ck,ci,cr FROM edges JOIN walk ON pk=kind AND pi=id AND pr=revision)
      SELECT kind,id,revision FROM walk ORDER BY kind,id,revision LIMIT 101 OFFSET ?`,
        input.bucketId,
        input.bucketId,
        input.bucketId,
        input.bucketId,
        input.entryId,
        input.revision,
        input.cursor ?? 0,
      );
      const nodes: MemoryProvenanceNode[] = items.slice(0, 100).map((ref) => {
        let data: Record<string, unknown> = {};
        if (ref.kind === 'revision')
          data =
            db
              .prepare(
                'SELECT entry_id,revision,body_hash,classification,origin_job_id,origin_mutation_id,created_at,redacted_at FROM memory_entry_revisions WHERE bucket_id=? AND entry_id=? AND revision=?',
              )
              .get(input.bucketId, ref.id, ref.revision) ?? {};
        if (ref.kind === 'job')
          data =
            db
              .prepare(
                'SELECT job_id,source_ids_json,base_revisions_json,created_at FROM memory_jobs WHERE bucket_id=? AND job_id=?',
              )
              .get(input.bucketId, ref.id) ?? {};
        if (ref.kind === 'manual')
          data =
            db
              .prepare(
                "SELECT mutation_id,operation,created_at,target_entry_id,expected_entry_revision,'history' AS prior_revision_relation FROM memory_mutations WHERE bucket_id=? AND mutation_id=?",
              )
              .get(input.bucketId, ref.id) ?? {};
        if (ref.kind === 'source')
          data =
            db
              .prepare(
                'SELECT source_id,run_id,input_message_id,output_message_id,locator_json,completed_at,(SELECT session_id FROM messages WHERE message_id=memory_sources.input_message_id) AS session_id,EXISTS(SELECT 1 FROM messages WHERE message_id=memory_sources.input_message_id) AS original_available FROM memory_sources WHERE bucket_id=? AND source_id=?',
              )
              .get(input.bucketId, ref.id) ?? {};
        return { key: `${ref.kind}:${ref.id}:${ref.revision}`, type: ref.kind, data };
      });
      return { nodes, nextCursor: items.length > 100 ? (input.cursor ?? 0) + 100 : null };
    },
    exportMemoryPage(raw) {
      const input = z
        .object({
          dataRevision: z.number().int().nonnegative(),
          cursor: z
            .object({
              table: z.number().int().min(0).max(8),
              after: z.number().int().nonnegative(),
            })
            .strict()
            .optional(),
        })
        .strict()
        .parse(raw);
      const settings = readMemorySettings(db);
      if (settings.dataRevision !== input.dataRevision)
        fail('memory-version-conflict', '记忆在导出期间发生变化，请重新导出');
      const tableIndex = input.cursor?.table ?? 0,
        table = exportTables[tableIndex]!;
      // Table names come only from the fixed allowlist above, never from caller text.
      const records = db
        .prepare(
          `SELECT rowid AS export_row,* FROM ${table} WHERE rowid>? ORDER BY rowid LIMIT 101`,
        )
        .all(input.cursor?.after ?? 0);
      const rows = records.slice(0, 100).map((record) => {
        const clean: Record<string, unknown> = { ...record };
        delete clean['export_row'];
        for (const key of ['payload_json', 'request_json', 'result_json']) delete clean[key];
        if (
          table === 'memory_entry_revisions' &&
          !db
            .prepare(
              "SELECT 1 FROM memory_entries WHERE entry_id=? AND current_revision=? AND state='active'",
            )
            .get(record['entry_id']!, record['revision']!)
        )
          delete clean['body'];
        return { table, record: clean };
      });
      const cursor =
        records.length > 100
          ? { table: tableIndex, after: Number(records[99]!['export_row']) }
          : tableIndex + 1 < exportTables.length
            ? { table: tableIndex + 1, after: 0 }
            : null;
      return { dataRevision: settings.dataRevision, rows, cursor };
    },
  };
}
