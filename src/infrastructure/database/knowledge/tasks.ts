import type { DatabaseSync } from 'node:sqlite';
import type {
  KnowledgeTask,
  KnowledgeCheckpoint,
  KnowledgeTextBlock,
  KnowledgeChangeSet,
} from '../../../shared/contracts/knowledge.ts';
import { fail } from '../errors.ts';
import {
  requireBase,
  readRecord,
  pageRecords,
  hasImmutableRecord,
  json,
  same,
  type SyncKnowledgeStore,
  type Transact,
} from './records.ts';
import {
  checkRange,
  covered,
  requireSourceVersion,
  getKnowledgeManifest,
  getKnowledgeSourceVersion,
  getKnowledgeSource,
  listKnowledgeExtractions,
} from './sources.ts';

export const requireTask = (
  db: DatabaseSync,
  id: string,
  generation?: number,
  inputRevision?: number,
  stopping = false,
): KnowledgeTask => {
  const t = readRecord<KnowledgeTask>(db, 'knowledge_tasks', 'task_id', id);
  if (!t) fail('knowledge-task-missing', '任务不存在');
  requireBase(db, t.baseId, !stopping);
  if (
    (generation !== undefined && t.generation !== generation) ||
    (inputRevision !== undefined && t.inputRevision !== inputRevision)
  )
    fail('knowledge-task-stale', '任务代次或输入版本已变化');
  return t;
};
export const requireWritableTask = (
  db: DatabaseSync,
  id: string,
  generation: number,
  inputRevision: number,
) => {
  const t = requireTask(db, id, generation, inputRevision);
  if (t.status !== 'active') fail('knowledge-task-inactive', '任务未处于活动状态');
  return t;
};
// The caller commits the state and its event in the same transaction.
export const saveTaskState = (db: DatabaseSync, t: KnowledgeTask) => {
  db.prepare(
    'UPDATE knowledge_tasks SET status=?,generation=?,input_revision=?,payload=? WHERE task_id=?',
  ).run(t.status, t.generation, t.inputRevision, json(t), t.taskId);
  db.prepare(
    'INSERT INTO knowledge_task_events(task_id,status,generation,created_at) VALUES(?,?,?,?)',
  ).run(t.taskId, t.status, t.generation, t.updatedAt);
  return t;
};

function assessTaskCompletion(db: DatabaseSync, task: KnowledgeTask) {
  const issues: string[] = [];
  if (['cancelled', 'paused'].includes(task.status))
    fail('knowledge-task-inactive', '任务已取消或暂停');
  const checkpoints = db
    .prepare('SELECT payload FROM knowledge_checkpoints WHERE task_id=?')
    .all(task.taskId)
    .map((r) => JSON.parse(String(r.payload)) as KnowledgeCheckpoint)
    .filter((c) => c.inputRevision === task.inputRevision);
  const ranges = checkpoints.flatMap((c) => c.ranges);
  const uncovered = task.ranges.filter((r) => !covered(r, ranges));
  if (!task.ranges.length) issues.push('任务尚未固定可提取处理范围');
  for (const id of task.manifestIds) {
    const manifest = getKnowledgeManifest(db, id);
    if (!manifest || manifest.status !== 'scanned') issues.push(`清单未扫描完成：${id}`);
    const pending = db
      .prepare(
        "SELECT count(*) n FROM knowledge_manifest_entries WHERE manifest_id=? AND status IN ('pending','importing','failed')",
      )
      .get(id)!;
    if (Number(pending.n)) issues.push(`清单仍有未处理或失败项：${id}`);
  }
  for (const id of task.versionIds) {
    const version = getKnowledgeSourceVersion(db, id);
    if (!version || version.status !== 'sealed') issues.push(`来源未封存：${id}`);
    const logical = version ? getKnowledgeSource(db, version.sourceId) : null;
    if (!logical || logical.status !== 'active' || logical.currentVersionId !== id)
      issues.push('任务来源已停用或被替代：' + id);
    const extraction = version ? listKnowledgeExtractions(db, id).find((e) => e.current) : null;
    if (!extraction || !['complete', 'partial'].includes(extraction.status))
      issues.push(`来源未完成提取：${id}`);
    if (extraction && !task.exclusions.length)
      for (const row of db
        .prepare('SELECT payload FROM knowledge_text_blocks WHERE extraction_id=?')
        .iterate(extraction.extractionId)) {
        const block = JSON.parse(String(row.payload)) as KnowledgeTextBlock;
        if (
          block.status === 'text' &&
          block.text.length &&
          !covered(
            {
              versionId: id,
              extractionId: extraction.extractionId,
              blockId: block.blockId,
              start: 0,
              end: block.text.length,
            },
            task.ranges,
          )
        ) {
          issues.push('未完整规划来源可提取范围：' + id);
          break;
        }
      }
  }
  if (uncovered.length) issues.push(`仍有${uncovered.length}段未接受处理成果`);
  for (const row of db
    .prepare(
      "SELECT payload FROM knowledge_change_sets WHERE task_id=? AND status IN ('draft','conflict','review')",
    )
    .all(task.taskId)) {
    const c = JSON.parse(String(row.payload)) as KnowledgeChangeSet;
    if (c.inputRevision === task.inputRevision) issues.push(`页面变更未发布：${c.changeSetId}`);
  }
  const hasPublished = Boolean(
    db
      .prepare(
        "SELECT 1 FROM knowledge_change_sets WHERE task_id=? AND status='published' AND json_extract(payload,'$.inputRevision')=? LIMIT 1",
      )
      .get(task.taskId, task.inputRevision),
  );
  for (const c of checkpoints)
    if (!c.pageIds.length && !c.noNewContentReason && !hasPublished)
      issues.push(`成果尚未关联正式页面或说明原因：${c.checkpointId}`);
  return { issues, uncovered };
}

export function createKnowledgeTasks(db: DatabaseSync, transact: Transact) {
  return {
    createKnowledgeTask(t) {
      return transact(() => {
        requireBase(db, t.baseId, true);
        if (hasImmutableRecord(db, 'knowledge_tasks', 'task_id', t.taskId, t)) return t;
        if (t.generation < 1 || t.inputRevision < 1 || !['pending', 'active'].includes(t.status))
          fail('knowledge-task-invalid', '任务初始状态无效');
        for (const r of t.ranges) checkRange(db, r, t.baseId, true);
        for (const id of t.versionIds)
          if (requireSourceVersion(db, id).baseId !== t.baseId)
            fail('knowledge-task-invalid', '任务来源跨库');
        db.prepare('INSERT INTO knowledge_tasks VALUES(?,?,?,?,?,?,?)').run(
          t.taskId,
          t.baseId,
          t.sessionId,
          t.status,
          t.generation,
          t.inputRevision,
          json(t),
        );
        return saveTaskState(db, t);
      });
    },
    getKnowledgeTask: (id) => readRecord(db, 'knowledge_tasks', 'task_id', id),
    listKnowledgeTasks: (i) =>
      pageRecords(db, 'knowledge_tasks', 'task_id', 'base_id=?', [i.baseId], i.cursor, i.limit),
    updateKnowledgeTask({ task: t, expectedGeneration, expectedInputRevision }) {
      return transact(() => {
        const stopping = t.status === 'paused' || t.status === 'cancelled';
        const old = requireTask(db, t.taskId, expectedGeneration, expectedInputRevision, stopping);
        if (
          stopping &&
          (Object.keys(t).length !== Object.keys(old).length ||
            Object.keys(old).some(
              (key) =>
                key !== 'status' &&
                key !== 'updatedAt' &&
                !same(old[key as keyof KnowledgeTask], t[key as keyof KnowledgeTask]),
            ))
        )
          fail('knowledge-task-invalid', '停止任务不能同时改变输入、代次或运行归属');
        if (
          old.baseId !== t.baseId ||
          old.sessionId !== t.sessionId ||
          t.generation < old.generation ||
          t.generation > old.generation + 1 ||
          t.inputRevision < old.inputRevision ||
          t.inputRevision > old.inputRevision + 1
        )
          fail('knowledge-task-invalid', '任务身份或代次变化无效');
        if (t.status === 'completed' || t.status === 'partial')
          fail('knowledge-task-finish-required', '须通过完成核对结束任务');
        if (
          t.inputRevision === old.inputRevision &&
          (!same(t.ranges, old.ranges) ||
            !same(t.versionIds, old.versionIds) ||
            !same(t.manifestIds, old.manifestIds) ||
            t.goal !== old.goal ||
            t.ruleVersion !== old.ruleVersion ||
            !same(t.exclusions, old.exclusions))
        )
          fail('knowledge-task-stale', '任务输入变化必须递增输入修订');
        if (!['pending', 'active', 'paused', 'needs-attention', 'cancelled'].includes(t.status))
          fail('knowledge-task-invalid', '任务状态无效');
        if (['completed', 'partial', 'cancelled'].includes(old.status))
          fail('knowledge-task-terminal', '终态任务不能重新领取');
        if (t.status === 'active' && old.status !== 'active' && t.generation !== old.generation + 1)
          fail('knowledge-task-stale', '继续任务必须领取新执行代次');
        if (old.status === 'active' && t.generation !== old.generation && t.status === 'active') {
          const previousRun = old.runIds.at(-1);
          const run = previousRun
            ? db.prepare('SELECT status FROM runs WHERE run_id=?').get(previousRun)
            : null;
          if (run?.status === 'running')
            fail('knowledge-task-busy', '旧会话运行仍活动，不能重复领取任务');
        }
        if (!stopping) for (const r of t.ranges) checkRange(db, r, t.baseId, true);
        return saveTaskState(db, t);
      });
    },
    finishKnowledgeTask({ taskId, generation, now }) {
      return transact(() => {
        const t = requireTask(db, taskId, generation);
        const { issues, uncovered } = assessTaskCompletion(db, t);
        const next: KnowledgeTask = {
          ...t,
          status: issues.length ? 'needs-attention' : t.exclusions.length ? 'partial' : 'completed',
          issues,
          updatedAt: now,
        };
        saveTaskState(db, next);
        return { task: next, issues, uncovered };
      });
    },
  } satisfies Partial<SyncKnowledgeStore>;
}
