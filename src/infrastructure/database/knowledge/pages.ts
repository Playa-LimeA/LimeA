import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type {
  KnowledgeChangeSet,
  KnowledgeTask,
  KnowledgePage,
  KnowledgePageRevision,
  KnowledgeCheckpoint,
  KnowledgeRetrievalReceipt,
  KnowledgeDelivery,
  KnowledgeRange,
} from '../../../shared/contracts/knowledge.ts';
import { fail } from '../errors.ts';
import {
  requireBase,
  readRecord,
  pageRecords,
  identifier,
  json,
  type SyncKnowledgeStore,
  type Transact,
} from './records.ts';
import {
  checkCitation,
  covered,
  getKnowledgeSourceVersion,
  getKnowledgeSource,
  getKnowledgeExtraction,
} from './sources.ts';
import { requireWritableTask } from './tasks.ts';
import { bumpIndexRevision, writeSearchDocument } from './search.ts';

const getKnowledgeChangeSet = (db: DatabaseSync, id: string) =>
  readRecord<KnowledgeChangeSet>(db, 'knowledge_change_sets', 'change_set_id', id);

function readPublicationEvidence(db: DatabaseSync, task: KnowledgeTask) {
  const supplied: KnowledgeRange[] = [];
  for (const row of db
    .prepare(
      "SELECT r.payload receipt,d.payload delivery FROM knowledge_retrieval_receipts r JOIN knowledge_deliveries d ON d.receipt_id=r.receipt_id JOIN model_attempts a ON a.attempt_id=d.attempt_id WHERE r.task_id=? AND r.session_id=? AND a.status='succeeded'",
    )
    .iterate(task.taskId, task.sessionId)) {
    const receipt = JSON.parse(String(row.receipt)) as KnowledgeRetrievalReceipt;
    const delivery = JSON.parse(String(row.delivery)) as KnowledgeDelivery;
    if (!delivery.bodyIncluded) continue;
    supplied.push(...delivery.ranges);
    if (receipt.kind === 'page' || receipt.kind === 'checkpoint')
      supplied.push(...receipt.citations);
  }
  for (const row of db
    .prepare('SELECT payload FROM knowledge_checkpoints WHERE task_id=?')
    .iterate(task.taskId)) {
    const checkpoint = JSON.parse(String(row.payload)) as KnowledgeCheckpoint;
    if (checkpoint.inputRevision === task.inputRevision) supplied.push(...checkpoint.citations);
  }
  return supplied;
}

function hasCompletePageDelivery(db: DatabaseSync, taskId: string, page: KnowledgePage): boolean {
  const receipts = db
    .prepare(
      "SELECT r.payload FROM knowledge_retrieval_receipts r JOIN knowledge_deliveries d ON d.receipt_id=r.receipt_id JOIN model_attempts a ON a.attempt_id=d.attempt_id WHERE r.task_id=? AND a.status='succeeded' AND json_extract(d.payload,'$.bodyIncluded')=1",
    )
    .all(taskId)
    .map((row) => JSON.parse(String(row.payload)) as KnowledgeRetrievalReceipt);
  const revision = readRecord<KnowledgePageRevision>(
    db,
    'knowledge_page_revisions',
    'revision_id',
    page.revisionId,
  )!;
  const spans = receipts
    .filter((receipt) => receipt.pageId === page.pageId && receipt.revisionId === page.revisionId)
    .map(
      (receipt) =>
        receipt.pageRange ?? {
          start: 0,
          end: receipt.content === revision.content ? revision.content.length : 0,
          totalLength: revision.content.length,
        },
    )
    .sort((a, b) => a.start - b.start);
  let suppliedEnd = 0;
  for (const span of spans) {
    if (span.start > suppliedEnd) break;
    suppliedEnd = Math.max(suppliedEnd, span.end);
  }
  return suppliedEnd >= revision.content.length;
}

function validatePublication(
  db: DatabaseSync,
  changeSet: KnowledgeChangeSet,
  task: KnowledgeTask,
  approveReview: boolean | undefined,
  pageIds: ReadonlySet<string>,
): { message: string; status: 'conflict' | 'review' } | null {
  for (const id of task.versionIds) {
    const v = getKnowledgeSourceVersion(db, id);
    const source = v ? getKnowledgeSource(db, v.sourceId) : null;
    if (
      !v ||
      v.status !== 'sealed' ||
      !source ||
      source.status !== 'active' ||
      source.currentVersionId !== id
    )
      return { message: '任务来源已停用或被新版本替代', status: 'conflict' };
  }
  for (const id of new Set(task.ranges.map((range) => range.extractionId))) {
    const e = getKnowledgeExtraction(db, id);
    if (!e?.current) return { message: '任务提取版本已被替代', status: 'conflict' };
  }
  const supplied = readPublicationEvidence(db, task);
  for (const candidate of changeSet.candidates) {
    const old = readRecord<KnowledgePage>(db, 'knowledge_pages', 'page_id', candidate.pageId);
    if (
      (old?.revisionId ?? null) !== candidate.expectedRevision ||
      (old && old.baseId !== changeSet.baseId)
    )
      return { message: '页面基准版本冲突', status: 'conflict' };
    if (old?.maintenance === 'human' && !approveReview)
      return { message: '页面受人工维护保护', status: 'review' };
    if (old && !approveReview && !hasCompletePageDelivery(db, task.taskId, old))
      return { message: '更新前未向真实模型请求提供完整旧页', status: 'conflict' };
    for (const citation of candidate.citations) {
      try {
        checkCitation(db, citation, changeSet.baseId, true);
        if (!covered(citation, supplied))
          return { message: '引用证据未提供给成功模型请求或已接受成果', status: 'conflict' };
      } catch {
        return { message: '页面来源已变化或引用无效', status: 'conflict' };
      }
    }
    for (const id of candidate.links) {
      const linked = readRecord<KnowledgePage>(db, 'knowledge_pages', 'page_id', id);
      if (!pageIds.has(id) && (!linked || linked.baseId !== changeSet.baseId))
        return { message: '页面链接不存在或跨库', status: 'conflict' };
    }
  }
  return null;
}

function commitPublication(
  db: DatabaseSync,
  changeSet: KnowledgeChangeSet,
  now: number,
  pageIds: ReadonlySet<string>,
): KnowledgeChangeSet {
  const revisions: string[] = [];
  for (const candidate of changeSet.candidates) {
    const old = readRecord<KnowledgePage>(db, 'knowledge_pages', 'page_id', candidate.pageId);
    const revisionId = randomUUID();
    const revision: KnowledgePageRevision = {
      revisionId,
      pageId: candidate.pageId,
      baseId: changeSet.baseId,
      title: candidate.title,
      content: candidate.content,
      citations: candidate.citations,
      links: candidate.links,
      author: 'model',
      taskId: changeSet.taskId,
      createdAt: now,
    };
    const record: KnowledgePage = {
      pageId: candidate.pageId,
      baseId: changeSet.baseId,
      title: candidate.title,
      revisionId,
      maintenance: old?.maintenance ?? 'model',
      stale: false,
      createdAt: old?.createdAt ?? now,
      updatedAt: now,
    };
    db.prepare(
      'INSERT INTO knowledge_pages VALUES(?,?,?,?,?) ON CONFLICT(page_id) DO UPDATE SET revision_id=excluded.revision_id,payload=excluded.payload',
    ).run(record.pageId, record.baseId, record.revisionId, record.maintenance, json(record));
    db.prepare('INSERT INTO knowledge_page_revisions VALUES(?,?,?,?)').run(
      revisionId,
      candidate.pageId,
      changeSet.baseId,
      json(revision),
    );
    writeSearchDocument(
      db,
      `page:${candidate.pageId}`,
      changeSet.baseId,
      'page',
      candidate.title,
      candidate.content,
      {
        kind: 'page',
        id: candidate.pageId,
        baseId: changeSet.baseId,
        title: candidate.title,
        excerpt: '',
        pageId: candidate.pageId,
        revisionId,
      },
    );
    revisions.push(revisionId);
  }
  for (const row of db
    .prepare(
      "SELECT payload FROM knowledge_change_sets WHERE task_id=? AND change_set_id<>? AND status IN ('draft','conflict','review')",
    )
    .all(changeSet.taskId, changeSet.changeSetId)) {
    const old = JSON.parse(String(row.payload)) as KnowledgeChangeSet;
    if (
      old.inputRevision === changeSet.inputRevision &&
      old.generation <= changeSet.generation &&
      old.candidates.every((candidate) => pageIds.has(candidate.pageId))
    ) {
      const replaced: KnowledgeChangeSet = {
        ...old,
        status: 'superseded',
        error: '已由变更组 ' + changeSet.changeSetId + ' 替代',
        updatedAt: now,
      };
      db.prepare('UPDATE knowledge_change_sets SET status=?,payload=? WHERE change_set_id=?').run(
        'superseded',
        json(replaced),
        old.changeSetId,
      );
    }
  }
  const next: KnowledgeChangeSet = {
    ...changeSet,
    status: 'published',
    revisionIds: revisions,
    error: null,
    updatedAt: now,
  };
  db.prepare('UPDATE knowledge_change_sets SET status=?,payload=? WHERE change_set_id=?').run(
    'published',
    json(next),
    changeSet.changeSetId,
  );
  bumpIndexRevision(db);
  return next;
}

export function createKnowledgePages(db: DatabaseSync, transact: Transact) {
  return {
    stageKnowledgeChangeSet(c) {
      return transact(() => {
        const t = requireWritableTask(db, c.taskId, c.generation, c.inputRevision);
        if (
          c.baseId !== t.baseId ||
          c.status !== 'draft' ||
          !c.candidates.length ||
          c.candidates.length > 8 ||
          Buffer.byteLength(json(c)) > 262144
        )
          fail('knowledge-change-invalid', '变更组状态或大小无效');
        const prior = db
          .prepare('SELECT payload FROM knowledge_change_sets WHERE base_id=? AND operation_key=?')
          .get(c.baseId, c.operationKey);
        if (prior) {
          const p = JSON.parse(String(prior.payload)) as KnowledgeChangeSet;
          if (p.fingerprint !== c.fingerprint)
            fail('knowledge-operation-conflict', '发布操作键输入冲突');
          return p;
        }
        if (new Set(c.candidates.map((p) => p.pageId)).size !== c.candidates.length)
          fail('knowledge-change-invalid', '变更组包含重复页面');
        for (const p of c.candidates) {
          identifier(p.pageId);
          if (
            !p.title.trim() ||
            p.title.length > 256 ||
            Buffer.byteLength(p.content) > 40000 ||
            p.citations.length > 100 ||
            (!p.citations.length && !p.links.length)
          )
            fail('knowledge-page-invalid', '知识页正文或引用超过预算');
          for (const citation of p.citations) checkCitation(db, citation, c.baseId);
        }
        db.prepare('INSERT INTO knowledge_change_sets VALUES(?,?,?,?,?,?,?)').run(
          c.changeSetId,
          c.baseId,
          c.taskId,
          c.operationKey,
          c.fingerprint,
          c.status,
          json(c),
        );
        return c;
      });
    },
    getKnowledgeChangeSet: (id) => getKnowledgeChangeSet(db, id),
    listKnowledgeChangeSets: (i) =>
      pageRecords(
        db,
        'knowledge_change_sets',
        'change_set_id',
        'task_id=?',
        [i.taskId],
        i.cursor,
        i.limit,
      ),
    publishKnowledgeChangeSet({ changeSetId, approveReview, now }) {
      return transact(() => {
        const c = getKnowledgeChangeSet(db, changeSetId);
        if (!c) fail('knowledge-change-missing', '变更组不存在');
        requireBase(db, c.baseId, true);
        if (c.status === 'published') return c;
        const t = requireWritableTask(db, c.taskId, c.generation, c.inputRevision);
        const conflict = (message: string, status: 'conflict' | 'review' = 'conflict') => {
          const next: KnowledgeChangeSet = { ...c, status, error: message, updatedAt: now };
          db.prepare(
            'UPDATE knowledge_change_sets SET status=?,payload=? WHERE change_set_id=?',
          ).run(status, json(next), c.changeSetId);
          return next;
        };
        const pageIds = new Set(c.candidates.map((p) => p.pageId));
        const issue = validatePublication(db, c, t, approveReview, pageIds);
        if (issue) return conflict(issue.message, issue.status);
        return commitPublication(db, c, now, pageIds);
      });
    },
    saveKnowledgeHumanPage(i) {
      return transact(() => {
        requireBase(db, i.baseId, true);
        const old = readRecord<KnowledgePage>(db, 'knowledge_pages', 'page_id', i.pageId);
        if (!old || old.baseId !== i.baseId || old.revisionId !== i.expectedRevision)
          fail('knowledge-revision-conflict', '页面版本冲突');
        if (Buffer.byteLength(i.content) > 40000 || i.citations.length > 100)
          fail('knowledge-limit', '页面内容超过上限');
        for (const c of i.citations) checkCitation(db, c, i.baseId);
        const revision: KnowledgePageRevision = {
          revisionId: randomUUID(),
          pageId: i.pageId,
          baseId: i.baseId,
          title: i.title,
          content: i.content,
          citations: i.citations,
          links: [],
          author: 'human',
          taskId: null,
          createdAt: i.now,
        };
        const p: KnowledgePage = {
          ...old,
          title: i.title,
          revisionId: revision.revisionId,
          maintenance: 'human',
          updatedAt: i.now,
        };
        db.prepare(
          'UPDATE knowledge_pages SET revision_id=?,maintenance=?,payload=? WHERE page_id=?',
        ).run(p.revisionId, p.maintenance, json(p), p.pageId);
        db.prepare('INSERT INTO knowledge_page_revisions VALUES(?,?,?,?)').run(
          revision.revisionId,
          p.pageId,
          p.baseId,
          json(revision),
        );
        writeSearchDocument(db, `page:${p.pageId}`, p.baseId, 'page', p.title, revision.content, {
          kind: 'page',
          id: p.pageId,
          baseId: p.baseId,
          title: p.title,
          excerpt: '',
          pageId: p.pageId,
          revisionId: p.revisionId,
        });
        bumpIndexRevision(db);
        return revision;
      });
    },
    listKnowledgePages: (i) =>
      pageRecords(db, 'knowledge_pages', 'page_id', 'base_id=?', [i.baseId], i.cursor, i.limit),
    listKnowledgePageVersions: (i) =>
      pageRecords(
        db,
        'knowledge_page_revisions',
        'revision_id',
        'page_id=?',
        [i.pageId],
        i.cursor,
        i.limit,
      ),
    getKnowledgePage({ pageId, revisionId }) {
      if (revisionId) {
        const r = readRecord<KnowledgePageRevision>(
          db,
          'knowledge_page_revisions',
          'revision_id',
          revisionId,
        );
        return r?.pageId === pageId ? r : null;
      }
      const p = readRecord<KnowledgePage>(db, 'knowledge_pages', 'page_id', pageId);
      return p ? readRecord(db, 'knowledge_page_revisions', 'revision_id', p.revisionId) : null;
    },
  } satisfies Partial<SyncKnowledgeStore>;
}
