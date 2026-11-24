import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import type {
  KnowledgeSource,
  KnowledgeSourceVersion,
  KnowledgeExtraction,
  KnowledgeTextBlock,
  KnowledgeManifest,
  KnowledgeManifestEntry,
  KnowledgeRange,
  KnowledgeCitation,
  KnowledgePage,
  KnowledgePageRevision,
} from '../../../shared/contracts/knowledge.ts';
import { fail } from '../errors.ts';
import {
  readRecord,
  pageRecords,
  requireBase,
  hasImmutableRecord,
  hash,
  json,
  identifier,
  limit,
  same,
  type SyncKnowledgeStore,
  type Transact,
} from './records.ts';
import { bumpIndexRevision, indexSource } from './search.ts';

export const getKnowledgeSource = (db: DatabaseSync, id: string) =>
  readRecord<KnowledgeSource>(db, 'knowledge_sources', 'source_id', id);
export const getKnowledgeSourceVersion = (db: DatabaseSync, id: string) =>
  readRecord<KnowledgeSourceVersion>(db, 'knowledge_source_versions', 'version_id', id);
export const getKnowledgeManifest = (db: DatabaseSync, id: string) =>
  readRecord<KnowledgeManifest>(db, 'knowledge_import_manifests', 'manifest_id', id);
export const getKnowledgeExtraction = (db: DatabaseSync, id: string) =>
  readRecord<KnowledgeExtraction>(db, 'knowledge_extractions', 'extraction_id', id);

export function listKnowledgeExtractions(db: DatabaseSync, id: string) {
  return db
    .prepare('SELECT payload FROM knowledge_extractions WHERE version_id=? ORDER BY extraction_id')
    .all(id)
    .map((r) => JSON.parse(String(r.payload)) as KnowledgeExtraction);
}

export const validOffset = (text: string, offset: number) =>
  Number.isSafeInteger(offset) &&
  offset >= 0 &&
  offset <= text.length &&
  !(
    offset > 0 &&
    offset < text.length &&
    /[\uD800-\uDBFF]/.test(text[offset - 1]!) &&
    /[\uDC00-\uDFFF]/.test(text[offset]!)
  );
export const covered = (target: KnowledgeRange, ranges: KnowledgeRange[]) => {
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

export const requireSourceVersion = (
  db: DatabaseSync,
  id: string,
  sealed = true,
): KnowledgeSourceVersion => {
  const v = readRecord<KnowledgeSourceVersion>(db, 'knowledge_source_versions', 'version_id', id);
  if (!v || (sealed && v.status !== 'sealed'))
    fail('knowledge-source-unavailable', '原文尚未封存或不存在');
  return v;
};

export const checkRange = (
  db: DatabaseSync,
  r: KnowledgeRange,
  baseId: string,
  current = false,
): KnowledgeTextBlock => {
  const b = readRecord<KnowledgeTextBlock>(db, 'knowledge_text_blocks', 'block_id', r.blockId);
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
  const v = requireSourceVersion(db, r.versionId);
  if (current) {
    const s = readRecord<KnowledgeSource>(db, 'knowledge_sources', 'source_id', v.sourceId)!;
    const e = readRecord<KnowledgeExtraction>(
      db,
      'knowledge_extractions',
      'extraction_id',
      r.extractionId,
    );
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
export const checkCitation = (
  db: DatabaseSync,
  c: KnowledgeCitation,
  baseId: string,
  current = false,
) => {
  const b = checkRange(db, c, baseId, current);
  const v = requireSourceVersion(db, c.versionId);
  if (
    c.baseId !== baseId ||
    c.sourceId !== v.sourceId ||
    c.quote !== b.text.slice(c.start, c.end) ||
    c.quoteHash !== hash(c.quote)
  )
    fail('knowledge-citation-invalid', '引用身份、摘录或摘要不匹配');
};
const saveEntry = (db: DatabaseSync, e: KnowledgeManifestEntry) => {
  const m = readRecord<KnowledgeManifest>(
    db,
    'knowledge_import_manifests',
    'manifest_id',
    e.manifestId,
  );
  if (!m || m.baseId !== e.baseId) fail('knowledge-manifest-invalid', '清单与条目不匹配');
  requireBase(db, e.baseId, true);
  identifier(e.entryId);
  const old = readRecord<KnowledgeManifestEntry>(
    db,
    'knowledge_manifest_entries',
    'entry_id',
    e.entryId,
  );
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
const markPagesStale = (db: DatabaseSync, sourceId: string) => {
  const ids = new Set(
    db
      .prepare('SELECT version_id FROM knowledge_source_versions WHERE source_id=?')
      .all(sourceId)
      .map((r) => String(r.version_id)),
  );
  for (const row of db.prepare('SELECT payload FROM knowledge_pages').all()) {
    const p = JSON.parse(String(row.payload)) as KnowledgePage;
    const r = readRecord<KnowledgePageRevision>(
      db,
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

export function createKnowledgeSources(db: DatabaseSync, transact: Transact) {
  return {
    saveKnowledgeManifest({ manifest: m, entries, expectedRevision }) {
      return transact(() => {
        requireBase(db, m.baseId, true);
        const old = readRecord<KnowledgeManifest>(
          db,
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
          saveEntry(db, e);
        }
        return m;
      });
    },
    getKnowledgeManifestEntry: (id) => readRecord(db, 'knowledge_manifest_entries', 'entry_id', id),
    getKnowledgeManifest: (id) => getKnowledgeManifest(db, id),
    listKnowledgeManifests: (i) =>
      pageRecords(
        db,
        'knowledge_import_manifests',
        'manifest_id',
        'base_id=?',
        [i.baseId],
        i.cursor,
        i.limit,
      ),
    listKnowledgeManifestEntries: (i) =>
      pageRecords(
        db,
        'knowledge_manifest_entries',
        'entry_id',
        `manifest_id=?${i.status ? ' AND status=?' : ''}`,
        i.status ? [i.manifestId, i.status] : [i.manifestId],
        i.cursor,
        i.limit,
      ),
    saveKnowledgeManifestEntry: (e) => transact(() => saveEntry(db, e)),
    beginKnowledgeSource({ source: s, version: v }) {
      return transact(() => {
        requireBase(db, s.baseId, true);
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
        const prior = readRecord<KnowledgeSource>(db, 'knowledge_sources', 'source_id', s.sourceId);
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
        const v = requireSourceVersion(db, versionId, false);
        requireBase(db, v.baseId, true);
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
        const v = requireSourceVersion(db, versionId, false);
        requireBase(db, v.baseId, true);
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
        const s = readRecord<KnowledgeSource>(db, 'knowledge_sources', 'source_id', v.sourceId)!;
        if (s.status !== 'active' || s.currentVersionId !== (v.previousVersionId ?? null))
          fail('knowledge-source-stale', '来源在保存期间已更新或停用，迟到原文不能覆盖当前版本');
        if (s.currentVersionId && s.currentVersionId !== versionId) markPagesStale(db, s.sourceId);
        const source = { ...s, currentVersionId: versionId, updatedAt: now };
        db.prepare(
          'UPDATE knowledge_sources SET current_version_id=?,payload=? WHERE source_id=?',
        ).run(versionId, json(source), s.sourceId);
        indexSource(db, next);
        bumpIndexRevision(db);
        return next;
      });
    },
    failKnowledgeSource({ versionId, error, now }) {
      transact(() => {
        const v = requireSourceVersion(db, versionId, false);
        if (v.status === 'sealed') fail('knowledge-immutable', '已封存原文不可改写');
        const next = { ...v, status: 'failed', error: error.slice(0, 2048), sealedAt: now };
        db.prepare(
          'UPDATE knowledge_source_versions SET status=?,payload=? WHERE version_id=?',
        ).run('failed', json(next), versionId);
      });
    },
    getKnowledgeSource: (id) => getKnowledgeSource(db, id),
    updateKnowledgeSourceStatus({ sourceId, status, now }) {
      return transact(() => {
        const s = readRecord<KnowledgeSource>(db, 'knowledge_sources', 'source_id', sourceId);
        if (!s) fail('knowledge-source-missing', '素材不存在');
        requireBase(db, s.baseId, true);
        if (!['active', 'disabled'].includes(status)) fail('knowledge-input', '素材状态无效');
        const next = { ...s, status, updatedAt: now };
        db.prepare('UPDATE knowledge_sources SET status=?,payload=? WHERE source_id=?').run(
          status,
          json(next),
          sourceId,
        );
        if (status === 'disabled') markPagesStale(db, sourceId);
        if (s.currentVersionId) indexSource(db, requireSourceVersion(db, s.currentVersionId));
        bumpIndexRevision(db);
        return next;
      });
    },
    getKnowledgeSourceVersion: (id) => getKnowledgeSourceVersion(db, id),
    listKnowledgeSources: (i) =>
      pageRecords(db, 'knowledge_sources', 'source_id', 'base_id=?', [i.baseId], i.cursor, i.limit),
    listKnowledgeSourceVersions: (i) =>
      pageRecords(
        db,
        'knowledge_source_versions',
        'version_id',
        'source_id=?',
        [i.sourceId],
        i.cursor,
        i.limit,
      ),
    readKnowledgeSourceBytes({ versionId, offset, length }) {
      const v = requireSourceVersion(db, versionId);
      requireBase(db, v.baseId);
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
        const v = requireSourceVersion(db, e.versionId);
        requireBase(db, v.baseId, true);
        if (e.baseId !== v.baseId || blocks.length > 100)
          fail('knowledge-extraction-invalid', '提取身份或批次无效');
        const old = readRecord<KnowledgeExtraction>(
          db,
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
            markPagesStale(db, v.sourceId);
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
          if (hasImmutableRecord(db, 'knowledge_text_blocks', 'block_id', b.blockId, b)) continue;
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
        indexSource(db, v);
        bumpIndexRevision(db);
        return e;
      });
    },
    getKnowledgeExtraction: (id) => getKnowledgeExtraction(db, id),
    listKnowledgeExtractions: (id) => listKnowledgeExtractions(db, id),
    getKnowledgeTextBlock: (id) => readRecord(db, 'knowledge_text_blocks', 'block_id', id),
    listKnowledgeTextBlocks(i) {
      const n = limit(i.limit);
      let after = -1;
      if (i.cursor) {
        const b = readRecord<KnowledgeTextBlock>(db, 'knowledge_text_blocks', 'block_id', i.cursor);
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
    readKnowledgeTextRange({ extractionId, offset, maxBytes }) {
      const e = readRecord<KnowledgeExtraction>(
        db,
        'knowledge_extractions',
        'extraction_id',
        extractionId,
      );
      if (!e) fail('knowledge-extraction-missing', '提取不存在');
      requireBase(db, e.baseId);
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
  } satisfies Partial<SyncKnowledgeStore>;
}
