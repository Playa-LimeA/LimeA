import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type {
  MemoryBucket,
  MemoryEntry,
  MemorySettings,
  MemoryReceipt,
  MemoryKind,
} from '../../shared/contracts/memory.ts';
import { fail } from './errors.ts';

export const memoryHash = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const memoryBytes = (value: unknown): number =>
  Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value), 'utf8');
export const memoryRows = <T>(db: DatabaseSync, sql: string, ...args: SQLInputValue[]): T[] =>
  db.prepare(sql).all(...args) as unknown as T[];
export const memoryRow = <T>(
  db: DatabaseSync,
  sql: string,
  ...args: SQLInputValue[]
): T | undefined => db.prepare(sql).get(...args) as unknown as T | undefined;
export const touchMemory = (db: DatabaseSync): void => {
  db.prepare(
    'UPDATE memory_settings SET data_revision=data_revision+1,updated_at=? WHERE id=1',
  ).run(Date.now());
};
export const memoryAvailable = (db: DatabaseSync): boolean =>
  Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='memory_settings'").get());
export function readMemorySettings(db: DatabaseSync): MemorySettings {
  const r = db.prepare('SELECT * FROM memory_settings WHERE id=1').get()!;
  return {
    revision: Number(r['revision']),
    dataRevision: Number(r['data_revision']),
    enabled: Boolean(r['enabled']),
    profileEnabled: Boolean(r['profile_enabled']),
    workspaceEnabled: Boolean(r['workspace_enabled']),
    characterEnabled: Boolean(r['character_enabled']),
    pluginsEnabled: Boolean(r['plugins_enabled']),
    modelSelection: r['model_selection_json']
      ? JSON.parse(String(r['model_selection_json']))
      : null,
    modelFingerprint: r['model_fingerprint'] ? String(r['model_fingerprint']) : null,
    rulesVersion: Number(r['rules_version']),
  };
}
export function readMemoryBucket(db: DatabaseSync, bucketId: string): MemoryBucket {
  const row = db.prepare('SELECT * FROM memory_buckets WHERE bucket_id=?').get(bucketId);
  if (!row) fail('memory-source-stale', '记忆范围已不存在');
  const entries = memoryRows<Omit<MemoryEntry, 'locked'> & { locked: number }>(
    db,
    `SELECT e.entry_id AS entryId,e.current_revision AS revision,r.body AS text,r.classification,e.locked,e.position,e.updated_at AS updatedAt
    FROM memory_entries e JOIN memory_entry_revisions r ON r.entry_id=e.entry_id AND r.revision=e.current_revision
    WHERE e.bucket_id=? AND e.state='active' ORDER BY e.position,e.entry_id`,
    bucketId,
  );
  if (entries.some((e) => e.text === null)) fail('memory-source-stale', '当前记忆正文不完整');
  return {
    bucketId,
    kind: String(row['kind']) as MemoryKind,
    scopeKey: String(row['scope_key']),
    enabled: Boolean(row['enabled']),
    epoch: Number(row['learning_epoch']),
    version: Number(row['version']),
    leaseGeneration: Number(row['lease_generation']),
    entries: entries.map((e) => ({ ...e, locked: Boolean(e.locked) })),
  };
}
export function ensureBucket(db: DatabaseSync, kind: MemoryKind, scopeKey: string): MemoryBucket {
  const old = db
    .prepare('SELECT bucket_id FROM memory_buckets WHERE kind=? AND scope_key=?')
    .get(kind, scopeKey);
  if (old) return readMemoryBucket(db, String(old['bucket_id']));
  const bucketId = randomUUID(),
    now = Date.now();
  db.prepare(
    'INSERT INTO memory_buckets(bucket_id,kind,scope_key,created_at,updated_at) VALUES(?,?,?,?,?)',
  ).run(bucketId, kind, scopeKey, now, now);
  return readMemoryBucket(db, bucketId);
}
export function cutoffMemory(db: DatabaseSync, bucketId: string, reason: string): number {
  const skipped = db
    .prepare(
      "UPDATE memory_sources SET state='skipped',reason=? WHERE bucket_id=? AND state IN ('pending','claimed','failed','unknown')",
    )
    .run(reason, bucketId).changes;
  db.prepare(
    "UPDATE memory_jobs SET state='stale',error_code=?,updated_at=? WHERE bucket_id=? AND state NOT IN ('published','noop','stale')",
  ).run(reason, Date.now(), bucketId);
  db.prepare('UPDATE memory_jobs SET request_json=NULL,result_json=NULL WHERE bucket_id=?').run(
    bucketId,
  );
  db.prepare('UPDATE memory_sources SET payload_json=NULL WHERE bucket_id=?').run(bucketId);
  db.prepare(
    'UPDATE memory_buckets SET learning_epoch=learning_epoch+1,version=version+1,lease_generation=lease_generation+1,updated_at=? WHERE bucket_id=?',
  ).run(Date.now(), bucketId);
  return Number(skipped);
}
export function findMutation(
  db: DatabaseSync,
  requestKey: string,
  request: unknown,
): MemoryReceipt | null {
  const row = db
    .prepare('SELECT request_hash,result_json FROM memory_mutations WHERE request_key=?')
    .get(requestKey);
  if (!row) return null;
  if (row['request_hash'] !== memoryHash(request))
    fail('memory-version-conflict', '相同请求编号对应不同参数');
  return JSON.parse(String(row['result_json'])) as MemoryReceipt;
}
export function saveMutation(
  db: DatabaseSync,
  requestKey: string,
  request: unknown,
  operation: string,
  receipt: MemoryReceipt,
  mutationId = randomUUID(),
  target?: { entryId: string; revision: number },
): void {
  const params = (request as { input?: { expectedVersion?: number; expectedRevision?: number } })
    ?.input;
  const expected = params?.expectedVersion ?? params?.expectedRevision ?? null;
  db.prepare(
    `INSERT INTO memory_mutations(mutation_id,request_key,request_hash,bucket_id,operation,expected_version,resulting_version,resulting_epoch,target_entry_id,expected_entry_revision,result_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    mutationId,
    requestKey,
    memoryHash(request),
    receipt.bucketId ?? null,
    operation,
    expected,
    receipt.version,
    receipt.epoch ?? null,
    target?.entryId ?? receipt.entryId ?? null,
    target?.revision ?? null,
    JSON.stringify(receipt),
    Date.now(),
  );
  touchMemory(db);
}
export function insertMemoryRevision(
  db: DatabaseSync,
  bucketId: string,
  entry: MemoryEntry,
  origin: { jobId?: string; mutationId?: string },
): void {
  const now = Date.now();
  db.prepare(
    `INSERT INTO memory_entries(entry_id,bucket_id,current_revision,state,locked,position,created_at,updated_at) VALUES(?,?,?,'active',?,?,?,?) ON CONFLICT(entry_id) DO UPDATE SET current_revision=excluded.current_revision,state='active',locked=excluded.locked,position=excluded.position,updated_at=excluded.updated_at`,
  ).run(entry.entryId, bucketId, entry.revision, Number(entry.locked), entry.position, now, now);
  db.prepare(
    'INSERT INTO memory_entry_revisions(bucket_id,entry_id,revision,body,body_hash,classification,origin_job_id,origin_mutation_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
  ).run(
    bucketId,
    entry.entryId,
    entry.revision,
    entry.text,
    memoryHash(entry.text),
    entry.classification,
    origin.jobId ?? null,
    origin.mutationId ?? null,
    now,
  );
}
