import type { DatabaseSync } from 'node:sqlite';
import type {
  KnowledgeRetrievalReceipt,
  KnowledgeCheckpoint,
  KnowledgeCitation,
  KnowledgeRange,
  KnowledgeDelivery,
  KnowledgePage,
} from '../../../shared/contracts/knowledge.ts';
import { fail } from '../errors.ts';
import {
  requireBase,
  hasImmutableRecord,
  identifier,
  readRecord,
  pageRecords,
  json,
  same,
  type SyncKnowledgeStore,
  type Transact,
} from './records.ts';
import { checkRange, checkCitation, covered, validOffset } from './sources.ts';
import { requireTask, requireWritableTask } from './tasks.ts';
import { writeSearchDocument, bumpIndexRevision } from './search.ts';

const getKnowledgeReceipt = (db: DatabaseSync, id: string) =>
  readRecord<KnowledgeRetrievalReceipt>(db, 'knowledge_retrieval_receipts', 'receipt_id', id);
const getKnowledgeCheckpoint = (db: DatabaseSync, id: string) =>
  readRecord<KnowledgeCheckpoint>(db, 'knowledge_checkpoints', 'checkpoint_id', id);

export function createKnowledgeEvidence(
  db: DatabaseSync,
  transact: Transact,
  getKnowledgePage: SyncKnowledgeStore['getKnowledgePage'],
) {
  return {
    saveKnowledgeReceipt(r) {
      return transact(() => {
        requireBase(db, r.baseId);
        if (hasImmutableRecord(db, 'knowledge_retrieval_receipts', 'receipt_id', r.receiptId, r))
          return r;
        if (Buffer.byteLength(r.content) > 24576 || r.ranges.length > 100)
          fail('knowledge-limit', '读取回执超过预算');
        if (r.taskId) {
          const t = requireTask(db, r.taskId);
          if (t.baseId !== r.baseId || t.sessionId !== r.sessionId)
            fail('knowledge-receipt-invalid', '读取回执与任务归属不符');
        }
        if (r.runId) {
          const run = db.prepare('SELECT session_id FROM runs WHERE run_id=?').get(r.runId);
          if (!run || run.session_id !== r.sessionId)
            fail('knowledge-receipt-invalid', '读取回执与运行不符');
        }
        for (const range of r.ranges) checkRange(db, range, r.baseId);
        for (const c of r.citations) checkCitation(db, c, r.baseId);
        if (
          r.kind === 'source' &&
          r.ranges.some(
            (range) =>
              !r.citations.some(
                (c) =>
                  c.versionId === range.versionId &&
                  c.extractionId === range.extractionId &&
                  c.blockId === range.blockId &&
                  c.start === range.start &&
                  c.end === range.end &&
                  r.content.includes(c.quote),
              ),
          )
        )
          fail('knowledge-receipt-invalid', '原文回执缺少实际提供的精确引用');
        if (r.kind === 'page') {
          if (!r.pageId || !r.revisionId) fail('knowledge-receipt-invalid', '页面回执缺少版本');
          const p = getKnowledgePage({ pageId: r.pageId, revisionId: r.revisionId });
          if (!p || p.baseId !== r.baseId)
            fail('knowledge-receipt-invalid', '页面回执跨库或不存在');
          const span = r.pageRange ?? {
            start: 0,
            end: p.content.length,
            totalLength: p.content.length,
          };
          if (
            span.totalLength !== p.content.length ||
            !validOffset(p.content, span.start) ||
            !validOffset(p.content, span.end) ||
            span.start > span.end ||
            p.content.slice(span.start, span.end) !== r.content
          )
            fail('knowledge-receipt-invalid', '页面读取范围与实际正文不匹配');
        }
        if (r.kind === 'checkpoint') {
          const p = r.checkpointId ? getKnowledgeCheckpoint(db, r.checkpointId) : null;
          if (
            !p ||
            p.baseId !== r.baseId ||
            !p.note.includes(r.content) ||
            r.citations.some((c) => !p.citations.some((pc) => same(pc, c)))
          )
            fail('knowledge-receipt-invalid', '检查点回执与实际笔记不匹配');
        }
        if (r.kind === 'page') {
          const p = getKnowledgePage({ pageId: r.pageId!, revisionId: r.revisionId! })!;
          if (r.citations.some((c) => !p.citations.some((pc) => same(pc, c))))
            fail('knowledge-receipt-invalid', '页面回执包含未属于该版本的引用');
        }
        db.prepare('INSERT INTO knowledge_retrieval_receipts VALUES(?,?,?,?,?,?)').run(
          r.receiptId,
          r.baseId,
          r.taskId,
          r.sessionId,
          r.runId,
          json(r),
        );
        return r;
      });
    },
    getKnowledgeReceipt: (id) => getKnowledgeReceipt(db, id),
    listKnowledgeReceipts: (i) =>
      pageRecords(
        db,
        'knowledge_retrieval_receipts',
        'receipt_id',
        'run_id=?',
        [i.runId],
        i.cursor,
        i.limit,
      ),
    recordKnowledgeDelivery(d) {
      transact(() => {
        const r = getKnowledgeReceipt(db, d.receiptId);
        const a = db
          .prepare('SELECT run_id,payload FROM model_attempts WHERE attempt_id=?')
          .get(d.attemptId);
        if (!r || !a) fail('knowledge-delivery-invalid', '读取回执或真实请求不存在');
        const ap = JSON.parse(String(a.payload)) as { sessionId: string; runId: string };
        if (ap.sessionId !== r.sessionId || (r.runId !== null && r.runId !== ap.runId))
          fail('knowledge-delivery-invalid', '请求与回执的会话、运行不匹配');
        if (!d.bodyIncluded && d.ranges.length)
          fail('knowledge-delivery-invalid', '归档引用不能声明提供原文范围');
        for (const range of d.ranges) {
          checkRange(db, range, r.baseId);
          if (!covered(range, r.ranges))
            fail('knowledge-delivery-invalid', '提供范围未包含在读取回执中');
        }
        const old = db
          .prepare('SELECT payload FROM knowledge_deliveries WHERE receipt_id=? AND attempt_id=?')
          .get(d.receiptId, d.attemptId);
        if (old) {
          if (!same(JSON.parse(String(old.payload)), d))
            fail('knowledge-immutable', '真实请求的提供记录不可变更');
          return;
        }
        db.prepare('INSERT INTO knowledge_deliveries VALUES(?,?,?,?)').run(
          d.deliveryId,
          d.receiptId,
          d.attemptId,
          json(d),
        );
      });
    },
    saveKnowledgeCheckpoint(c) {
      return transact(() => {
        const prior = db
          .prepare('SELECT payload FROM knowledge_checkpoints WHERE task_id=? AND operation_key=?')
          .get(c.taskId, c.operationKey);
        if (prior) {
          const p = JSON.parse(String(prior.payload)) as KnowledgeCheckpoint;
          if (p.fingerprint !== c.fingerprint)
            fail('knowledge-operation-conflict', '检查点幂等键内容冲突');
          return p;
        }
        const t = requireWritableTask(db, c.taskId, c.generation, c.inputRevision);
        if (
          c.baseId !== t.baseId ||
          Buffer.byteLength(c.note) > 12288 ||
          !c.ranges.length ||
          (!c.note.trim() && !c.noNewContentReason)
        )
          fail('knowledge-checkpoint-invalid', '检查点缺少负责范围或笔记');
        const supplied: KnowledgeRange[] = [];
        for (const rid of c.receiptIds) {
          const r = getKnowledgeReceipt(db, rid);
          if (!r || r.baseId !== c.baseId || r.taskId !== c.taskId || r.sessionId !== t.sessionId)
            fail('knowledge-checkpoint-invalid', '回执不属于任务');
          for (const row of db
            .prepare(
              "SELECT d.payload,a.payload attempt FROM knowledge_deliveries d JOIN model_attempts a ON a.attempt_id=d.attempt_id WHERE d.receipt_id=? AND a.status='succeeded'",
            )
            .all(rid)) {
            const d = JSON.parse(String(row.payload)) as KnowledgeDelivery;
            const a = JSON.parse(String(row.attempt)) as { sessionId: string; runId: string };
            if (
              d.bodyIncluded &&
              a.sessionId === t.sessionId &&
              (r.runId === null || r.runId === a.runId)
            )
              supplied.push(...d.ranges);
          }
        }
        for (const range of c.ranges) {
          checkRange(db, range, c.baseId, true);
          if (!covered(range, t.ranges) || !covered(range, supplied))
            fail('knowledge-checkpoint-unprovided', '负责范围未进入有确认响应的真实模型请求');
        }
        for (const p of c.parentCheckpointIds) {
          const parent = getKnowledgeCheckpoint(db, p);
          if (!parent || parent.baseId !== c.baseId)
            fail('knowledge-checkpoint-invalid', '父成果不存在或跨库');
        }
        for (const citation of c.citations) {
          checkCitation(db, citation, c.baseId, true);
          if (!covered(citation, supplied))
            fail('knowledge-checkpoint-unprovided', '证据未提供给有确认响应的模型请求');
        }
        for (const id of c.pageIds) {
          const p = readRecord<KnowledgePage>(db, 'knowledge_pages', 'page_id', id);
          if (!p || p.baseId !== c.baseId) fail('knowledge-checkpoint-invalid', '正式页面不存在');
        }
        db.prepare('INSERT INTO knowledge_checkpoints VALUES(?,?,?,?,?,?)').run(
          c.checkpointId,
          c.taskId,
          c.baseId,
          c.operationKey,
          c.fingerprint,
          json(c),
        );
        writeSearchDocument(
          db,
          `checkpoint:${c.checkpointId}`,
          c.baseId,
          'checkpoint',
          t.goal,
          c.note,
          {
            kind: 'checkpoint',
            id: c.checkpointId,
            baseId: c.baseId,
            title: t.goal,
            excerpt: '',
            checkpointId: c.checkpointId,
          },
        );
        bumpIndexRevision(db);
        return c;
      });
    },
    getKnowledgeCheckpoint: (id) => getKnowledgeCheckpoint(db, id),
    listKnowledgeCheckpoints: (i) =>
      pageRecords(
        db,
        'knowledge_checkpoints',
        'checkpoint_id',
        'task_id=?',
        [i.taskId],
        i.cursor,
        i.limit,
      ),
    resolveKnowledgeCitation(citationId) {
      identifier(citationId);
      for (const table of [
        'knowledge_retrieval_receipts',
        'knowledge_checkpoints',
        'knowledge_page_revisions',
      ]) {
        const row = db
          .prepare(
            `SELECT c.value citation FROM ${table} r,json_each(r.payload,'$.citations') c WHERE json_extract(c.value,'$.citationId')=? LIMIT 1`,
          )
          .get(citationId);
        if (row) {
          const c = JSON.parse(String(row.citation)) as KnowledgeCitation;
          try {
            requireBase(db, c.baseId);
            checkCitation(db, c, c.baseId);
            return c;
          } catch {
            return null;
          }
        }
      }
      return null;
    },
  } satisfies Partial<SyncKnowledgeStore>;
}
