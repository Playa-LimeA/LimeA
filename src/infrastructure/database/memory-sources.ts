import { randomUUID } from 'node:crypto';
import { isTeamDirectSession } from '../../shared/contracts/team-direct.ts';
import { modelMessagePredicate } from './conversation-command-messages.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import type { DatabaseSync } from 'node:sqlite';
import {
  MEMORY_LIMITS,
  type MemoryKind,
  type MemorySourceRecord,
} from '../../shared/contracts/memory.ts';
import {
  ensureBucket,
  memoryAvailable,
  memoryBytes,
  memoryHash,
  memoryRows,
  readMemorySettings,
  touchMemory,
} from './memory-common.ts';

export function memoryRunKinds(
  db: DatabaseSync,
  runId: string,
  capturePendingBody = false,
): { kind: MemoryKind; key: string }[] {
  const run = db
    .prepare(
      'SELECT r.*,o.origin,c.snapshot FROM runs r LEFT JOIN run_origins o ON o.run_id=r.run_id LEFT JOIN run_characters c ON c.run_id=r.run_id WHERE r.run_id=?',
    )
    .get(runId);
  if (
    !run ||
    (run['origin'] !== null && run['origin'] !== 'plugin') ||
    run['source'] !== 'user' ||
    isTeamDirectSession(String(run['session_id']))
  )
    return [];
  if (
    !db
      .prepare(`SELECT 1 FROM messages WHERE message_id=? AND ${modelMessagePredicate(db)}`)
      .get(run['input_message_id']!)
  ) {
    // Freeze the admitted body's learning epoch before compaction; never enroll
    // an older submission into a new epoch created by a later manual edit.
    if (
      !capturePendingBody ||
      !db
        .prepare(
          "SELECT 1 FROM conversation_command_messages c JOIN messages m ON m.message_id=c.message_id WHERE c.message_id=? AND c.command='compact' AND m.content<>''",
        )
        .get(run['input_message_id']!)
    )
      return [];
  }
  if (
    db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='side_chats'").get() &&
    db.prepare('SELECT 1 FROM side_chats WHERE side_session_id=?').get(run['session_id']!)
  )
    return [];
  const result: { kind: MemoryKind; key: string }[] = [{ kind: 'profile', key: 'global' }];
  if (run['conversation_mode'] === 'work' && run['workspace_id'])
    result.push({ kind: 'workspace', key: String(run['workspace_id']) });
  const character = run['snapshot']
    ? (JSON.parse(String(run['snapshot'])) as { characterId?: string })
    : null;
  if (character?.characterId && character.characterId !== BLANK_CHARACTER_ID)
    result.push({ kind: 'character', key: character.characterId });
  return result;
}
/**
 * 调用方必须在创建运行的同一数据库事务内调用，使运行与记忆准入快照一起提交或回滚。
 * 本函数不自行开启事务；当前由 repositories.beginRun 管理事务边界。
 */
export function captureMemoryRunScopes(db: DatabaseSync, runId: string): void {
  if (!memoryAvailable(db)) return;
  const settings = readMemorySettings(db);
  if (!settings.enabled) return;
  for (const scope of memoryRunKinds(db, runId, true)) {
    if (!settings[`${scope.kind}Enabled`]) continue;
    const bucket = ensureBucket(db, scope.kind, scope.key);
    if (!bucket.enabled) continue;
    db.prepare(
      'INSERT INTO memory_run_scopes(run_id,bucket_id,learning_epoch,settings_revision,rules_version,admitted_at) VALUES(?,?,?,?,?,?)',
    ).run(
      runId,
      bucket.bucketId,
      bucket.epoch,
      settings.revision,
      settings.rulesVersion,
      Date.now(),
    );
  }
  touchMemory(db);
}
/**
 * 调用方必须在持久化运行成功终态及最终输出的同一数据库事务内调用，使来源登记原子提交。
 * 本函数不自行开启事务；当前由 repositories.finishRun 管理事务边界。
 */
export function registerCompletedMemorySources(db: DatabaseSync, runId: string): void {
  if (!memoryAvailable(db)) return;
  const run = db
    .prepare(
      `SELECT r.*,m.revision FROM runs r JOIN messages m ON m.message_id=r.output_message_id WHERE r.run_id=? AND r.status='completed' AND ${modelMessagePredicate(db, 'm')}`,
    )
    .get(runId);
  if (!run) return;
  const scopes = db
    .prepare(
      'SELECT s.*,b.learning_epoch AS current_epoch FROM memory_run_scopes s JOIN memory_buckets b ON b.bucket_id=s.bucket_id WHERE s.run_id=?',
    )
    .all(runId);
  for (const scope of scopes) {
    const pending = db
      .prepare(
        "SELECT count(*) AS total,sum(bucket_id=?) AS own FROM memory_sources WHERE state IN ('pending','claimed','failed','unknown')",
      )
      .get(scope['bucket_id']!)!;
    const reason =
      scope['learning_epoch'] !== scope['current_epoch']
        ? 'manual_cutoff'
        : Number(pending['total']) >= MEMORY_LIMITS.pendingTotal ||
            Number(pending['own']) >= MEMORY_LIMITS.pendingPerBucket
          ? 'queue_full'
          : null;
    db.prepare(
      `INSERT OR IGNORE INTO memory_sources(source_id,run_id,bucket_id,learning_epoch,settings_revision,rules_version,input_message_id,output_message_id,output_revision,completed_at,state,reason,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      randomUUID(),
      runId,
      scope['bucket_id']!,
      scope['learning_epoch']!,
      scope['settings_revision']!,
      scope['rules_version']!,
      run['input_message_id']!,
      run['output_message_id']!,
      run['revision']!,
      run['finished_at']!,
      reason ? 'skipped' : 'pending',
      reason,
      Date.now(),
    );
  }
  if (scopes.length) touchMemory(db);
}
export function materializeMemorySource(
  db: DatabaseSync,
  sourceId: string,
): MemorySourceRecord | null {
  const source = db.prepare('SELECT * FROM memory_sources WHERE source_id=?').get(sourceId)!;
  if (
    Number(
      db
        .prepare(
          `SELECT count(*) n FROM messages WHERE message_id IN (?,?) AND ${modelMessagePredicate(db)}`,
        )
        .get(source['input_message_id']!, source['output_message_id']!)!.n,
    ) !== 2
  ) {
    db.prepare(
      "UPDATE memory_sources SET state='skipped',reason='command-not-dispatched' WHERE source_id=?",
    ).run(sourceId);
    return null;
  }
  if (source['payload_json'])
    return JSON.parse(String(source['payload_json'])) as MemorySourceRecord;
  const omit = (reason: string): null => {
    db.prepare("UPDATE memory_sources SET state='skipped',reason=? WHERE source_id=?").run(
      reason,
      sourceId,
    );
    return null;
  };
  if (source['payload_hash']) return omit('source_cache_expired');
  if (
    db
      .prepare("SELECT 1 FROM tool_executions WHERE run_id=? AND name='ContextArchive' LIMIT 1")
      .get(source['run_id']!)
  )
    return omit('private_archive_used');
  const scope = db
    .prepare(
      'SELECT b.kind,r.conversation_mode FROM memory_buckets b JOIN runs r ON r.run_id=? WHERE b.bucket_id=?',
    )
    .get(source['run_id']!, source['bucket_id']!);
  if (!scope) return omit('source_missing');
  // Technical work is never an input to a character's cross-workspace memory.
  // A role can learn interaction cues from ordinary Chat/Learn turns instead.
  if (scope['kind'] === 'character' && scope['conversation_mode'] === 'work')
    return omit('scope_filtered');
  const output = db
    .prepare('SELECT revision,status FROM messages WHERE message_id=?')
    .get(source['output_message_id']!);
  if (
    !output ||
    output['status'] !== 'complete' ||
    output['revision'] !== source['output_revision']
  )
    return omit('source_missing');
  const count = db
    .prepare(
      'SELECT count(*) AS count FROM (SELECT part_id FROM message_parts WHERE message_id IN (?,?) LIMIT 1001)',
    )
    .get(source['input_message_id']!, source['output_message_id']!)!;
  const bytes = db
    .prepare(
      'SELECT sum(length(CAST(content AS BLOB))) AS bytes,count(*) AS count FROM messages WHERE message_id IN (?,?)',
    )
    .get(source['input_message_id']!, source['output_message_id']!)!;
  if (Number(bytes['count']) !== 2) return omit('source_missing');
  if (
    Number(count['count']) > MEMORY_LIMITS.sourceParts ||
    Number(bytes['bytes']) > MEMORY_LIMITS.sourceBytes
  )
    return omit('source_too_large');
  const records: MemorySourceRecord['records'] = memoryRows<{
    messageId: string;
    role: string;
    text: string;
  }>(
    db,
    'SELECT message_id AS messageId,role,content AS text FROM messages WHERE message_id IN (?,?) ORDER BY sequence',
    source['input_message_id']!,
    source['output_message_id']!,
  ).map((r) => ({
    category: r.role === 'user' ? 'user' : 'assistant',
    messageId: r.messageId,
    text: r.text,
  }));
  const tools = memoryRows<{ partId: string; name: string; status: string }>(
    db,
    'SELECT part_id AS partId,name,status FROM tool_executions WHERE run_id=? LIMIT 1001',
    source['run_id']!,
  );
  if (scope['kind'] !== 'workspace') {
    // User preferences and character familiarity cannot be established by assistant
    // claims, tool results or recovered archives. Supply only the user's own text.
    records.splice(0, records.length, ...records.filter((r) => r.category === 'user'));
    if (
      scope['kind'] === 'character' &&
      (tools.length ||
        records.some((r) =>
          /```|[A-Za-z]:[\\/]|(?:^|\s)\/(?:Users|home|tmp|workspace|mnt)\/|context[_-]?archive|archive[_-]?id/i.test(
            r.text,
          ),
        ))
    )
      return omit('scope_filtered');
  }
  if (tools.length > MEMORY_LIMITS.sourceParts) return omit('source_too_large');
  for (const tool of scope['kind'] === 'workspace' ? tools : [])
    records.push({
      category: 'tool',
      messageId: String(source['output_message_id']),
      partId: tool.partId,
      text: JSON.stringify({ name: tool.name, status: tool.status }),
    });
  const payload = { sourceId, runId: String(source['run_id']), records };
  if (memoryBytes(payload) > MEMORY_LIMITS.sourceBytes) return omit('source_too_large');
  const locator = {
    runId: source['run_id'],
    records: records.map(({ text: _text, ...item }) => item),
  };
  db.prepare(
    'UPDATE memory_sources SET payload_json=?,locator_json=?,payload_bytes=?,payload_hash=? WHERE source_id=?',
  ).run(
    JSON.stringify(payload),
    JSON.stringify(locator),
    memoryBytes(payload),
    memoryHash(payload),
    sourceId,
  );
  return payload;
}
