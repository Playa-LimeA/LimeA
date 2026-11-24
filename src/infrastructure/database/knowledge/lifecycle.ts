import type { DatabaseSync } from 'node:sqlite';
import type {
  KnowledgeBase,
  KnowledgeDeleteImpact,
  KnowledgeTask,
  KnowledgePage,
  KnowledgePageRevision,
  KnowledgeSourceVersion,
  KnowledgeManifest,
  KnowledgeExtraction,
} from '../../../shared/contracts/knowledge.ts';
import {
  readRecord,
  requireBase,
  json,
  type SyncKnowledgeStore,
  type Transact,
} from './records.ts';
import { bumpIndexRevision } from './search.ts';
import { saveTaskState } from './tasks.ts';

interface DeleteIntent {
  baseId: string;
  keepHumanPages: boolean;
  now: number;
  impact: KnowledgeDeleteImpact;
  base: KnowledgeBase;
  status: 'pending' | 'completed';
}

function getKnowledgeDeleteImpact(db: DatabaseSync, baseId: string): KnowledgeDeleteImpact {
  requireBase(db, baseId);
  const count = (table: string, extra = '') =>
    Number(db.prepare(`SELECT count(*) n FROM ${table} WHERE base_id=? ${extra}`).get(baseId)!.n);
  return {
    baseId,
    sources: count('knowledge_sources'),
    pages: count('knowledge_pages'),
    humanPages: count('knowledge_pages', "AND maintenance='human'"),
    tasks: count('knowledge_tasks'),
    byteLength: Number(
      db
        .prepare(
          'SELECT coalesce(sum(length(b.bytes)),0) n FROM knowledge_source_bytes b JOIN knowledge_source_versions v ON v.version_id=b.version_id WHERE v.base_id=?',
        )
        .get(baseId)!.n,
    ),
  };
}

export function createKnowledgeLifecycle(db: DatabaseSync, transact: Transact) {
  const finishDeletion = (intent: DeleteIntent): KnowledgeDeleteImpact => {
    if (intent.status === 'completed') return intent.impact;
    // Every byte batch is durable. A crash leaves the deletion intent and blocks further reads/writes.
    for (;;) {
      const count = transact(
        () =>
          db
            .prepare(
              'DELETE FROM knowledge_source_bytes WHERE rowid IN (SELECT b.rowid FROM knowledge_source_bytes b JOIN knowledge_source_versions v ON v.version_id=b.version_id WHERE v.base_id=? LIMIT 64)',
            )
            .run(intent.baseId).changes,
      );
      if (!count) break;
    }
    return transact(() => {
      const { baseId, keepHumanPages, impact, base: b, now } = intent;
      db.prepare('DELETE FROM knowledge_search_documents WHERE base_id=?').run(baseId);
      if (!keepHumanPages || !impact.humanPages)
        db.prepare('DELETE FROM knowledge_bases WHERE base_id=?').run(baseId);
      else {
        for (const row of db
          .prepare("SELECT payload FROM knowledge_pages WHERE base_id=? AND maintenance='human'")
          .iterate(baseId)) {
          const p = JSON.parse(String(row.payload)) as KnowledgePage;
          p.stale = true;
          db.prepare('UPDATE knowledge_pages SET payload=? WHERE page_id=?').run(json(p), p.pageId);
          for (const rev of db
            .prepare('SELECT payload FROM knowledge_page_revisions WHERE page_id=?')
            .all(p.pageId)) {
            const r = JSON.parse(String(rev.payload)) as KnowledgePageRevision;
            db.prepare('UPDATE knowledge_page_revisions SET payload=? WHERE revision_id=?').run(
              json({ ...r, citations: [], taskId: null }),
              r.revisionId,
            );
          }
        }
        db.prepare("DELETE FROM knowledge_pages WHERE base_id=? AND maintenance<>'human'").run(
          baseId,
        );
        for (const table of [
          'session_knowledge_bindings',
          'knowledge_retrieval_receipts',
          'knowledge_change_sets',
          'knowledge_tasks',
          'knowledge_import_manifests',
          'knowledge_sources',
        ])
          db.prepare(`DELETE FROM ${table} WHERE base_id=?`).run(baseId);
        db.prepare('UPDATE knowledge_bases SET status=?,payload=? WHERE base_id=?').run(
          'disabled',
          json({
            ...b,
            status: 'disabled',
            revision: b.revision + 1,
            purpose: '已清理来源与任务；保留人工知识页，原证据已失效',
            updatedAt: now,
          }),
          baseId,
        );
      }
      const result = { ...intent, status: 'completed' };
      db.prepare('UPDATE knowledge_deletions SET status=?,payload=? WHERE base_id=?').run(
        'completed',
        json(result),
        baseId,
      );
      bumpIndexRevision(db);
      return impact;
    });
  };

  return {
    recoverKnowledge({ now }) {
      for (const row of db
        .prepare("SELECT payload FROM knowledge_deletions WHERE status='pending'")
        .all())
        finishDeletion(JSON.parse(String(row.payload)) as DeleteIntent);
      return transact(() => {
        let tasks = 0,
          sources = 0,
          manifests = 0;
        for (const row of db
          .prepare("SELECT payload FROM knowledge_tasks WHERE status='active'")
          .all()) {
          const t = JSON.parse(String(row.payload)) as KnowledgeTask;
          saveTaskState(db, {
            ...t,
            status: 'paused',
            generation: t.generation + 1,
            issues: [...t.issues, '应用重启中断了活动任务；请核对操作回执后继续'],
            updatedAt: now,
          });
          tasks++;
        }
        for (const row of db
          .prepare("SELECT payload FROM knowledge_source_versions WHERE status='staging'")
          .all()) {
          const v = JSON.parse(String(row.payload)) as KnowledgeSourceVersion;
          db.prepare('UPDATE knowledge_source_versions SET payload=? WHERE version_id=?').run(
            json({ ...v, error: '原文保存被中断；需重新确认路径权限并核对暂存分片' }),
            v.versionId,
          );
          sources++;
        }
        for (const row of db
          .prepare("SELECT payload FROM knowledge_import_manifests WHERE status='scanning'")
          .all()) {
          const m = JSON.parse(String(row.payload)) as KnowledgeManifest;
          const next = {
            ...m,
            status: 'interrupted',
            revision: m.revision + 1,
            error: '目录扫描被应用重启中断',
            updatedAt: now,
          };
          db.prepare(
            'UPDATE knowledge_import_manifests SET status=?,revision=?,payload=? WHERE manifest_id=?',
          ).run(next.status, next.revision, json(next), m.manifestId);
          manifests++;
        }
        for (const row of db
          .prepare("SELECT payload FROM knowledge_extractions WHERE status='extracting'")
          .all()) {
          const e = JSON.parse(String(row.payload)) as KnowledgeExtraction;
          const next = {
            ...e,
            status: 'failed',
            finishedAt: now,
            limitations: [...e.limitations, '应用重启中断提取；已保存原文可重新提取'],
          };
          db.prepare(
            'UPDATE knowledge_extractions SET status=?,payload=? WHERE extraction_id=?',
          ).run(next.status, json(next), e.extractionId);
        }
        return { tasks, sources, manifests };
      });
    },
    getKnowledgeDeleteImpact: (id) => getKnowledgeDeleteImpact(db, id),
    deleteKnowledgeBase({ baseId, keepHumanPages, now }) {
      let intent = readRecord<DeleteIntent>(db, 'knowledge_deletions', 'base_id', baseId);
      const current = readRecord<KnowledgeBase>(db, 'knowledge_bases', 'base_id', baseId);
      if (
        intent &&
        (intent.status === 'pending' ||
          !current ||
          (intent.keepHumanPages === keepHumanPages &&
            current.status === 'disabled' &&
            current.revision === intent.base.revision + 1))
      )
        return finishDeletion(intent);
      intent = transact(() => {
        const impact = getKnowledgeDeleteImpact(db, baseId);
        const b = requireBase(db, baseId);
        const saved: DeleteIntent = {
          baseId,
          keepHumanPages,
          now,
          impact,
          base: b,
          status: 'pending',
        };
        db.prepare(
          'INSERT INTO knowledge_deletions VALUES(?,?,?) ON CONFLICT(base_id) DO UPDATE SET status=excluded.status,payload=excluded.payload',
        ).run(baseId, 'pending', json(saved));
        db.prepare('UPDATE knowledge_bases SET status=?,revision=?,payload=? WHERE base_id=?').run(
          'deleting',
          b.revision + 1,
          json({ ...b, status: 'deleting', revision: b.revision + 1, updatedAt: now }),
          baseId,
        );
        for (const row of db
          .prepare(
            "SELECT payload FROM knowledge_tasks WHERE base_id=? AND status IN ('active','pending','paused','needs-attention')",
          )
          .all(baseId)) {
          const t = JSON.parse(String(row.payload)) as KnowledgeTask;
          saveTaskState(db, {
            ...t,
            status: 'cancelled',
            generation: t.generation + 1,
            updatedAt: now,
          });
        }
        bumpIndexRevision(db);
        return saved;
      });
      return finishDeletion(intent);
    },
  } satisfies Partial<SyncKnowledgeStore>;
}
