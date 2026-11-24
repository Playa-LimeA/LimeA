import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type {
  KnowledgeSource,
  KnowledgeSourceVersion,
  KnowledgeTextBlock,
  KnowledgePage,
  KnowledgePageRevision,
  KnowledgeCheckpoint,
  KnowledgeTask,
  KnowledgeSearchHit,
} from '../../../shared/contracts/knowledge.ts';
import { fail } from '../errors.ts';
import {
  readRecord,
  requireBase,
  json,
  hash,
  limit,
  type SyncKnowledgeStore,
  type Transact,
} from './records.ts';

export const bumpIndexRevision = (db: DatabaseSync) =>
  db.prepare('UPDATE knowledge_index_state SET revision=revision+1 WHERE id=1').run();
export const writeSearchDocument = (
  db: DatabaseSync,
  id: string,
  baseId: string,
  kind: KnowledgeSearchHit['kind'],
  title: string,
  body: string,
  payload: KnowledgeSearchHit,
) =>
  db
    .prepare(
      'INSERT INTO knowledge_search_documents(document_id,base_id,kind,title,body,payload) VALUES(?,?,?,?,?,?) ON CONFLICT(document_id) DO UPDATE SET title=excluded.title,body=excluded.body,payload=excluded.payload',
    )
    .run(id, baseId, kind, title, body, json(payload));
export const indexSource = (db: DatabaseSync, v: KnowledgeSourceVersion) => {
  db.prepare(
    "DELETE FROM knowledge_search_documents WHERE base_id=? AND kind='source' AND json_extract(payload,'$.versionId') IN (SELECT version_id FROM knowledge_source_versions WHERE source_id=?)",
  ).run(v.baseId, v.sourceId);
  const source = readRecord<KnowledgeSource>(db, 'knowledge_sources', 'source_id', v.sourceId)!;
  if (
    source.status !== 'active' ||
    source.currentVersionId !== v.versionId ||
    requireBase(db, v.baseId).status !== 'active'
  )
    return;
  for (const row of db
    .prepare(
      "SELECT b.payload FROM knowledge_text_blocks b JOIN knowledge_extractions e ON e.extraction_id=b.extraction_id WHERE b.version_id=? AND e.is_current=1 AND e.status IN ('complete','partial') ORDER BY b.ordinal",
    )
    .all(v.versionId)) {
    const b = JSON.parse(String(row.payload)) as KnowledgeTextBlock;
    if (b.status !== 'text') continue;
    writeSearchDocument(db, `source:${b.blockId}`, b.baseId, 'source', source.name, b.text, {
      kind: 'source',
      id: b.blockId,
      baseId: b.baseId,
      title: source.name,
      excerpt: '',
      versionId: b.versionId,
      extractionId: b.extractionId,
      blockId: b.blockId,
    });
  }
};

// The caller holds the transaction that changes the base or requests an explicit rebuild.
export function rebuildIndex(db: DatabaseSync, baseId: string) {
  const b = requireBase(db, baseId);
  db.exec(
    "DROP TABLE IF EXISTS knowledge_search_fts; CREATE VIRTUAL TABLE knowledge_search_fts USING fts5(document_id UNINDEXED,body,tokenize='trigram')",
  );
  db.prepare('DELETE FROM knowledge_search_documents WHERE base_id=?').run(baseId);
  if (b.status === 'active') {
    for (const row of db
      .prepare(
        "SELECT v.payload FROM knowledge_sources s JOIN knowledge_source_versions v ON v.version_id=s.current_version_id WHERE s.base_id=? AND s.status='active'",
      )
      .all(baseId))
      indexSource(db, JSON.parse(String(row.payload)) as KnowledgeSourceVersion);
    for (const row of db
      .prepare('SELECT payload FROM knowledge_pages WHERE base_id=?')
      .all(baseId)) {
      const p = JSON.parse(String(row.payload)) as KnowledgePage;
      const r = readRecord<KnowledgePageRevision>(
        db,
        'knowledge_page_revisions',
        'revision_id',
        p.revisionId,
      )!;
      writeSearchDocument(db, `page:${p.pageId}`, baseId, 'page', p.title, r.content, {
        kind: 'page',
        id: p.pageId,
        baseId,
        title: p.title,
        excerpt: '',
        pageId: p.pageId,
        revisionId: p.revisionId,
      });
    }
    for (const row of db
      .prepare(
        'SELECT c.payload,t.payload task FROM knowledge_checkpoints c JOIN knowledge_tasks t ON t.task_id=c.task_id WHERE c.base_id=?',
      )
      .all(baseId)) {
      const c = JSON.parse(String(row.payload)) as KnowledgeCheckpoint;
      const t = JSON.parse(String(row.task)) as KnowledgeTask;
      writeSearchDocument(
        db,
        `checkpoint:${c.checkpointId}`,
        baseId,
        'checkpoint',
        t.goal,
        c.note,
        {
          kind: 'checkpoint',
          id: c.checkpointId,
          baseId,
          title: t.goal,
          excerpt: '',
          checkpointId: c.checkpointId,
        },
      );
    }
  }
  db.exec(
    'DELETE FROM knowledge_search_fts; INSERT INTO knowledge_search_fts(document_id,body) SELECT document_id,body FROM knowledge_search_documents',
  );
  db.prepare('UPDATE knowledge_index_state SET healthy=1,revision=revision+1 WHERE id=1').run();
}

export function createKnowledgeSearch(db: DatabaseSync, transact: Transact) {
  return {
    searchKnowledge(i) {
      const n = limit(i.limit ?? 8);
      if (!i.baseIds.length || i.baseIds.length > 100 || !i.query.trim() || i.query.length > 256)
        fail('knowledge-search-invalid', '搜索库范围或词项无效');
      const kinds = i.kinds ?? ['source', 'page', 'checkpoint'];
      if (!kinds.length || kinds.some((k) => !['source', 'page', 'checkpoint'].includes(k)))
        fail('knowledge-search-invalid', '搜索类型无效');
      for (const id of i.baseIds) requireBase(db, id);
      const state = db
        .prepare('SELECT revision,healthy FROM knowledge_index_state WHERE id=1')
        .get()!;
      const revision = Number(state.revision);
      if (!state.healthy) fail('knowledge-index-unavailable', '检索索引不可用，需重建');
      try {
        const indexed = Number(db.prepare('SELECT count(*) n FROM knowledge_search_fts').get()!.n);
        const facts = Number(
          db.prepare('SELECT count(*) n FROM knowledge_search_documents').get()!.n,
        );
        if (indexed !== facts) throw new Error('索引内容数量与派生记录不匹配');
      } catch {
        db.prepare('UPDATE knowledge_index_state SET healthy=0 WHERE id=1').run();
        fail('knowledge-index-unavailable', '检索索引不可用，需重建');
      }
      if (i.cursor && i.cursor.revision !== revision)
        fail('knowledge-search-stale', '检索内容已变化，请重新搜索');
      const maxScan = i.scanLimit ?? 200;
      const maxBytes = i.scanBytes ?? 1048576;
      if (
        !Number.isSafeInteger(maxScan) ||
        maxScan < 1 ||
        maxScan > 1000 ||
        !Number.isSafeInteger(maxBytes) ||
        maxBytes < 1 ||
        maxBytes > 4 * 1024 * 1024
      )
        fail('knowledge-limit', '扫描预算无效');
      const query = i.query.trim();
      const signature = hash(
        JSON.stringify([
          [...new Set(i.baseIds)].sort(),
          query,
          [...new Set(kinds)].sort(),
          Boolean(i.historical),
        ]),
      );
      if (i.cursor && !i.cursor.after.startsWith(signature + '.'))
        fail('knowledge-search-cursor-invalid', '检索游标不属于当前词项和库范围');
      const cursorAfter = i.cursor ? i.cursor.after.slice(signature.length + 1) : '';
      const useFts = [...query].length >= 3 && !i.historical;
      const baseMarks = i.baseIds.map(() => '?').join(',');
      const kindMarks = kinds.map(() => '?').join(',');
      const where = `d.base_id IN (${baseMarks}) AND d.kind IN (${kindMarks}) AND b.status='active' AND d.document_id>?`;
      let rows: Iterable<{
        document_id: SQLInputValue;
        body: SQLInputValue;
        payload: SQLInputValue;
      }>;
      try {
        if (i.historical) {
          const facts = `SELECT 'source:'||t.block_id document_id,t.base_id,'source' kind,json_extract(t.payload,'$.text') body,json_object('kind','source','id',t.block_id,'baseId',t.base_id,'title',json_extract(s.payload,'$.name'),'excerpt','','versionId',t.version_id,'extractionId',t.extraction_id,'blockId',t.block_id) payload FROM knowledge_text_blocks t JOIN knowledge_source_versions v ON v.version_id=t.version_id JOIN knowledge_sources s ON s.source_id=v.source_id WHERE v.status='sealed' AND json_extract(t.payload,'$.status')='text' UNION ALL SELECT 'page:'||r.revision_id,r.base_id,'page',json_extract(r.payload,'$.content'),json_object('kind','page','id',r.page_id,'baseId',r.base_id,'title',json_extract(r.payload,'$.title'),'excerpt','','pageId',r.page_id,'revisionId',r.revision_id) FROM knowledge_page_revisions r UNION ALL SELECT document_id,base_id,kind,body,payload FROM knowledge_search_documents WHERE kind='checkpoint'`;
          rows = db
            .prepare(
              `SELECT d.document_id,d.body,d.payload FROM (${facts}) d JOIN knowledge_bases b ON b.base_id=d.base_id WHERE ${where} ORDER BY d.document_id LIMIT ?`,
            )
            .iterate(...i.baseIds, ...kinds, cursorAfter, maxScan + 1) as unknown as typeof rows;
        } else
          rows = db
            .prepare(
              `SELECT d.document_id,d.body,d.payload FROM knowledge_search_documents d JOIN knowledge_bases b ON b.base_id=d.base_id ${useFts ? 'JOIN knowledge_search_fts f ON f.document_id=d.document_id' : ''} WHERE ${where} ${useFts ? 'AND knowledge_search_fts MATCH ?' : ''} ORDER BY d.document_id LIMIT ?`,
            )
            .iterate(
              ...i.baseIds,
              ...kinds,
              cursorAfter,
              ...(useFts ? [`"${query.replaceAll('"', '""')}"`] : []),
              maxScan + 1,
            ) as unknown as typeof rows;
      } catch (error) {
        db.prepare('UPDATE knowledge_index_state SET healthy=0 WHERE id=1').run();
        throw error;
      }
      const items: KnowledgeSearchHit[] = [];
      let scanned = 0;
      let bytes = 0;
      let after = cursorAfter;
      let complete = true;
      let outputBytes = 128;
      for (const row of rows) {
        const body = String(row.body);
        const cost = Buffer.byteLength(body);
        if (scanned >= maxScan || (bytes + cost > maxBytes && scanned > 0) || items.length >= n) {
          complete = false;
          break;
        }
        if (cost > maxBytes && scanned === 0)
          fail(
            'knowledge-search-block-too-large',
            '单块超过搜索字节预算，请扩大预算或重新提取分块',
          );
        scanned++;
        bytes += cost;
        const previousAfter = after;
        after = String(row.document_id);
        const at = body.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
        if (at < 0) continue;
        const hit = JSON.parse(String(row.payload)) as KnowledgeSearchHit;
        hit.excerpt = body.slice(
          Math.max(0, at - 48),
          Math.min(body.length, at + query.length + 160),
        );
        const hitBytes = Buffer.byteLength(json(hit));
        if (outputBytes + hitBytes > 12000) {
          after = previousAfter;
          complete = false;
          break;
        }
        outputBytes += hitBytes;
        items.push(hit);
      }
      return {
        items,
        nextCursor: complete ? null : { revision, after: signature + '.' + after },
        complete,
        scanned,
        revision,
      };
    },
    rebuildKnowledgeIndex(baseId) {
      transact(() => rebuildIndex(db, baseId));
    },
  } satisfies Partial<SyncKnowledgeStore>;
}
