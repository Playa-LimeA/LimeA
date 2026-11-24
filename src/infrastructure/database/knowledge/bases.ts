import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { KnowledgeBase, KnowledgeBinding } from '../../../shared/contracts/knowledge.ts';
import { fail } from '../errors.ts';
import {
  readRecord,
  pageRecords,
  requireBase,
  identifier,
  json,
  type SyncKnowledgeStore,
  type Transact,
} from './records.ts';
import { bumpIndexRevision, rebuildIndex } from './search.ts';

function getKnowledgeBinding(
  db: DatabaseSync,
  { sessionId, baseId }: Pick<KnowledgeBinding, 'sessionId' | 'baseId'>,
): KnowledgeBinding | null {
  const r = db
    .prepare('SELECT payload FROM session_knowledge_bindings WHERE session_id=? AND base_id=?')
    .get(sessionId, baseId);
  return r ? (JSON.parse(String(r.payload)) as KnowledgeBinding) : null;
}

export function createKnowledgeBases(db: DatabaseSync, transact: Transact) {
  return {
    listKnowledgeBases(input = {}) {
      const args: SQLInputValue[] = [];
      let where = "status<>'deleting'";
      if (!input.includeDisabled) where += " AND status='active'";
      if (input.sessionId) {
        where +=
          " AND base_id IN (SELECT base_id FROM session_knowledge_bindings WHERE session_id=? AND json_extract(payload,'$.revoked')=0)";
        args.push(input.sessionId);
      }
      return pageRecords(db, 'knowledge_bases', 'base_id', where, args, input.cursor, input.limit);
    },
    getKnowledgeBase: (id) => readRecord(db, 'knowledge_bases', 'base_id', id),
    saveKnowledgeBase({ base: b, expectedRevision }) {
      return transact(() => {
        identifier(b.baseId);
        if (
          !b.name.trim() ||
          b.name.length > 256 ||
          b.purpose.length > 4096 ||
          !['active', 'disabled', 'deleting'].includes(b.status)
        )
          fail('knowledge-input', '知识库名称、用途或状态无效');
        const old = readRecord<KnowledgeBase>(db, 'knowledge_bases', 'base_id', b.baseId);
        if ((old?.revision ?? null) !== expectedRevision || b.revision !== (old?.revision ?? 0) + 1)
          fail('knowledge-revision-conflict', '知识库版本冲突');
        db.prepare(
          'INSERT INTO knowledge_bases VALUES(?,?,?,?) ON CONFLICT(base_id) DO UPDATE SET status=excluded.status,revision=excluded.revision,payload=excluded.payload',
        ).run(b.baseId, b.status, b.revision, json(b));
        if (old?.status !== b.status) {
          rebuildIndex(db, b.baseId);
        }
        bumpIndexRevision(db);
        return b;
      });
    },
    getKnowledgeBinding: (input) => getKnowledgeBinding(db, input),
    saveKnowledgeBinding(b) {
      return transact(() => {
        requireBase(db, b.baseId);
        const old = getKnowledgeBinding(db, b);
        if (b.revision !== (old?.revision ?? 0) + 1 || !['read', 'write'].includes(b.access))
          fail('knowledge-binding-conflict', '知识库授权版本无效');
        db.prepare(
          'INSERT INTO session_knowledge_bindings VALUES(?,?,?,?) ON CONFLICT(session_id,base_id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload',
        ).run(b.sessionId, b.baseId, b.revision, json(b));
        return b;
      });
    },
  } satisfies Partial<SyncKnowledgeStore>;
}
