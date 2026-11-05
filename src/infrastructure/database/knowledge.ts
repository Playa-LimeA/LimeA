import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import type { KnowledgeStore } from '../../application/ports/knowledge-store.ts';
import type {
  KnowledgeBase,
  KnowledgeBinding,
  KnowledgeSource,
  KnowledgeSourceVersion,
  KnowledgeExtraction,
  KnowledgeTextBlock,
  KnowledgeManifest,
  KnowledgeManifestEntry,
  KnowledgeRange,
  KnowledgeCitation,
  KnowledgeTask,
  KnowledgeRetrievalReceipt,
  KnowledgeDelivery,
  KnowledgeCheckpoint,
  KnowledgePage,
  KnowledgePageRevision,
  KnowledgeChangeSet,
  KnowledgeSearchHit,
  KnowledgePageResult,
  KnowledgeDeleteImpact,
} from '../../shared/contracts/knowledge.ts';
import { fail } from './errors.ts';

type SyncStore = {
  [K in keyof KnowledgeStore]: (
    ...args: Parameters<KnowledgeStore[K]>
  ) => Awaited<ReturnType<KnowledgeStore[K]>>;
};
const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const json = (value: unknown) => {
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) > 2 * 1024 * 1024) fail('knowledge-limit', '知识记录超过保存上限');
  return text;
};
const identifier = (value: string) => {
  if (typeof value !== 'string' || !value.length || value.length > 192)
    fail('knowledge-input', '知识标识无效');
  return value;
};
const limit = (value = 50) => {
  if (!Number.isSafeInteger(value) || value < 1 || value > 100)
    fail('knowledge-limit', '分页条数须为1至100');
  return value;
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const validOffset = (text: string, offset: number) =>
  Number.isSafeInteger(offset) &&
  offset >= 0 &&
  offset <= text.length &&
  !(
    offset > 0 &&
    offset < text.length &&
    /[\uD800-\uDBFF]/.test(text[offset - 1]!) &&
    /[\uDC00-\uDFFF]/.test(text[offset]!)
  );
const covered = (target: KnowledgeRange, ranges: KnowledgeRange[]) => {
  const sorted = ranges
    .filter(
      (r) =>
        r.versionId === target.versionId &&
        r.extractionId === target.extractionId &&
        r.blockId === target.blockId,
    )
    .sort((a, b) => a.start - b.start);
  let end = target.start;
  for (const r of sorted) {
    if (r.start > end) break;
    end = Math.max(end, r.end);
  }
  return end >= target.end;
};

export function createKnowledgeRepositories(
  db: DatabaseSync,
  transact: <T>(action: () => T) => T,
): SyncStore {
  const get = <T>(table: string, column: string, value: string): T | null => {
    identifier(value);
    const row = db.prepare(`SELECT payload FROM ${table} WHERE ${column}=?`).get(value);
    return row ? (JSON.parse(String(row.payload)) as T) : null;
  };
  const immutable = <T>(table: string, column: string, value: string, record: T): boolean => {
    const prior = get<T>(table, column, value);
    if (!prior) return false;
    if (!same(prior, record)) fail('knowledge-immutable', '已保存记录不能改写');
    return true;
  };
  const base = (baseId: string, write = false): KnowledgeBase => {
    const b = get<KnowledgeBase>('knowledge_bases', 'base_id', baseId);
    if (!b || b.status === 'deleting' || (write && b.status !== 'active'))
      fail('knowledge-base-unavailable', '知识库不可用');
    return b;
  };
  const version = (id: string, sealed = true): KnowledgeSourceVersion => {
    const v = get<KnowledgeSourceVersion>('knowledge_source_versions', 'version_id', id);
    if (!v || (sealed && v.status !== 'sealed'))
      fail('knowledge-source-unavailable', '原文尚未封存或不存在');
    return v;
  };
  const task = (
    id: string,
    generation?: number,
    inputRevision?: number,
    stopping = false,
  ): KnowledgeTask => {
    const t = get<KnowledgeTask>('knowledge_tasks', 'task_id', id);
    if (!t) fail('knowledge-task-missing', '任务不存在');
    base(t.baseId, !stopping);
    if (
      (generation !== undefined && t.generation !== generation) ||
      (inputRevision !== undefined && t.inputRevision !== inputRevision)
    )
      fail('knowledge-task-stale', '任务代次或输入版本已变化');
    return t;
  };
  const writableTask = (id: string, generation: number, inputRevision: number) => {
    const t = task(id, generation, inputRevision);
    if (t.status !== 'active') fail('knowledge-task-inactive', '任务未处于活动状态');
    return t;
  };
  const setTask = (t: KnowledgeTask) => {
    db.prepare(
      'UPDATE knowledge_tasks SET status=?,generation=?,input_revision=?,payload=? WHERE task_id=?',
    ).run(t.status, t.generation, t.inputRevision, json(t), t.taskId);
    db.prepare(
      'INSERT INTO knowledge_task_events(task_id,status,generation,created_at) VALUES(?,?,?,?)',
    ).run(t.taskId, t.status, t.generation, t.updatedAt);
    return t;
  };
  const bump = () =>
    db.prepare('UPDATE knowledge_index_state SET revision=revision+1 WHERE id=1').run();
  const putDoc = (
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
  const indexSource = (v: KnowledgeSourceVersion) => {
    db.prepare(
      "DELETE FROM knowledge_search_documents WHERE base_id=? AND kind='source' AND json_extract(payload,'$.versionId') IN (SELECT version_id FROM knowledge_source_versions WHERE source_id=?)",
    ).run(v.baseId, v.sourceId);
    const source = get<KnowledgeSource>('knowledge_sources', 'source_id', v.sourceId)!;
    if (
      source.status !== 'active' ||
      source.currentVersionId !== v.versionId ||
      base(v.baseId).status !== 'active'
    )
      return;
    for (const row of db
      .prepare(
        "SELECT b.payload FROM knowledge_text_blocks b JOIN knowledge_extractions e ON e.extraction_id=b.extraction_id WHERE b.version_id=? AND e.is_current=1 AND e.status IN ('complete','partial') ORDER BY b.ordinal",
      )
      .all(v.versionId)) {
      const b = JSON.parse(String(row.payload)) as KnowledgeTextBlock;
      if (b.status !== 'text') continue;
      putDoc(`source:${b.blockId}`, b.baseId, 'source', source.name, b.text, {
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
  const page = <T>(
    table: string,
    idColumn: string,
    where: string,
    args: SQLInputValue[],
    cursor: string | undefined,
    size: number | undefined,
  ): KnowledgePageResult<T> => {
    const n = limit(size);
    if (cursor !== undefined) identifier(cursor);
    const rows = db
      .prepare(
        `SELECT ${idColumn} id,payload FROM ${table} WHERE ${where} AND ${idColumn}>? ORDER BY ${idColumn} LIMIT ?`,
      )
      .all(...args, cursor ?? '', n + 1);
    const items = rows.slice(0, n).map((r) => JSON.parse(String(r.payload)) as T);
    return { items, nextCursor: rows.length > n ? String(rows[n - 1]!.id) : null };
  };
  const checkRange = (r: KnowledgeRange, baseId: string, current = false): KnowledgeTextBlock => {
    const b = get<KnowledgeTextBlock>('knowledge_text_blocks', 'block_id', r.blockId);
    if (
      !b ||
      b.baseId !== baseId ||
      b.versionId !== r.versionId ||
      b.extractionId !== r.extractionId ||
      b.status !== 'text' ||
      !validOffset(b.text, r.start) ||
      !validOffset(b.text, r.end) ||
      r.start >= r.end
    )
      fail('knowledge-range-invalid', '来源范围无效');
    const v = version(r.versionId);
    if (current) {
      const s = get<KnowledgeSource>('knowledge_sources', 'source_id', v.sourceId)!;
      const e = get<KnowledgeExtraction>('knowledge_extractions', 'extraction_id', r.extractionId);
      if (
        s.status !== 'active' ||
        s.currentVersionId !== v.versionId ||
        !e?.current ||
        !['complete', 'partial'].includes(e.status)
      )
        fail('knowledge-source-stale', '来源或提取已被替代或停用');
    }
    return b;
  };
  const checkCitation = (c: KnowledgeCitation, baseId: string, current = false) => {
    const b = checkRange(c, baseId, current);
    const v = version(c.versionId);
    if (
      c.baseId !== baseId ||
      c.sourceId !== v.sourceId ||
      c.quote !== b.text.slice(c.start, c.end) ||
      c.quoteHash !== hash(c.quote)
    )
      fail('knowledge-citation-invalid', '引用身份、摘录或摘要不匹配');
  };
  const saveEntry = (e: KnowledgeManifestEntry) => {
    const m = get<KnowledgeManifest>('knowledge_import_manifests', 'manifest_id', e.manifestId);
    if (!m || m.baseId !== e.baseId) fail('knowledge-manifest-invalid', '清单与条目不匹配');
    base(e.baseId, true);
    identifier(e.entryId);
    const old = get<KnowledgeManifestEntry>('knowledge_manifest_entries', 'entry_id', e.entryId);
    if (
      old &&
      (old.manifestId !== e.manifestId || old.path !== e.path || old.identity !== e.identity)
    )
      fail('knowledge-manifest-conflict', '清单条目身份发生变化');
    db.prepare(
      'INSERT INTO knowledge_manifest_entries(entry_id,manifest_id,base_id,status,payload) VALUES(?,?,?,?,?) ON CONFLICT(entry_id) DO UPDATE SET status=excluded.status,payload=excluded.payload',
    ).run(e.entryId, e.manifestId, e.baseId, e.status, json(e));
    return e;
  };
  const markStale = (sourceId: string) => {
    const ids = new Set(
      db
        .prepare('SELECT version_id FROM knowledge_source_versions WHERE source_id=?')
        .all(sourceId)
        .map((r) => String(r.version_id)),
    );
    for (const row of db.prepare('SELECT payload FROM knowledge_pages').all()) {
      const p = JSON.parse(String(row.payload)) as KnowledgePage;
      const r = get<KnowledgePageRevision>(
        'knowledge_page_revisions',
        'revision_id',
        p.revisionId,
      )!;
      if (r.citations.some((c) => ids.has(c.versionId))) {
        p.stale = true;
        db.prepare('UPDATE knowledge_pages SET payload=? WHERE page_id=?').run(json(p), p.pageId);
      }
    }
  };
  interface DeleteIntent {
    baseId: string;
    keepHumanPages: boolean;
    now: number;
    impact: KnowledgeDeleteImpact;
    base: KnowledgeBase;
    status: 'pending' | 'completed';
  }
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
      bump();
      return impact;
    });
  };
  const methods: SyncStore = {
    listKnowledgeBases(input = {}) {
      const args: SQLInputValue[] = [];
      let where = "status<>'deleting'";
      if (!input.includeDisabled) where += " AND status='active'";
      if (input.sessionId) {
        where +=
          " AND base_id IN (SELECT base_id FROM session_knowledge_bindings WHERE session_id=? AND json_extract(payload,'$.revoked')=0)";
        args.push(input.sessionId);
      }
      return page('knowledge_bases', 'base_id', where, args, input.cursor, input.limit);
    },
    getKnowledgeBase: (id) => get('knowledge_bases', 'base_id', id),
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
        const old = get<KnowledgeBase>('knowledge_bases', 'base_id', b.baseId);
        if ((old?.revision ?? null) !== expectedRevision || b.revision !== (old?.revision ?? 0) + 1)
          fail('knowledge-revision-conflict', '知识库版本冲突');
        db.prepare(
          'INSERT INTO knowledge_bases VALUES(?,?,?,?) ON CONFLICT(base_id) DO UPDATE SET status=excluded.status,revision=excluded.revision,payload=excluded.payload',
        ).run(b.baseId, b.status, b.revision, json(b));
        if (old?.status !== b.status) {
          methods.rebuildKnowledgeIndex(b.baseId);
        }
        bump();
        return b;
      });
    },
    getKnowledgeBinding({ sessionId, baseId }) {
      const r = db
        .prepare('SELECT payload FROM session_knowledge_bindings WHERE session_id=? AND base_id=?')
        .get(sessionId, baseId);
      return r ? (JSON.parse(String(r.payload)) as KnowledgeBinding) : null;
    },
    saveKnowledgeBinding(b) {
      return transact(() => {
        base(b.baseId);
        const old = methods.getKnowledgeBinding(b);
        if (b.revision !== (old?.revision ?? 0) + 1 || !['read', 'write'].includes(b.access))
          fail('knowledge-binding-conflict', '知识库授权版本无效');
        db.prepare(
          'INSERT INTO session_knowledge_bindings VALUES(?,?,?,?) ON CONFLICT(session_id,base_id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload',
        ).run(b.sessionId, b.baseId, b.revision, json(b));
        return b;
      });
    },
    saveKnowledgeManifest({ manifest: m, entries, expectedRevision }) {
      return transact(() => {
        base(m.baseId, true);
        const old = get<KnowledgeManifest>(
          'knowledge_import_manifests',
          'manifest_id',
          m.manifestId,
        );
        if (
          (old?.revision ?? null) !== expectedRevision ||
          m.revision !== (old?.revision ?? 0) + 1 ||
          (old &&
            (old.baseId !== m.baseId ||
              old.rootPath !== m.rootPath ||
              old.rootIdentity !== m.rootIdentity))
        )
          fail('knowledge-manifest-conflict', '清单版本或扫描根冲突');
        if (entries.length > 100) fail('knowledge-limit', '单批清单超过100条');
        db.prepare(
          'INSERT INTO knowledge_import_manifests VALUES(?,?,?,?,?) ON CONFLICT(manifest_id) DO UPDATE SET status=excluded.status,revision=excluded.revision,payload=excluded.payload',
        ).run(m.manifestId, m.baseId, m.status, m.revision, json(m));
        for (const e of entries) {
          if (e.manifestId !== m.manifestId) fail('knowledge-manifest-invalid', '条目不属于本清单');
          saveEntry(e);
        }
        return m;
      });
    },
    getKnowledgeManifestEntry: (id) => get('knowledge_manifest_entries', 'entry_id', id),
    getKnowledgeManifest: (id) => get('knowledge_import_manifests', 'manifest_id', id),
    listKnowledgeManifests: (i) =>
      page('knowledge_import_manifests', 'manifest_id', 'base_id=?', [i.baseId], i.cursor, i.limit),
    listKnowledgeManifestEntries: (i) =>
      page(
        'knowledge_manifest_entries',
        'entry_id',
        `manifest_id=?${i.status ? ' AND status=?' : ''}`,
        i.status ? [i.manifestId, i.status] : [i.manifestId],
        i.cursor,
        i.limit,
      ),
    saveKnowledgeManifestEntry: (e) => transact(() => saveEntry(e)),
    beginKnowledgeSource({ source: s, version: v }) {
      return transact(() => {
        base(s.baseId, true);
        identifier(s.sourceId);
        identifier(v.versionId);
        if (
          v.baseId !== s.baseId ||
          v.sourceId !== s.sourceId ||
          v.status !== 'staging' ||
          !Number.isSafeInteger(v.byteLength) ||
          v.byteLength < 0 ||
          v.byteLength > 50 * 1024 * 1024 ||
          !['text', 'markdown', 'pdf'].includes(v.format)
        )
          fail('knowledge-source-invalid', '原文暂存身份或大小无效');
        const op = db
          .prepare(
            'SELECT payload FROM knowledge_source_versions WHERE base_id=? AND operation_key=?',
          )
          .get(v.baseId, v.operationKey);
        if (op) {
          const prior = JSON.parse(String(op.payload)) as KnowledgeSourceVersion;
          if (
            prior.fingerprint !== v.fingerprint ||
            prior.sourceId !== v.sourceId ||
            prior.versionId !== v.versionId
          )
            fail('knowledge-operation-conflict', '相同操作键的输入发生变化');
          if (prior.status === 'failed') {
            const retry: KnowledgeSourceVersion = {
              ...prior,
              status: 'staging',
              error: null,
              sealedAt: null,
            };
            db.prepare(
              'UPDATE knowledge_source_versions SET status=?,payload=? WHERE version_id=?',
            ).run('staging', json(retry), prior.versionId);
            return retry;
          }
          return prior;
        }
        const prior = get<KnowledgeSource>('knowledge_sources', 'source_id', s.sourceId);
        if (prior && prior.baseId !== s.baseId) fail('knowledge-source-invalid', '素材跨库');
        const next: KnowledgeSourceVersion = {
          ...v,
          previousVersionId: prior?.currentVersionId ?? null,
        };
        if (!prior)
          db.prepare('INSERT INTO knowledge_sources VALUES(?,?,?,?,?)').run(
            s.sourceId,
            s.baseId,
            null,
            s.status,
            json({ ...s, currentVersionId: null }),
          );
        db.prepare('INSERT INTO knowledge_source_versions VALUES(?,?,?,?,?,?,?)').run(
          v.versionId,
          v.sourceId,
          v.baseId,
          v.status,
          v.operationKey,
          v.fingerprint,
          json(next),
        );
        return next;
      });
    },
    writeKnowledgeSourceBytes({ versionId, ordinal, bytes }) {
      transact(() => {
        const v = version(versionId, false);
        base(v.baseId, true);
        if (
          v.status !== 'staging' ||
          !Number.isSafeInteger(ordinal) ||
          ordinal < 0 ||
          !(bytes instanceof Uint8Array) ||
          !bytes.byteLength ||
          bytes.byteLength > 262144
        )
          fail('knowledge-source-invalid', '分片状态、序号或大小无效');
        const prior = db
          .prepare('SELECT bytes FROM knowledge_source_bytes WHERE version_id=? AND ordinal=?')
          .get(versionId, ordinal);
        if (prior) {
          if (!Buffer.from(prior.bytes as Uint8Array).equals(Buffer.from(bytes)))
            fail('knowledge-immutable', '分片不可改写');
          return;
        }
        const size = Number(
          db
            .prepare(
              'SELECT coalesce(sum(length(bytes)),0) n FROM knowledge_source_bytes WHERE version_id=?',
            )
            .get(versionId)!.n,
        );
        if (size + bytes.length > v.byteLength) fail('knowledge-limit', '分片超过声明原文大小');
        db.prepare('INSERT INTO knowledge_source_bytes VALUES(?,?,?)').run(
          versionId,
          ordinal,
          bytes,
        );
      });
    },
    sealKnowledgeSource({ versionId, hash: expected, now }) {
      return transact(() => {
        const v = version(versionId, false);
        base(v.baseId, true);
        if (v.status === 'sealed') {
          if (v.hash !== expected) fail('knowledge-operation-conflict', '原文摘要冲突');
          return v;
        }
        if (v.status !== 'staging' || !/^[a-f0-9]{64}$/.test(expected))
          fail('knowledge-source-invalid', '原文状态或摘要无效');
        const digest = createHash('sha256');
        let total = 0;
        let ordinal = 0;
        for (const row of db
          .prepare(
            'SELECT ordinal,bytes FROM knowledge_source_bytes WHERE version_id=? ORDER BY ordinal',
          )
          .iterate(versionId)) {
          if (Number(row.ordinal) !== ordinal++)
            fail('knowledge-source-incomplete', '原文分片缺失');
          const bytes = row.bytes as Uint8Array;
          digest.update(bytes);
          total += bytes.length;
        }
        if (total !== v.byteLength || digest.digest('hex') !== expected)
          fail('knowledge-source-incomplete', '原文字节数或摘要校验失败');
        const next: KnowledgeSourceVersion = {
          ...v,
          hash: expected,
          status: 'sealed',
          sealedAt: now,
          error: null,
        };
        db.prepare(
          'UPDATE knowledge_source_versions SET status=?,payload=? WHERE version_id=?',
        ).run(next.status, json(next), versionId);
        const s = get<KnowledgeSource>('knowledge_sources', 'source_id', v.sourceId)!;
        if (s.status !== 'active' || s.currentVersionId !== (v.previousVersionId ?? null))
          fail('knowledge-source-stale', '来源在保存期间已更新或停用，迟到原文不能覆盖当前版本');
        if (s.currentVersionId && s.currentVersionId !== versionId) markStale(s.sourceId);
        const source = { ...s, currentVersionId: versionId, updatedAt: now };
        db.prepare(
          'UPDATE knowledge_sources SET current_version_id=?,payload=? WHERE source_id=?',
        ).run(versionId, json(source), s.sourceId);
        indexSource(next);
        bump();
        return next;
      });
    },
    failKnowledgeSource({ versionId, error, now }) {
      transact(() => {
        const v = version(versionId, false);
        if (v.status === 'sealed') fail('knowledge-immutable', '已封存原文不可改写');
        const next = { ...v, status: 'failed', error: error.slice(0, 2048), sealedAt: now };
        db.prepare(
          'UPDATE knowledge_source_versions SET status=?,payload=? WHERE version_id=?',
        ).run('failed', json(next), versionId);
      });
    },
    getKnowledgeSource: (id) => get('knowledge_sources', 'source_id', id),
    updateKnowledgeSourceStatus({ sourceId, status, now }) {
      return transact(() => {
        const s = get<KnowledgeSource>('knowledge_sources', 'source_id', sourceId);
        if (!s) fail('knowledge-source-missing', '素材不存在');
        base(s.baseId, true);
        if (!['active', 'disabled'].includes(status)) fail('knowledge-input', '素材状态无效');
        const next = { ...s, status, updatedAt: now };
        db.prepare('UPDATE knowledge_sources SET status=?,payload=? WHERE source_id=?').run(
          status,
          json(next),
          sourceId,
        );
        if (status === 'disabled') markStale(sourceId);
        if (s.currentVersionId) indexSource(version(s.currentVersionId));
        bump();
        return next;
      });
    },
    getKnowledgeSourceVersion: (id) => get('knowledge_source_versions', 'version_id', id),
    listKnowledgeSources: (i) =>
      page('knowledge_sources', 'source_id', 'base_id=?', [i.baseId], i.cursor, i.limit),
    listKnowledgeSourceVersions: (i) =>
      page(
        'knowledge_source_versions',
        'version_id',
        'source_id=?',
        [i.sourceId],
        i.cursor,
        i.limit,
      ),
    readKnowledgeSourceBytes({ versionId, offset, length }) {
      const v = version(versionId);
      base(v.baseId);
      if (
        !Number.isSafeInteger(offset) ||
        !Number.isSafeInteger(length) ||
        offset < 0 ||
        length < 1 ||
        length > 1048576 ||
        offset > v.byteLength
      )
        fail('knowledge-range-invalid', '原文字节读取范围无效');
      let seen = 0;
      const result: Uint8Array[] = [];
      const end = Math.min(offset + length, v.byteLength);
      for (const row of db
        .prepare('SELECT bytes FROM knowledge_source_bytes WHERE version_id=? ORDER BY ordinal')
        .iterate(versionId)) {
        const b = row.bytes as Uint8Array;
        const next = seen + b.length;
        if (next > offset && seen < end)
          result.push(b.slice(Math.max(0, offset - seen), Math.min(b.length, end - seen)));
        seen = next;
        if (seen >= end) break;
      }
      return Buffer.concat(result);
    },
    saveKnowledgeExtraction({ extraction: e, blocks }) {
      return transact(() => {
        const v = version(e.versionId);
        base(v.baseId, true);
        if (e.baseId !== v.baseId || blocks.length > 100)
          fail('knowledge-extraction-invalid', '提取身份或批次无效');
        const old = get<KnowledgeExtraction>(
          'knowledge_extractions',
          'extraction_id',
          e.extractionId,
        );
        if (
          old &&
          (old.versionId !== e.versionId ||
            old.extractor !== e.extractor ||
            (old.status !== 'extracting' && !same(old, e)))
        )
          fail('knowledge-immutable', '已封存提取不可改写');
        if (e.current && !['complete', 'partial'].includes(e.status))
          fail('knowledge-extraction-invalid', '未完成提取不可启用');
        if (e.current) {
          for (const row of db
            .prepare(
              'SELECT payload FROM knowledge_extractions WHERE version_id=? AND is_current=1 AND extraction_id<>?',
            )
            .all(e.versionId, e.extractionId)) {
            const prev = JSON.parse(String(row.payload)) as KnowledgeExtraction;
            prev.current = false;
            markStale(v.sourceId);
            db.prepare(
              'UPDATE knowledge_extractions SET is_current=0,payload=? WHERE extraction_id=?',
            ).run(json(prev), prev.extractionId);
          }
        }
        db.prepare(
          'INSERT INTO knowledge_extractions VALUES(?,?,?,?,?,?) ON CONFLICT(extraction_id) DO UPDATE SET status=excluded.status,is_current=excluded.is_current,payload=excluded.payload',
        ).run(e.extractionId, e.versionId, e.baseId, e.status, Number(e.current), json(e));
        for (const b of blocks) {
          if (
            b.baseId !== e.baseId ||
            b.versionId !== e.versionId ||
            b.extractionId !== e.extractionId ||
            !Number.isSafeInteger(b.ordinal) ||
            b.ordinal < 0 ||
            Buffer.byteLength(b.text) > 2 * 1024 * 1024
          )
            fail('knowledge-block-invalid', '提取块身份或长度无效');
          if (immutable('knowledge_text_blocks', 'block_id', b.blockId, b)) continue;
          if (old && old.status !== 'extracting')
            fail('knowledge-immutable', '已封存提取不可增加块');
          const tail = db
            .prepare(
              'SELECT ordinal,char_end FROM knowledge_text_blocks WHERE extraction_id=? ORDER BY ordinal DESC LIMIT 1',
            )
            .get(e.extractionId);
          if (b.ordinal !== (tail ? Number(tail.ordinal) + 1 : 0))
            fail('knowledge-block-invalid', '提取块序号必须连续');
          const charStart = tail ? Number(tail.char_end) : 0;
          const charEnd = charStart + (b.status === 'text' ? b.text.length + 1 : 0);
          db.prepare('INSERT INTO knowledge_text_blocks VALUES(?,?,?,?,?,?,?,?)').run(
            b.blockId,
            b.extractionId,
            b.versionId,
            b.baseId,
            b.ordinal,
            charStart,
            charEnd,
            json(b),
          );
        }
        indexSource(v);
        bump();
        return e;
      });
    },
    getKnowledgeExtraction: (id) => get('knowledge_extractions', 'extraction_id', id),
    listKnowledgeExtractions(id) {
      return db
        .prepare(
          'SELECT payload FROM knowledge_extractions WHERE version_id=? ORDER BY extraction_id',
        )
        .all(id)
        .map((r) => JSON.parse(String(r.payload)) as KnowledgeExtraction);
    },
    getKnowledgeTextBlock: (id) => get('knowledge_text_blocks', 'block_id', id),
    listKnowledgeTextBlocks(i) {
      const n = limit(i.limit);
      let after = -1;
      if (i.cursor) {
        const b = get<KnowledgeTextBlock>('knowledge_text_blocks', 'block_id', i.cursor);
        if (!b || b.extractionId !== i.extractionId)
          fail('knowledge-cursor-invalid', '文本块游标不属于该提取');
        after = b.ordinal;
      }
      const rows = db
        .prepare(
          'SELECT block_id,payload FROM knowledge_text_blocks WHERE extraction_id=? AND ordinal>? ORDER BY ordinal LIMIT ?',
        )
        .all(i.extractionId, after, n + 1);
      return {
        items: rows.slice(0, n).map((r) => JSON.parse(String(r.payload)) as KnowledgeTextBlock),
        nextCursor: rows.length > n ? String(rows[n - 1]!.block_id) : null,
      };
    },
    createKnowledgeTask(t) {
      return transact(() => {
        base(t.baseId, true);
        if (immutable('knowledge_tasks', 'task_id', t.taskId, t)) return t;
        if (t.generation < 1 || t.inputRevision < 1 || !['pending', 'active'].includes(t.status))
          fail('knowledge-task-invalid', '任务初始状态无效');
        for (const r of t.ranges) checkRange(r, t.baseId, true);
        for (const id of t.versionIds)
          if (version(id).baseId !== t.baseId) fail('knowledge-task-invalid', '任务来源跨库');
        db.prepare('INSERT INTO knowledge_tasks VALUES(?,?,?,?,?,?,?)').run(
          t.taskId,
          t.baseId,
          t.sessionId,
          t.status,
          t.generation,
          t.inputRevision,
          json(t),
        );
        return setTask(t);
      });
    },
    getKnowledgeTask: (id) => get('knowledge_tasks', 'task_id', id),
    listKnowledgeTasks: (i) =>
      page('knowledge_tasks', 'task_id', 'base_id=?', [i.baseId], i.cursor, i.limit),
    updateKnowledgeTask({ task: t, expectedGeneration, expectedInputRevision }) {
      return transact(() => {
        const stopping = t.status === 'paused' || t.status === 'cancelled';
        const old = task(t.taskId, expectedGeneration, expectedInputRevision, stopping);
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
        if (!stopping) for (const r of t.ranges) checkRange(r, t.baseId, true);
        return setTask(t);
      });
    },
    finishKnowledgeTask({ taskId, generation, now }) {
      return transact(() => {
        const t = task(taskId, generation);
        const issues: string[] = [];
        if (['cancelled', 'paused'].includes(t.status))
          fail('knowledge-task-inactive', '任务已取消或暂停');
        const checkpoints = db
          .prepare('SELECT payload FROM knowledge_checkpoints WHERE task_id=?')
          .all(taskId)
          .map((r) => JSON.parse(String(r.payload)) as KnowledgeCheckpoint)
          .filter((c) => c.inputRevision === t.inputRevision);
        const ranges = checkpoints.flatMap((c) => c.ranges);
        const uncovered = t.ranges.filter((r) => !covered(r, ranges));
        if (!t.ranges.length) issues.push('任务尚未固定可提取处理范围');
        for (const id of t.manifestIds) {
          const m = methods.getKnowledgeManifest(id);
          if (!m || m.status !== 'scanned') issues.push(`清单未扫描完成：${id}`);
          const pending = db
            .prepare(
              "SELECT count(*) n FROM knowledge_manifest_entries WHERE manifest_id=? AND status IN ('pending','importing','failed')",
            )
            .get(id)!;
          if (Number(pending.n)) issues.push(`清单仍有未处理或失败项：${id}`);
        }
        for (const id of t.versionIds) {
          const v = methods.getKnowledgeSourceVersion(id);
          if (!v || v.status !== 'sealed') issues.push(`来源未封存：${id}`);
          const logical = v ? methods.getKnowledgeSource(v.sourceId) : null;
          if (!logical || logical.status !== 'active' || logical.currentVersionId !== id)
            issues.push('任务来源已停用或被替代：' + id);
          const ex = v ? methods.listKnowledgeExtractions(id).find((e) => e.current) : null;
          if (!ex || !['complete', 'partial'].includes(ex.status))
            issues.push(`来源未完成提取：${id}`);
          if (ex && !t.exclusions.length)
            for (const row of db
              .prepare('SELECT payload FROM knowledge_text_blocks WHERE extraction_id=?')
              .iterate(ex.extractionId)) {
              const block = JSON.parse(String(row.payload)) as KnowledgeTextBlock;
              if (
                block.status === 'text' &&
                block.text.length &&
                !covered(
                  {
                    versionId: id,
                    extractionId: ex.extractionId,
                    blockId: block.blockId,
                    start: 0,
                    end: block.text.length,
                  },
                  t.ranges,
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
          .all(taskId)) {
          const c = JSON.parse(String(row.payload)) as KnowledgeChangeSet;
          if (c.inputRevision === t.inputRevision) issues.push(`页面变更未发布：${c.changeSetId}`);
        }
        const hasPublished = Boolean(
          db
            .prepare(
              "SELECT 1 FROM knowledge_change_sets WHERE task_id=? AND status='published' AND json_extract(payload,'$.inputRevision')=? LIMIT 1",
            )
            .get(t.taskId, t.inputRevision),
        );
        for (const c of checkpoints)
          if (!c.pageIds.length && !c.noNewContentReason && !hasPublished)
            issues.push(`成果尚未关联正式页面或说明原因：${c.checkpointId}`);
        const next: KnowledgeTask = {
          ...t,
          status: issues.length ? 'needs-attention' : t.exclusions.length ? 'partial' : 'completed',
          issues,
          updatedAt: now,
        };
        setTask(next);
        return { task: next, issues, uncovered };
      });
    },
    saveKnowledgeReceipt(r) {
      return transact(() => {
        base(r.baseId);
        if (immutable('knowledge_retrieval_receipts', 'receipt_id', r.receiptId, r)) return r;
        if (Buffer.byteLength(r.content) > 24576 || r.ranges.length > 100)
          fail('knowledge-limit', '读取回执超过预算');
        if (r.taskId) {
          const t = task(r.taskId);
          if (t.baseId !== r.baseId || t.sessionId !== r.sessionId)
            fail('knowledge-receipt-invalid', '读取回执与任务归属不符');
        }
        if (r.runId) {
          const run = db.prepare('SELECT session_id FROM runs WHERE run_id=?').get(r.runId);
          if (!run || run.session_id !== r.sessionId)
            fail('knowledge-receipt-invalid', '读取回执与运行不符');
        }
        for (const range of r.ranges) checkRange(range, r.baseId);
        for (const c of r.citations) checkCitation(c, r.baseId);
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
          const p = methods.getKnowledgePage({ pageId: r.pageId, revisionId: r.revisionId });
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
          const p = r.checkpointId ? methods.getKnowledgeCheckpoint(r.checkpointId) : null;
          if (
            !p ||
            p.baseId !== r.baseId ||
            !p.note.includes(r.content) ||
            r.citations.some((c) => !p.citations.some((pc) => same(pc, c)))
          )
            fail('knowledge-receipt-invalid', '检查点回执与实际笔记不匹配');
        }
        if (r.kind === 'page') {
          const p = methods.getKnowledgePage({ pageId: r.pageId!, revisionId: r.revisionId! })!;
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
    getKnowledgeReceipt: (id) => get('knowledge_retrieval_receipts', 'receipt_id', id),
    listKnowledgeReceipts: (i) =>
      page('knowledge_retrieval_receipts', 'receipt_id', 'run_id=?', [i.runId], i.cursor, i.limit),
    recordKnowledgeDelivery(d) {
      transact(() => {
        const r = methods.getKnowledgeReceipt(d.receiptId);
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
          checkRange(range, r.baseId);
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
        const t = writableTask(c.taskId, c.generation, c.inputRevision);
        if (
          c.baseId !== t.baseId ||
          Buffer.byteLength(c.note) > 12288 ||
          !c.ranges.length ||
          (!c.note.trim() && !c.noNewContentReason)
        )
          fail('knowledge-checkpoint-invalid', '检查点缺少负责范围或笔记');
        const supplied: KnowledgeRange[] = [];
        for (const rid of c.receiptIds) {
          const r = methods.getKnowledgeReceipt(rid);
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
          checkRange(range, c.baseId, true);
          if (!covered(range, t.ranges) || !covered(range, supplied))
            fail('knowledge-checkpoint-unprovided', '负责范围未进入有确认响应的真实模型请求');
        }
        for (const p of c.parentCheckpointIds) {
          const parent = methods.getKnowledgeCheckpoint(p);
          if (!parent || parent.baseId !== c.baseId)
            fail('knowledge-checkpoint-invalid', '父成果不存在或跨库');
        }
        for (const citation of c.citations) {
          checkCitation(citation, c.baseId, true);
          if (!covered(citation, supplied))
            fail('knowledge-checkpoint-unprovided', '证据未提供给有确认响应的模型请求');
        }
        for (const id of c.pageIds) {
          const p = get<KnowledgePage>('knowledge_pages', 'page_id', id);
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
        putDoc(`checkpoint:${c.checkpointId}`, c.baseId, 'checkpoint', t.goal, c.note, {
          kind: 'checkpoint',
          id: c.checkpointId,
          baseId: c.baseId,
          title: t.goal,
          excerpt: '',
          checkpointId: c.checkpointId,
        });
        bump();
        return c;
      });
    },
    getKnowledgeCheckpoint: (id) => get('knowledge_checkpoints', 'checkpoint_id', id),
    listKnowledgeCheckpoints: (i) =>
      page('knowledge_checkpoints', 'checkpoint_id', 'task_id=?', [i.taskId], i.cursor, i.limit),
    stageKnowledgeChangeSet(c) {
      return transact(() => {
        const t = writableTask(c.taskId, c.generation, c.inputRevision);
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
          for (const citation of p.citations) checkCitation(citation, c.baseId);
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
    getKnowledgeChangeSet: (id) => get('knowledge_change_sets', 'change_set_id', id),
    listKnowledgeChangeSets: (i) =>
      page('knowledge_change_sets', 'change_set_id', 'task_id=?', [i.taskId], i.cursor, i.limit),
    publishKnowledgeChangeSet({ changeSetId, approveReview, now }) {
      return transact(() => {
        const c = methods.getKnowledgeChangeSet(changeSetId);
        if (!c) fail('knowledge-change-missing', '变更组不存在');
        base(c.baseId, true);
        if (c.status === 'published') return c;
        const t = writableTask(c.taskId, c.generation, c.inputRevision);
        const conflict = (message: string, status: 'conflict' | 'review' = 'conflict') => {
          const next: KnowledgeChangeSet = { ...c, status, error: message, updatedAt: now };
          db.prepare(
            'UPDATE knowledge_change_sets SET status=?,payload=? WHERE change_set_id=?',
          ).run(status, json(next), c.changeSetId);
          return next;
        };
        for (const id of t.versionIds) {
          const v = methods.getKnowledgeSourceVersion(id);
          const source = v ? methods.getKnowledgeSource(v.sourceId) : null;
          if (
            !v ||
            v.status !== 'sealed' ||
            !source ||
            source.status !== 'active' ||
            source.currentVersionId !== id
          )
            return conflict('任务来源已停用或被新版本替代');
        }
        for (const id of new Set(t.ranges.map((r) => r.extractionId))) {
          const e = methods.getKnowledgeExtraction(id);
          if (!e?.current) return conflict('任务提取版本已被替代');
        }
        const supplied: KnowledgeRange[] = [];
        for (const row of db
          .prepare(
            "SELECT r.payload receipt,d.payload delivery FROM knowledge_retrieval_receipts r JOIN knowledge_deliveries d ON d.receipt_id=r.receipt_id JOIN model_attempts a ON a.attempt_id=d.attempt_id WHERE r.task_id=? AND r.session_id=? AND a.status='succeeded'",
          )
          .iterate(t.taskId, t.sessionId)) {
          const receipt = JSON.parse(String(row.receipt)) as KnowledgeRetrievalReceipt;
          const delivery = JSON.parse(String(row.delivery)) as KnowledgeDelivery;
          if (!delivery.bodyIncluded) continue;
          supplied.push(...delivery.ranges);
          if (receipt.kind === 'page' || receipt.kind === 'checkpoint')
            supplied.push(...receipt.citations);
        }
        for (const row of db
          .prepare('SELECT payload FROM knowledge_checkpoints WHERE task_id=?')
          .iterate(t.taskId)) {
          const cp = JSON.parse(String(row.payload)) as KnowledgeCheckpoint;
          if (cp.inputRevision === t.inputRevision) supplied.push(...cp.citations);
        }
        const ids = new Set(c.candidates.map((p) => p.pageId));
        for (const p of c.candidates) {
          const old = get<KnowledgePage>('knowledge_pages', 'page_id', p.pageId);
          if ((old?.revisionId ?? null) !== p.expectedRevision || (old && old.baseId !== c.baseId))
            return conflict('页面基准版本冲突');
          if (old?.maintenance === 'human' && !approveReview)
            return conflict('页面受人工维护保护', 'review');
          if (old && !approveReview) {
            const receipts = db
              .prepare(
                "SELECT r.payload FROM knowledge_retrieval_receipts r JOIN knowledge_deliveries d ON d.receipt_id=r.receipt_id JOIN model_attempts a ON a.attempt_id=d.attempt_id WHERE r.task_id=? AND a.status='succeeded' AND json_extract(d.payload,'$.bodyIncluded')=1",
              )
              .all(t.taskId)
              .map((r) => JSON.parse(String(r.payload)) as KnowledgeRetrievalReceipt);
            const revision = get<KnowledgePageRevision>(
              'knowledge_page_revisions',
              'revision_id',
              old.revisionId,
            )!;
            const spans = receipts
              .filter((r) => r.pageId === p.pageId && r.revisionId === old.revisionId)
              .map(
                (r) =>
                  r.pageRange ?? {
                    start: 0,
                    end: r.content === revision.content ? revision.content.length : 0,
                    totalLength: revision.content.length,
                  },
              )
              .sort((a, b) => a.start - b.start);
            let suppliedEnd = 0;
            for (const span of spans) {
              if (span.start > suppliedEnd) break;
              suppliedEnd = Math.max(suppliedEnd, span.end);
            }
            if (suppliedEnd < revision.content.length)
              return conflict('更新前未向真实模型请求提供完整旧页');
          }
          for (const citation of p.citations) {
            try {
              checkCitation(citation, c.baseId, true);
              if (!covered(citation, supplied))
                return conflict('引用证据未提供给成功模型请求或已接受成果');
            } catch {
              return conflict('页面来源已变化或引用无效');
            }
          }
          for (const id of p.links) {
            const linked = get<KnowledgePage>('knowledge_pages', 'page_id', id);
            if (!ids.has(id) && (!linked || linked.baseId !== c.baseId))
              return conflict('页面链接不存在或跨库');
          }
        }
        const revisions: string[] = [];
        for (const p of c.candidates) {
          const old = get<KnowledgePage>('knowledge_pages', 'page_id', p.pageId);
          const revisionId = randomUUID();
          const r: KnowledgePageRevision = {
            revisionId,
            pageId: p.pageId,
            baseId: c.baseId,
            title: p.title,
            content: p.content,
            citations: p.citations,
            links: p.links,
            author: 'model',
            taskId: c.taskId,
            createdAt: now,
          };
          const record: KnowledgePage = {
            pageId: p.pageId,
            baseId: c.baseId,
            title: p.title,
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
            p.pageId,
            c.baseId,
            json(r),
          );
          putDoc(`page:${p.pageId}`, c.baseId, 'page', p.title, p.content, {
            kind: 'page',
            id: p.pageId,
            baseId: c.baseId,
            title: p.title,
            excerpt: '',
            pageId: p.pageId,
            revisionId,
          });
          revisions.push(revisionId);
        }
        for (const row of db
          .prepare(
            "SELECT payload FROM knowledge_change_sets WHERE task_id=? AND change_set_id<>? AND status IN ('draft','conflict','review')",
          )
          .all(c.taskId, c.changeSetId)) {
          const old = JSON.parse(String(row.payload)) as KnowledgeChangeSet;
          if (
            old.inputRevision === c.inputRevision &&
            old.generation <= c.generation &&
            old.candidates.every((p) => ids.has(p.pageId))
          ) {
            const replaced: KnowledgeChangeSet = {
              ...old,
              status: 'superseded',
              error: '已由变更组 ' + c.changeSetId + ' 替代',
              updatedAt: now,
            };
            db.prepare(
              'UPDATE knowledge_change_sets SET status=?,payload=? WHERE change_set_id=?',
            ).run('superseded', json(replaced), old.changeSetId);
          }
        }
        const next: KnowledgeChangeSet = {
          ...c,
          status: 'published',
          revisionIds: revisions,
          error: null,
          updatedAt: now,
        };
        db.prepare('UPDATE knowledge_change_sets SET status=?,payload=? WHERE change_set_id=?').run(
          'published',
          json(next),
          c.changeSetId,
        );
        bump();
        return next;
      });
    },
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
            base(c.baseId);
            checkCitation(c, c.baseId);
            return c;
          } catch {
            return null;
          }
        }
      }
      return null;
    },
    saveKnowledgeHumanPage(i) {
      return transact(() => {
        base(i.baseId, true);
        const old = get<KnowledgePage>('knowledge_pages', 'page_id', i.pageId);
        if (!old || old.baseId !== i.baseId || old.revisionId !== i.expectedRevision)
          fail('knowledge-revision-conflict', '页面版本冲突');
        if (Buffer.byteLength(i.content) > 40000 || i.citations.length > 100)
          fail('knowledge-limit', '页面内容超过上限');
        for (const c of i.citations) checkCitation(c, i.baseId);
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
        putDoc(`page:${p.pageId}`, p.baseId, 'page', p.title, revision.content, {
          kind: 'page',
          id: p.pageId,
          baseId: p.baseId,
          title: p.title,
          excerpt: '',
          pageId: p.pageId,
          revisionId: p.revisionId,
        });
        bump();
        return revision;
      });
    },
    listKnowledgePages: (i) =>
      page('knowledge_pages', 'page_id', 'base_id=?', [i.baseId], i.cursor, i.limit),
    listKnowledgePageVersions: (i) =>
      page('knowledge_page_revisions', 'revision_id', 'page_id=?', [i.pageId], i.cursor, i.limit),
    readKnowledgeTextRange({ extractionId, offset, maxBytes }) {
      const e = get<KnowledgeExtraction>('knowledge_extractions', 'extraction_id', extractionId);
      if (!e) fail('knowledge-extraction-missing', '提取不存在');
      base(e.baseId);
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(maxBytes) ||
        maxBytes < 1 ||
        maxBytes > 24576
      )
        fail('knowledge-range-invalid', '文本读取范围无效');
      const totalChars = Number(
        db
          .prepare(
            'SELECT coalesce(max(char_end),0) n FROM knowledge_text_blocks WHERE extraction_id=?',
          )
          .get(extractionId)!.n,
      );
      if (offset > totalChars) fail('knowledge-range-invalid', '读取偏移超出文本');
      const rows = db
        .prepare(
          'SELECT char_start,payload FROM knowledge_text_blocks WHERE extraction_id=? AND char_end>? ORDER BY ordinal LIMIT 128',
        )
        .all(extractionId, offset);
      let text = '';
      let bytes = 0;
      let firstPage: number | undefined;
      let firstLine: number | undefined;
      outer: for (const row of rows) {
        const b = JSON.parse(String(row.payload)) as KnowledgeTextBlock;
        if (b.status !== 'text') continue;
        const joined = b.text + '\n';
        const from = Math.max(0, offset - Number(row.char_start));
        if (!validOffset(joined, from)) fail('knowledge-range-invalid', '偏移切断了Unicode字符');
        if (!text) {
          firstPage = b.page;
          firstLine =
            b.startLine === undefined
              ? undefined
              : b.startLine + joined.slice(0, from).split('\n').length - 1;
        }
        for (const char of joined.slice(from)) {
          const cost = Buffer.byteLength(char);
          if (bytes + cost > maxBytes) break outer;
          text += char;
          bytes += cost;
        }
      }
      if (!text && offset < totalChars) fail('knowledge-limit', '读取预算不足以容纳下一个字符');
      return {
        text,
        nextOffset: offset + text.length < totalChars ? offset + text.length : null,
        totalChars,
        ...(firstPage === undefined ? {} : { page: firstPage }),
        ...(firstLine === undefined ? {} : { startLine: firstLine }),
      };
    },
    getKnowledgePage({ pageId, revisionId }) {
      if (revisionId) {
        const r = get<KnowledgePageRevision>('knowledge_page_revisions', 'revision_id', revisionId);
        return r?.pageId === pageId ? r : null;
      }
      const p = get<KnowledgePage>('knowledge_pages', 'page_id', pageId);
      return p ? get('knowledge_page_revisions', 'revision_id', p.revisionId) : null;
    },
    searchKnowledge(i) {
      const n = limit(i.limit ?? 8);
      if (!i.baseIds.length || i.baseIds.length > 100 || !i.query.trim() || i.query.length > 256)
        fail('knowledge-search-invalid', '搜索库范围或词项无效');
      const kinds = i.kinds ?? ['source', 'page', 'checkpoint'];
      if (!kinds.length || kinds.some((k) => !['source', 'page', 'checkpoint'].includes(k)))
        fail('knowledge-search-invalid', '搜索类型无效');
      for (const id of i.baseIds) base(id);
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
      transact(() => {
        const b = base(baseId);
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
            indexSource(JSON.parse(String(row.payload)) as KnowledgeSourceVersion);
          for (const row of db
            .prepare('SELECT payload FROM knowledge_pages WHERE base_id=?')
            .all(baseId)) {
            const p = JSON.parse(String(row.payload)) as KnowledgePage;
            const r = get<KnowledgePageRevision>(
              'knowledge_page_revisions',
              'revision_id',
              p.revisionId,
            )!;
            putDoc(`page:${p.pageId}`, baseId, 'page', p.title, r.content, {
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
            putDoc(`checkpoint:${c.checkpointId}`, baseId, 'checkpoint', t.goal, c.note, {
              kind: 'checkpoint',
              id: c.checkpointId,
              baseId,
              title: t.goal,
              excerpt: '',
              checkpointId: c.checkpointId,
            });
          }
        }
        db.exec(
          'DELETE FROM knowledge_search_fts; INSERT INTO knowledge_search_fts(document_id,body) SELECT document_id,body FROM knowledge_search_documents',
        );
        db.prepare(
          'UPDATE knowledge_index_state SET healthy=1,revision=revision+1 WHERE id=1',
        ).run();
      });
    },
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
          setTask({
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
    getKnowledgeDeleteImpact(baseId) {
      base(baseId);
      const count = (table: string, extra = '') =>
        Number(
          db.prepare(`SELECT count(*) n FROM ${table} WHERE base_id=? ${extra}`).get(baseId)!.n,
        );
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
    },
    deleteKnowledgeBase({ baseId, keepHumanPages, now }) {
      let intent = get<DeleteIntent>('knowledge_deletions', 'base_id', baseId);
      const current = methods.getKnowledgeBase(baseId);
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
        const impact = methods.getKnowledgeDeleteImpact(baseId);
        const b = base(baseId);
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
          setTask({ ...t, status: 'cancelled', generation: t.generation + 1, updatedAt: now });
        }
        bump();
        return saved;
      });
      return finishDeletion(intent);
    },
  };
  return methods;
}
