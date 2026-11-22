import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  contextCompactionProgressSchema,
  type ContextCompactionProgress,
} from '../../shared/contracts/context-compaction.ts';
import { fail } from './errors.ts';

const id = z.string().min(1).max(128);
const beginSchema = z.object({ runId: id, operationId: id }).strict();
const updateSchema = beginSchema
  .extend({
    status: z.enum(['running', 'completed', 'failed', 'cancelled', 'interrupted']),
    phase: z.enum(['preparing', 'freezing', 'material', 'index', 'publishing']),
    completedBatches: z.number().int().nonnegative().safe(),
    reusedBatches: z.number().int().nonnegative().safe(),
    jobId: id.optional(),
  })
  .strict();
const phases = ['preparing', 'freezing', 'material', 'index', 'publishing'];
const columns = `run_id AS runId, session_id AS sessionId, operation_id AS operationId,
  revision, status, phase, completed_batches AS completedBatches,
  reused_batches AS reusedBatches, updated_at AS updatedAt, job_id AS jobId`;
// 页面提交与进度上报之间可能中断；只在当前运行收口时补齐，终态快照不随后续恢复而变化。
const reconcileBatches = `completed_batches=max(completed_batches,(
  SELECT count(*) FROM context_archive_pages p
  JOIN context_archive_jobs j ON j.job_id=p.job_id AND j.session_id=p.session_id
  WHERE j.job_id=context_compaction_progress.job_id
    AND j.session_id=context_compaction_progress.session_id
    AND j.owner_run_id=context_compaction_progress.run_id
))`;

export function createContextCompactionProgressRepositories(
  db: DatabaseSync,
  transact: <T>(action: () => T) => T,
) {
  const available = Boolean(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name='context_compaction_progress'").get(),
  );
  const get = (runId: string): ContextCompactionProgress | null => {
    if (!available) return null;
    const row = db
      .prepare(`SELECT ${columns} FROM context_compaction_progress WHERE run_id=?`)
      .get(id.parse(runId));
    if (!row) return null;
    const { jobId, ...rest } = row;
    return contextCompactionProgressSchema.parse({ ...rest, ...(jobId ? { jobId } : {}) });
  };
  const requireActiveRun = (runId: string) => {
    if (!available) fail('context-compaction-progress-unavailable', '上下文整理进度不可用');
    const run = db.prepare('SELECT session_id,status FROM runs WHERE run_id=?').get(runId);
    if (!run) return fail('run-missing', '运行不存在');
    if (run['status'] !== 'running') fail('run-finished', '运行已结束');
    return { sessionId: String(run['session_id']) };
  };
  const save = (value: ContextCompactionProgress): ContextCompactionProgress => {
    const progress = contextCompactionProgressSchema.parse(value);
    db.prepare(
      `INSERT INTO context_compaction_progress(run_id,session_id,operation_id,revision,status,phase,completed_batches,reused_batches,updated_at,job_id)
      VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(run_id) DO UPDATE SET
      operation_id=excluded.operation_id,revision=excluded.revision,status=excluded.status,
      phase=excluded.phase,completed_batches=excluded.completed_batches,
      reused_batches=excluded.reused_batches,updated_at=excluded.updated_at,job_id=excluded.job_id`,
    ).run(
      progress.runId,
      progress.sessionId,
      progress.operationId,
      progress.revision,
      progress.status,
      progress.phase,
      progress.completedBatches,
      progress.reusedBatches,
      progress.updatedAt,
      progress.jobId ?? null,
    );
    return progress;
  };
  return {
    get,
    beginContextCompactionProgress(value: z.infer<typeof beginSchema>) {
      const input = beginSchema.parse(value);
      return transact(() => {
        const run = requireActiveRun(input.runId);
        const previous = get(input.runId);
        if (previous?.operationId === input.operationId) return previous;
        return save({
          ...input,
          sessionId: run.sessionId,
          revision: (previous?.revision ?? 0) + 1,
          status: 'running',
          phase: 'preparing',
          completedBatches: 0,
          reusedBatches: 0,
          updatedAt: Date.now(),
        });
      });
    },
    updateContextCompactionProgress(value: z.infer<typeof updateSchema>) {
      const input = updateSchema.parse(value);
      return transact(() => {
        const run = requireActiveRun(input.runId);
        const previous = get(input.runId);
        if (!previous || previous.operationId !== input.operationId)
          return fail('context-compaction-progress-conflict', '上下文整理任务已变更');
        if (
          previous.status === input.status &&
          previous.phase === input.phase &&
          previous.completedBatches === input.completedBatches &&
          previous.reusedBatches === input.reusedBatches &&
          previous.jobId === input.jobId
        )
          return previous;
        if (
          previous.status !== 'running' ||
          input.completedBatches < previous.completedBatches ||
          input.reusedBatches < previous.reusedBatches ||
          input.reusedBatches > input.completedBatches ||
          phases.indexOf(input.phase) < phases.indexOf(previous.phase) ||
          (previous.jobId !== undefined && previous.jobId !== input.jobId)
        )
          fail('context-compaction-progress-conflict', '上下文整理进度不能回退或改写终态');
        let completedBatches = input.completedBatches;
        if (input.jobId) {
          const job = db
            .prepare(
              'SELECT session_id,owner_run_id,status FROM context_archive_jobs WHERE job_id=?',
            )
            .get(input.jobId);
          if (!job || job['session_id'] !== run.sessionId || job['owner_run_id'] !== input.runId)
            fail('context-compaction-progress-scope', '上下文整理任务不属于当前运行');
          if (input.status === 'completed' && job['status'] !== 'published')
            fail('context-compaction-progress-unpublished', '上下文整理尚未发布');
          const count = Number(
            db
              .prepare('SELECT count(*) total FROM context_archive_pages WHERE job_id=?')
              .get(input.jobId)?.['total'],
          );
          if (input.completedBatches > count)
            fail('context-compaction-progress-conflict', '上下文整理批次尚未保存');
          if (input.status !== 'running' && input.status !== 'completed') completedBatches = count;
        } else if (input.status === 'completed' || input.completedBatches > 0)
          fail('context-compaction-progress-unpublished', '上下文整理尚未关联归档任务');
        return save({
          ...input,
          completedBatches,
          sessionId: run.sessionId,
          revision: previous.revision + 1,
          updatedAt: Math.max(previous.updatedAt, Date.now()),
        });
      });
    },
    // 由摘要的写入事务调用，摘要和进度一并提交。
    completeSummary(runId: string, operationId: string, now: number) {
      const previous = get(runId);
      if (previous?.operationId !== operationId || previous.status !== 'running' || previous.jobId)
        return fail('context-compaction-progress-conflict', '常规压缩进度与摘要不匹配');
      return save({
        ...previous,
        status: 'completed',
        phase: 'publishing',
        revision: previous.revision + 1,
        updatedAt: Math.max(previous.updatedAt, now),
      });
    },
    settle(runId: string, status: 'failed' | 'cancelled' | 'interrupted', now: number) {
      if (!available) return;
      db.prepare(
        `UPDATE context_compaction_progress SET status=?,revision=revision+1,
        updated_at=max(updated_at,?),${reconcileBatches} WHERE run_id=? AND status='running'`,
      ).run(status, now, runId);
    },
    interrupt(now: number) {
      if (!available) return;
      db.prepare(
        `UPDATE context_compaction_progress SET status='interrupted',revision=revision+1,
        updated_at=max(updated_at,?),${reconcileBatches} WHERE status='running'`,
      ).run(now);
    },
  };
}

// 与归档发布共享同一事务，避免发布已成功但重启后仍显示整理中断。
export function completeContextCompactionProgress(db: DatabaseSync, runId: string, jobId: string) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='context_compaction_progress'").get())
    return;
  db.prepare(
    `UPDATE context_compaction_progress SET status='completed',phase='publishing',
    revision=revision+1,updated_at=max(updated_at,?),
    completed_batches=(SELECT count(*) FROM context_archive_pages WHERE job_id=?)
    WHERE run_id=? AND job_id=? AND status='running'`,
  ).run(Date.now(), jobId, runId, jobId);
}
