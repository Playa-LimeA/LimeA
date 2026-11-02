import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { structuredPatch } from 'diff';
import { z } from 'zod';
import type {
  FileChangeRecord,
  FileChangeRewindContext,
  FileChangeState,
  FileChangeStore,
} from '../../application/ports/file-change-store.ts';
import type {
  FileChangeCardStatus,
  FileChangeCardFile,
  FileChangeReason,
  FileChangeRewindAction,
  FileChangeRewindItemResult,
  FileChangeRewindStatus,
} from '../../shared/contracts/file-changes.ts';
import {
  fileChangeCardRequestSchema,
  fileChangeCardSchema,
  latestFileChangesRequestSchema,
} from '../../shared/contracts/file-changes.ts';
import { fail } from './errors.ts';
import {
  FILE_CHANGE_DIFF_MAX_BYTES,
  FILE_CHANGE_DIFF_MAX_LINES,
  fileChangeDiffRequestSchema,
  fileChangeDiffSchema,
  type FileChangeDiff,
  type FileChangeDiffHunk,
} from '../../shared/contracts/file-change-diff.ts';

function treeSource(db: DatabaseSync) {
  const enabled = Boolean(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name='subagent_file_changes'").get(),
  );
  return {
    table: enabled ? 'subagent_file_changes' : 'file_change_snapshots',
    session: enabled ? 'owner_session_id' : 'session_id',
    run: enabled ? 'owner_run_id' : 'run_id',
  };
}

/** 单个 blob 上限与写入工具一致，保证恢复内容能再次通过 `files.write`。 */
export const FILE_CHANGE_BLOB_MAX_BYTES = 256 * 1024;
export const FILE_CHANGE_GLOBAL_BUDGET_BYTES = 512 * 1024 * 1024;
export const FILE_CHANGE_SESSION_BUDGET_BYTES = 256 * 1024 * 1024;
/** 每会话元数据软上限，只作兜底清理。 */
export const FILE_CHANGE_METADATA_LIMIT = 2000;

const identifier = z.string().min(1).max(192);
const filePath = z.string().min(1).max(4096);
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const beginSchema = z
  .object({
    sessionId: identifier,
    runId: identifier,
    messageId: identifier,
    executionId: identifier,
    stepId: identifier,
    workspaceRoot: filePath,
    path: filePath,
    absolutePath: filePath,
    existedBefore: z.boolean(),
    beforeContent: z.string().nullable(),
    beforeRevision: sha256.nullable(),
    afterContent: z.string(),
    writeAdded: z.number().int().nonnegative(),
    writeDeleted: z.number().int().nonnegative(),
  })
  .strict();

const SNAPSHOT_COLUMNS =
  'change_id AS changeId, session_id AS sessionId, run_id AS runId, message_id AS messageId, workspace_root AS workspaceRoot, path, absolute_path AS absolutePath, existed_before AS existedBefore, before_sha AS beforeSha, after_sha AS afterSha, before_blob AS beforeBlob, after_blob AS afterBlob, write_added AS writeAdded, write_deleted AS writeDeleted, state, created_at AS createdAt, committed_at AS committedAt';

function digest(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function toRecord(row: Record<string, unknown>): FileChangeRecord {
  return {
    changeId: String(row['changeId']),
    sessionId: String(row['sessionId']),
    runId: String(row['runId']),
    messageId: String(row['messageId']),
    workspaceRoot: String(row['workspaceRoot']),
    path: String(row['path']),
    absolutePath: String(row['absolutePath']),
    existedBefore: Boolean(row['existedBefore']),
    beforeSha: row['beforeSha'] === null ? null : String(row['beforeSha']),
    afterSha: String(row['afterSha']),
    beforeBlob: row['beforeBlob'] === null ? null : String(row['beforeBlob']),
    afterBlob: row['afterBlob'] === null ? null : String(row['afterBlob']),
    writeAdded: Number(row['writeAdded']),
    writeDeleted: Number(row['writeDeleted']),
    state: row['state'] as FileChangeState,
    createdAt: Number(row['createdAt']),
    committedAt: row['committedAt'] === null ? null : Number(row['committedAt']),
  };
}

export function createFileChangeRepositories(
  db: DatabaseSync,
  transact: <T>(action: () => T) => T,
): {
  [K in keyof FileChangeStore]: (
    ...args: Parameters<FileChangeStore[K]>
  ) => Awaited<ReturnType<FileChangeStore[K]>>;
} {
  const get = (changeId: string): FileChangeRecord | null => {
    const row = db
      .prepare(`SELECT ${SNAPSHOT_COLUMNS} FROM file_change_snapshots WHERE change_id = ?`)
      .get(changeId);
    return row ? toRecord(row) : null;
  };
  const reference = (bytes: Buffer, value: string, now: number): void => {
    db.prepare(
      'INSERT INTO file_content_blobs(sha256, content, size_bytes, ref_count, created_at) VALUES(?,?,?,1,?) ON CONFLICT(sha256) DO UPDATE SET ref_count = ref_count + 1',
    ).run(value, bytes, bytes.byteLength, now);
  };
  const release = (value: string | null): void => {
    if (!value) return;
    db.prepare('UPDATE file_content_blobs SET ref_count = ref_count - 1 WHERE sha256 = ?').run(
      value,
    );
  };
  const releaseSnapshotBlobs = (row: Record<string, unknown>): void => {
    release(row['beforeBlob'] === null ? null : String(row['beforeBlob']));
    release(row['afterBlob'] === null ? null : String(row['afterBlob']));
    db.prepare(
      'UPDATE file_change_snapshots SET before_blob = NULL, after_blob = NULL WHERE change_id = ?',
    ).run(String(row['changeId']));
  };
  const usage = (sessionId?: string): number => {
    const row = sessionId
      ? db
          .prepare(
            `SELECT COALESCE(SUM(size_bytes), 0) AS total FROM (
               SELECT DISTINCT b.sha256, b.size_bytes FROM file_content_blobs b
               JOIN file_change_snapshots s ON s.session_id = ?
               WHERE s.before_blob = b.sha256 OR s.after_blob = b.sha256
               UNION
               SELECT DISTINCT b.sha256, b.size_bytes FROM file_content_blobs b
               JOIN file_change_rewind_items i ON i.session_id = ?
               WHERE i.journal_blob = b.sha256
             )`,
          )
          .get(sessionId, sessionId)
      : db
          .prepare(
            'SELECT COALESCE(SUM(size_bytes), 0) AS total FROM file_content_blobs WHERE ref_count > 0',
          )
          .get();
    return Number(row!['total']);
  };
  /** 驱逐最老快照的 blob 引用，真正释放预算；没有可驱逐项时返回 false。 */
  const evictOldest = (sessionId?: string): boolean => {
    const row = db
      .prepare(
        `SELECT change_id AS changeId, before_blob AS beforeBlob, after_blob AS afterBlob
         FROM file_change_snapshots
         WHERE ${sessionId ? 'session_id = ? AND' : ''} (before_blob IS NOT NULL OR after_blob IS NOT NULL)
         ORDER BY created_at, change_id LIMIT 1`,
      )
      .get(...(sessionId ? [sessionId] : []));
    if (!row) return false;
    releaseSnapshotBlobs(row);
    return true;
  };
  const settle = (changeId: string, state: Exclude<FileChangeState, 'intent'>): void => {
    db.prepare(
      "UPDATE file_change_snapshots SET state = ?, committed_at = ? WHERE change_id = ? AND state = 'intent'",
    ).run(state, state === 'committed' ? Date.now() : null, changeId);
  };
  return {
    beginFileChange(value) {
      const input = beginSchema.parse(value);
      const afterBytes = Buffer.from(input.afterContent, 'utf8');
      const afterSha = digest(afterBytes);
      return transact(() => {
        const existing = db
          .prepare(
            'SELECT change_id AS changeId, after_sha AS afterSha FROM file_change_snapshots WHERE execution_id = ? AND absolute_path = ?',
          )
          .get(input.executionId, input.absolutePath);
        if (existing) {
          // 同一执行同一路径只允许一份内容；内容变了说明工具重复调用不一致，不能复用旧行。
          if (String(existing['afterSha']) !== afterSha)
            fail(
              'file-change-duplicate-execution',
              `同一次工具调用的写入内容不一致：${input.executionId}`,
            );
          const record = get(String(existing['changeId']))!;
          return { changeId: record.changeId, recordable: isRecordable(record) };
        }
        const beforeBytes =
          input.beforeContent === null ? null : Buffer.from(input.beforeContent, 'utf8');
        const beforeSha = beforeBytes === null ? null : digest(beforeBytes);
        // 改动前内容超限、或无法按字节还原时不存 blob，该文件因此不可撤销。
        const beforeBlob =
          beforeBytes &&
          beforeSha &&
          beforeBytes.byteLength <= FILE_CHANGE_BLOB_MAX_BYTES &&
          input.beforeRevision === beforeSha
            ? beforeSha
            : null;
        const afterBlob = afterBytes.byteLength <= FILE_CHANGE_BLOB_MAX_BYTES ? afterSha : null;
        const now = Date.now();
        if (beforeBlob && beforeBytes) reference(beforeBytes, beforeBlob, now);
        if (afterBlob) reference(afterBytes, afterBlob, now);
        const changeId = randomUUID();
        try {
          db.prepare(
            `INSERT INTO file_change_snapshots(change_id, session_id, run_id, message_id, execution_id, workspace_root, path, absolute_path, existed_before, before_sha, after_sha, before_blob, after_blob, write_added, write_deleted, state, created_at)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'intent',?)`,
          ).run(
            changeId,
            input.sessionId,
            input.runId,
            input.messageId,
            input.executionId,
            input.workspaceRoot,
            input.path,
            input.absolutePath,
            input.existedBefore ? 1 : 0,
            beforeSha,
            afterSha,
            beforeBlob,
            afterBlob,
            input.writeAdded,
            input.writeDeleted,
            now,
          );
        } catch (error) {
          fail('file-change-record-failed', error instanceof Error ? error.message : String(error));
        }
        while (usage(input.sessionId) > FILE_CHANGE_SESSION_BUDGET_BYTES) {
          if (!evictOldest(input.sessionId)) break;
        }
        while (usage() > FILE_CHANGE_GLOBAL_BUDGET_BYTES) {
          if (!evictOldest()) break;
        }
        return { changeId, recordable: isRecordable(get(changeId)!) };
      });
    },
    abandonFileChange(changeId) {
      return transact(() => settle(identifier.parse(changeId), 'abandoned'));
    },
    settleFileChange(value) {
      const input = z
        .object({
          changeId: identifier,
          state: z.enum(['committed', 'abandoned', 'unknown']),
        })
        .strict()
        .parse(value);
      return transact(() => settle(input.changeId, input.state));
    },
    getFileChange(changeId) {
      return get(identifier.parse(changeId));
    },
    listFileChangeIntents(value) {
      const input = z
        .object({ limit: z.number().int().min(1).max(1000) })
        .strict()
        .parse(value);
      return db
        .prepare(
          `SELECT ${SNAPSHOT_COLUMNS} FROM file_change_snapshots WHERE state = 'intent' ORDER BY created_at, change_id LIMIT ?`,
        )
        .all(input.limit)
        .map(toRecord);
    },
    queryFileChangeCard(value) {
      return buildFileChangeCard(db, fileChangeCardRequestSchema.parse(value));
    },
    queryLatestFileChangeCard(value) {
      const { sessionId } = latestFileChangesRequestSchema.parse(value);
      // 按持久消息序号比较轮次，避免同毫秒或系统时钟调整导致顺序不稳定。
      const tree = treeSource(db);
      const candidates = db.prepare(
        `SELECT r.run_id AS runId FROM runs r
         JOIN messages m ON m.message_id = r.input_message_id AND m.session_id = r.session_id
         WHERE r.session_id = ? AND EXISTS (
           SELECT 1 FROM ${tree.table} s
           WHERE s.${tree.run} = r.run_id AND s.${tree.session} = r.session_id AND s.state <> 'abandoned'
         ) ORDER BY m.sequence DESC`,
      );
      for (const row of candidates.iterate(sessionId)) {
        const card = buildFileChangeCard(db, {
          sessionId,
          runId: String(row['runId']),
          offset: 0,
          limit: 500,
        });
        // 整轮改完又改回原内容时，和消息卡片保持一致，继续找上一轮。
        if (card.total > 0) return card;
      }
      return null;
    },
    queryFileChangeDiff(value) {
      return buildFileChangeDiff(db, fileChangeDiffRequestSchema.parse(value));
    },
    listFileChangeRunIntents(value) {
      const input = z
        .object({
          sessionId: identifier,
          runId: identifier,
          limit: z.number().int().min(1).max(1000),
        })
        .strict()
        .parse(value);
      const tree = treeSource(db);
      return db
        .prepare(
          `SELECT ${SNAPSHOT_COLUMNS} FROM ${tree.table}
           WHERE ${tree.session} = ? AND ${tree.run} = ? AND state = 'intent'
           ORDER BY created_at, change_id LIMIT ?`,
        )
        .all(input.sessionId, input.runId, input.limit)
        .map(toRecord);
    },
    loadFileChangeRewindContext(value) {
      const tree = treeSource(db);
      const input = z.object({ sessionId: identifier, runId: identifier }).strict().parse(value);
      const run = db
        .prepare('SELECT status FROM runs WHERE run_id = ? AND session_id = ?')
        .get(input.runId, input.sessionId);
      const running = db
        .prepare("SELECT 1 FROM runs WHERE session_id = ? AND status = 'running' LIMIT 1")
        .get(input.sessionId);
      const latest = db
        .prepare(
          `SELECT ${tree.run} AS runId FROM ${tree.table}
           WHERE ${tree.session} = ? AND state = 'committed'
           ORDER BY created_at DESC, change_id DESC LIMIT 1`,
        )
        .get(input.sessionId);
      const rewind = db
        .prepare(
          `SELECT rewind_id AS rewindId, status FROM file_change_rewinds
           WHERE session_id = ? AND run_id = ? AND status IN ('pending','applied','unknown')
           LIMIT 1`,
        )
        .get(input.sessionId, input.runId);
      const sessionPending = db
        .prepare(
          "SELECT 1 FROM file_change_rewinds WHERE session_id = ? AND status = 'pending' LIMIT 1",
        )
        .get(input.sessionId);
      const changes = db
        .prepare(
          `SELECT ${SNAPSHOT_COLUMNS} FROM ${tree.table}
           WHERE ${tree.session} = ? AND ${tree.run} = ? AND state <> 'abandoned'
           ORDER BY created_at, change_id`,
        )
        .all(input.sessionId, input.runId)
        .map(toRecord);
      return {
        runStatus: run ? (String(run['status']) as FileChangeRewindContext['runStatus']) : null,
        hasRunningRun: Boolean(running),
        latestRunId: latest ? String(latest['runId']) : null,
        activeRewind: rewind
          ? {
              rewindId: String(rewind['rewindId']),
              status: String(rewind['status']) as 'pending' | 'applied' | 'unknown',
            }
          : null,
        hasPendingRewind: Boolean(sessionPending),
        changes,
      };
    },
    beginFileChangeRewind(value) {
      const input = z
        .object({
          rewindId: identifier,
          sessionId: identifier,
          runId: identifier,
          plan: z
            .array(
              z
                .object({
                  changeId: identifier,
                  action: z.enum(['restore', 'delete']),
                  expectedSha: sha256,
                })
                .strict(),
            )
            .min(1)
            .max(2000),
        })
        .strict()
        .parse(value);
      const planJson = JSON.stringify({ version: 1, files: input.plan });
      if (Buffer.byteLength(planJson, 'utf8') > 65536)
        fail('file-change-rewind-plan-too-large', '撤销计划超过 64 KiB');
      return transact(() => {
        const existing = db
          .prepare('SELECT 1 FROM file_change_rewinds WHERE rewind_id = ?')
          .get(input.rewindId);
        if (existing) return false;
        try {
          db.prepare(
            `INSERT INTO file_change_rewinds(rewind_id, session_id, run_id, status, reason, plan_json, created_at)
             VALUES(?,?,?,'pending',NULL,?,?)`,
          ).run(input.rewindId, input.sessionId, input.runId, planJson, Date.now());
        } catch (error) {
          // 同会话已有 pending 或该 run 已有活动撤销时，不允许再插一份计划。
          fail(
            'file-change-rewind-conflict',
            error instanceof Error ? error.message : String(error),
          );
        }
        for (const item of input.plan) {
          try {
            db.prepare(
              `INSERT INTO file_change_rewind_items(rewind_id, session_id, change_id, action, expected_sha, result)
               VALUES(?,?,?,?,?,'pending')`,
            ).run(input.rewindId, input.sessionId, item.changeId, item.action, item.expectedSha);
          } catch (error) {
            fail(
              'file-change-rewind-conflict',
              error instanceof Error ? error.message : String(error),
            );
          }
        }
        return true;
      });
    },
    recordFileChangeRewindJournal(value) {
      const input = z
        .object({ rewindId: identifier, changeId: identifier, content: z.string() })
        .strict()
        .parse(value);
      return transact(() => {
        const bytes = Buffer.from(input.content, 'utf8');
        if (bytes.byteLength > FILE_CHANGE_BLOB_MAX_BYTES)
          fail('file-change-journal-too-large', `撤销日志超过 ${FILE_CHANGE_BLOB_MAX_BYTES} 字节`);
        const item = db
          .prepare(
            'SELECT journal_blob AS journalBlob, result FROM file_change_rewind_items WHERE rewind_id = ? AND change_id = ?',
          )
          .get(input.rewindId, input.changeId);
        if (!item) fail('file-change-rewind-item-missing', `${input.rewindId}/${input.changeId}`);
        // 已经落定的条目一律拒绝改写，避免补偿依据被悄悄替换。
        if (item['result'] !== 'pending')
          fail('file-change-rewind-item-settled', `${input.rewindId}/${input.changeId}`);
        // 已经写过日志就不再重复占用 blob 引用。
        if (item['journalBlob'] !== null) return;
        const sha = digest(bytes);
        reference(bytes, sha, Date.now());
        db.prepare(
          'UPDATE file_change_rewind_items SET journal_sha = ?, journal_blob = ? WHERE rewind_id = ? AND change_id = ?',
        ).run(sha, sha, input.rewindId, input.changeId);
      });
    },
    settleFileChangeRewindItem(value) {
      const input = z
        .object({
          rewindId: identifier,
          changeId: identifier,
          result: z.enum(['restored', 'deleted', 'skipped', 'failed', 'unknown']),
        })
        .strict()
        .parse(value);
      // 待执行项直接落定；已成功项只允许收敛为 skipped（补偿回滚）或 unknown（补偿失败）。
      const info = db
        .prepare(
          `UPDATE file_change_rewind_items SET result = ?
         WHERE rewind_id = ? AND change_id = ?
           AND (result = 'pending'
             OR (? IN ('skipped', 'unknown') AND result IN ('restored', 'deleted')))`,
        )
        .run(input.result, input.rewindId, input.changeId, input.result);
      // 0 行表示迁移被状态机拒绝，调用方必须据此判为「没有落定」。
      return Number(info.changes) > 0;
    },
    settleFileChangeRewind(value) {
      const input = z
        .object({
          rewindId: identifier,
          status: z.enum(['applied', 'failed', 'unknown']),
          reason: z.string().max(512).nullable(),
        })
        .strict()
        .parse(value);
      return transact(() => {
        // 只从 pending 收敛；重复调用保持第一次的终态。
        const settled = db
          .prepare(
            `UPDATE file_change_rewinds SET status = ?, reason = ?, finished_at = ?
             WHERE rewind_id = ? AND status = 'pending'`,
          )
          .run(input.status, input.reason, Date.now(), input.rewindId);
        // 撤销已结束且磁盘已回到确定状态时，journal 只用于审计，及时释放 blob 引用。
        if (Number(settled.changes) === 0 || input.status === 'unknown') return;
        const journals = db
          .prepare(
            `SELECT change_id AS changeId, journal_blob AS journalBlob
             FROM file_change_rewind_items WHERE rewind_id = ? AND journal_blob IS NOT NULL`,
          )
          .all(input.rewindId);
        for (const journal of journals) {
          release(String(journal['journalBlob']));
          db.prepare(
            'UPDATE file_change_rewind_items SET journal_blob = NULL WHERE rewind_id = ? AND change_id = ?',
          ).run(input.rewindId, String(journal['changeId']));
        }
        db.prepare('DELETE FROM file_content_blobs WHERE ref_count = 0').run();
      });
    },
    getFileChangeRewind(value) {
      const input = z.object({ rewindId: identifier }).strict().parse(value);
      const row = db
        .prepare(
          `SELECT rewind_id AS rewindId, session_id AS sessionId, run_id AS runId, status, reason,
                  created_at AS createdAt, finished_at AS finishedAt
           FROM file_change_rewinds WHERE rewind_id = ?`,
        )
        .get(input.rewindId);
      if (!row) return null;
      const items = db
        .prepare(
          `SELECT i.change_id AS changeId, i.action, i.expected_sha AS expectedSha,
                  i.journal_sha AS journalSha, i.journal_blob AS journalBlob, i.result,
                  s.path, s.absolute_path AS absolutePath, s.before_sha AS beforeSha, s.after_sha AS afterSha
           FROM file_change_rewind_items i
           JOIN file_change_snapshots s ON s.change_id = i.change_id
           WHERE i.rewind_id = ?
           ORDER BY s.created_at DESC, i.change_id`,
        )
        .all(input.rewindId);
      return {
        rewindId: String(row['rewindId']),
        sessionId: String(row['sessionId']),
        runId: String(row['runId']),
        status: String(row['status']) as FileChangeRewindStatus,
        reason: row['reason'] === null ? null : String(row['reason']),
        createdAt: Number(row['createdAt']),
        finishedAt: row['finishedAt'] === null ? null : Number(row['finishedAt']),
        items: items.map((item) => ({
          changeId: String(item['changeId']),
          path: String(item['path']),
          absolutePath: String(item['absolutePath']),
          action: String(item['action']) as FileChangeRewindAction,
          expectedSha: item['expectedSha'] === null ? null : String(item['expectedSha']),
          beforeSha: item['beforeSha'] === null ? null : String(item['beforeSha']),
          afterSha: String(item['afterSha']),
          journalSha: item['journalSha'] === null ? null : String(item['journalSha']),
          journalBlob: item['journalBlob'] === null ? null : String(item['journalBlob']),
          result: String(item['result']) as FileChangeRewindItemResult,
        })),
      };
    },
    readFileChangeBlob(value) {
      const input = z.object({ sha: sha256 }).strict().parse(value);
      const row = db
        .prepare('SELECT content FROM file_content_blobs WHERE sha256 = ?')
        .get(input.sha);
      return row ? decodeBlob(row['content']) : null;
    },
    maintainFileChanges() {
      return transact(() => {
        let prunedSnapshots = 0;
        const sessions = db
          .prepare(
            'SELECT session_id AS sessionId, count(*) AS total FROM file_change_snapshots GROUP BY session_id HAVING count(*) > ?',
          )
          .all(FILE_CHANGE_METADATA_LIMIT);
        for (const session of sessions) {
          const excess = Number(session['total']) - FILE_CHANGE_METADATA_LIMIT;
          const victims = db
            .prepare(
              `SELECT change_id AS changeId, before_blob AS beforeBlob, after_blob AS afterBlob
               FROM file_change_snapshots s
               WHERE s.session_id = ?
                 AND NOT EXISTS (SELECT 1 FROM file_change_rewind_items i WHERE i.session_id = s.session_id AND i.change_id = s.change_id)
               ORDER BY created_at, change_id LIMIT ?`,
            )
            .all(String(session['sessionId']), excess);
          for (const victim of victims) {
            releaseSnapshotBlobs(victim);
            db.prepare('DELETE FROM file_change_snapshots WHERE change_id = ?').run(
              String(victim['changeId']),
            );
            prunedSnapshots++;
          }
        }
        // 撤销执行中崩溃：置 unknown，不自动重放。
        db.prepare(
          "UPDATE file_change_rewind_items SET result = 'unknown' WHERE result = 'pending'",
        ).run();
        db.prepare(
          "UPDATE file_change_rewinds SET status = 'unknown', finished_at = ? WHERE status = 'pending'",
        ).run(Date.now());
        const removedBlobs = Number(
          db.prepare('DELETE FROM file_content_blobs WHERE ref_count = 0').run().changes,
        );
        return { prunedSnapshots, removedBlobs };
      });
    },
  };
}

function isRecordable(record: FileChangeRecord): boolean {
  if (!record.existedBefore) return true;
  return record.beforeBlob !== null;
}

function decodeBlob(value: unknown): string | null {
  return value instanceof Uint8Array ? new TextDecoder('utf-8').decode(value) : null;
}

/** 净行数变化；复杂差异超时返回 null，卡片因此不显示行数。 */
function lineDelta(before: string, after: string): { added: number; removed: number } | null {
  const patch = structuredPatch('', '', before, after, undefined, undefined, {
    context: 0,
    stripTrailingCr: true,
    timeout: 500,
  });
  if (!patch) return null;
  let added = 0;
  let removed = 0;
  for (const hunk of patch.hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith('+')) added++;
      else if (line.startsWith('-')) removed++;
    }
  }
  return { added, removed };
}

interface CardRow {
  sourceTask: string | null;
  changeId: string;
  path: string;
  absolutePath: string;
  existedBefore: boolean;
  beforeSha: string | null;
  afterSha: string;
  beforeBlob: string | null;
  afterBlob: string | null;
  state: FileChangeState;
}

const CARD_COLUMNS =
  'change_id AS changeId, path, absolute_path AS absolutePath, existed_before AS existedBefore, before_sha AS beforeSha, after_sha AS afterSha, before_blob AS beforeBlob, after_blob AS afterBlob, state';

function loadFileChangeGroups(
  db: DatabaseSync,
  input: { sessionId: string; runId: string },
): Map<string, CardRow[]> {
  const tree = treeSource(db);
  const rows = db
    .prepare(
      `SELECT ${CARD_COLUMNS},${tree.table === 'subagent_file_changes' ? '(SELECT title FROM subagent_tasks WHERE child_run_id=subagent_file_changes.run_id)' : 'NULL'} AS sourceTask FROM ${tree.table}
       WHERE ${tree.run} = ? AND ${tree.session} = ? AND state <> 'abandoned'
       ORDER BY created_at, change_id`,
    )
    .all(input.runId, input.sessionId) as unknown as Array<
    Omit<CardRow, 'existedBefore'> & { existedBefore: number }
  >;
  const normalized: CardRow[] = rows.map((row) => ({
    ...row,
    existedBefore: row.existedBefore !== 0,
  }));

  // 同一路径可能被一轮里多次写入，只留一条；Windows 路径不区分大小写。
  const groups = new Map<string, CardRow[]>();
  for (const row of normalized) {
    const key = process.platform === 'win32' ? row.absolutePath.toLowerCase() : row.absolutePath;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

function createBlobReader(db: DatabaseSync): (sha: string | null) => string | null {
  const blobs = new Map<string, string | null>();
  return (sha: string | null): string | null => {
    if (!sha) return null;
    if (blobs.has(sha)) return blobs.get(sha)!;
    const row = db.prepare('SELECT content FROM file_content_blobs WHERE sha256 = ?').get(sha);
    const value = row ? decodeBlob(row['content']) : null;
    blobs.set(sha, value);
    return value;
  };
}

function buildFileChangeCard(
  db: DatabaseSync,
  input: { sessionId: string; runId: string; offset: number; limit: number },
) {
  const groups = loadFileChangeGroups(db, input);
  const content = createBlobReader(db);

  const files: FileChangeCardFile[] = [];
  for (const group of groups.values()) {
    const first = group[0]!;
    const last = group[group.length - 1]!;
    const pendingState = group.some((row) => row.state !== 'committed');
    const unchanged =
      first.existedBefore && first.beforeSha !== null && first.beforeSha === last.afterSha;
    // 非 committed 的快照必须列出，否则卡片少报文件、撤销漏项；只有整组已落定且改回原样才过滤。
    if (!pendingState && unchanged) continue;

    const existedBefore = first.existedBefore;
    let availability: FileChangeCardFile['availability'] = 'available';
    let reason: FileChangeReason | null = null;
    if (pendingState) {
      // 非 committed 的快照让整卡不可撤销，不能当成「这轮只改了这些」。
      availability = 'unknown';
      reason = 'state-unknown';
    } else if ((existedBefore && !first.beforeBlob) || !last.afterBlob) {
      // 改动前内容缺失，或撤销前磁盘内容存不进 journal（超限/被预算驱逐）；不区分成因。
      availability = 'not_undoable';
      reason = 'rollback-unavailable';
    }

    // 新建文件的改动前内容就是空，不需要 blob。
    const beforeContent = existedBefore ? content(first.beforeBlob) : '';
    const afterContent = content(last.afterBlob);
    let diffAvailability: FileChangeCardFile['diffAvailability'] = 'ready';
    let netAdded: number | null = null;
    let netDeleted: number | null = null;
    if (beforeContent === null) {
      diffAvailability = 'unavailable';
      reason ??= 'before-missing';
    } else if (afterContent === null) {
      diffAvailability = 'unavailable';
      reason ??= 'after-missing';
    } else {
      const delta = lineDelta(beforeContent, afterContent);
      if (delta) {
        netAdded = delta.added;
        netDeleted = delta.removed;
      } else {
        diffAvailability = 'unavailable';
        reason ??= 'diff-failed';
      }
    }

    const sourceTasks = [
      ...new Set(
        group.map((row) => row.sourceTask).filter((title): title is string => Boolean(title)),
      ),
    ];
    files.push({
      ...(sourceTasks.length ? { sourceTasks } : {}),
      path: first.path,
      existedBefore,
      availability,
      diffAvailability,
      netAdded,
      netDeleted,
      reason,
    });
  }

  files.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));

  const rewinds = db
    .prepare(
      'SELECT rewind_id AS rewindId, status FROM file_change_rewinds WHERE run_id = ? AND session_id = ?',
    )
    .all(input.runId, input.sessionId) as unknown as { rewindId: string; status: string }[];
  // 唯一索引保证 pending/applied/unknown 三者最多一个。
  const active = rewinds.find((row) => row.status !== 'failed');
  // 任一快照或撤销为 unknown 优先于 reverted，避免把未知写入当成已撤销。
  const unknownRewind = rewinds.some((row) => row.status === 'pending' || row.status === 'unknown');
  let status: FileChangeCardStatus = 'available';
  if (unknownRewind || files.some((file) => file.availability === 'unknown')) status = 'unknown';
  else if (active?.status === 'applied') status = 'reverted';
  else if (files.some((file) => file.availability === 'not_undoable')) status = 'not_undoable';

  return fileChangeCardSchema.parse({
    sessionId: input.sessionId,
    runId: input.runId,
    status,
    rewindId: active ? active.rewindId : null,
    files: files.slice(input.offset, input.offset + input.limit),
    total: files.length,
    netAdded: files.reduce((sum, file) => sum + (file.netAdded ?? 0), 0),
    netDeleted: files.reduce((sum, file) => sum + (file.netDeleted ?? 0), 0),
    diffMissing: files.filter((file) => file.netAdded === null).length,
  });
}

function buildFileChangeDiff(
  db: DatabaseSync,
  input: z.output<typeof fileChangeDiffRequestSchema>,
): FileChangeDiff {
  const identity = { sessionId: input.sessionId, runId: input.runId, path: input.path };
  const unavailable = (reason: NonNullable<FileChangeDiff['reason']>): FileChangeDiff =>
    fileChangeDiffSchema.parse({
      ...identity,
      status: 'unavailable',
      reason,
      hunks: [],
      netAdded: null,
      netDeleted: null,
      truncated: false,
    });
  // runId 不能越过会话边界，路径也只能选中此轮实际记录的一组快照。
  if (
    !db
      .prepare('SELECT 1 FROM runs WHERE run_id = ? AND session_id = ?')
      .get(input.runId, input.sessionId)
  )
    return unavailable('run-missing');
  const group = [...loadFileChangeGroups(db, input).values()].find(
    (rows) => rows[0]!.path === input.path,
  );
  if (!group) return unavailable('file-missing');
  if (group.some((row) => row.state !== 'committed')) return unavailable('state-unknown');
  const first = group[0]!;
  const last = group[group.length - 1]!;
  const content = createBlobReader(db);
  const before = first.existedBefore ? content(first.beforeBlob) : '';
  const after = content(last.afterBlob);
  if (before === null) return unavailable('before-missing');
  if (after === null) return unavailable('after-missing');
  // diff 的行比较会透传 comparator；不使用其仅 trim 的 ignoreWhitespace，
  // 也不改写快照文本，确保差异行仍保留原始空白、行号和末尾换行状态。
  const comparisonOptions = {
    context: 3,
    stripTrailingCr: true,
    timeout: 500,
    ...(input.ignoreWhitespace
      ? {
          comparator: (left: string, right: string): boolean =>
            left.replace(/[ \t]/g, '') === right.replace(/[ \t]/g, ''),
        }
      : {}),
  };
  const patch = structuredPatch('', '', before, after, undefined, undefined, comparisonOptions);
  if (!patch) return unavailable('diff-failed');

  let netAdded = 0;
  let netDeleted = 0;
  for (const hunk of patch.hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith('+')) netAdded++;
      else if (line.startsWith('-')) netDeleted++;
    }
  }
  const hunks: FileChangeDiffHunk[] = [];
  let lineCount = 0;
  let byteCount = 0;
  let truncated = false;
  for (const hunk of patch.hunks) {
    const lines: string[] = [];
    for (const line of hunk.lines) {
      const bytes = Buffer.byteLength(line, 'utf8');
      if (
        lineCount >= FILE_CHANGE_DIFF_MAX_LINES ||
        byteCount + bytes > FILE_CHANGE_DIFF_MAX_BYTES
      ) {
        truncated = true;
        break;
      }
      lines.push(line);
      lineCount++;
      byteCount += bytes;
    }
    if (lines.length > 0)
      hunks.push({
        oldStart: hunk.oldStart,
        oldLines: hunk.oldLines,
        newStart: hunk.newStart,
        newLines: hunk.newLines,
        lines,
      });
    if (truncated) break;
  }
  return fileChangeDiffSchema.parse({
    ...identity,
    status: 'ready',
    reason: null,
    hunks,
    netAdded,
    netDeleted,
    truncated,
  });
}
