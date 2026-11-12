import { test } from 'node:test';
import { createKnowledgeSources } from '../../infrastructure/knowledge/knowledge-sources.ts';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createKnowledgeRepositories } from '../../infrastructure/database/knowledge.ts';
import type { KnowledgeStore } from '../ports/knowledge-store.ts';
import { createKnowledgeImporter } from './knowledge-import.ts';

const schema = await readFile(
  new URL('../../infrastructure/database/migrations/0053_knowledge.sql', import.meta.url),
  'utf8',
);
function openStore(path: string, initialize = false) {
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: false });
  if (initialize)
    db.exec(
      schema.slice(schema.indexOf('CREATE TABLE knowledge_bases'), schema.indexOf('-- 浏览器')),
    );
  const repositories = createKnowledgeRepositories(db, (action) => {
    if (db.isTransaction) return action();
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  });
  const store = Object.fromEntries(
    Object.entries(repositories).map(([key, value]) => [key, async (...args) => value(...args)]),
  ) as unknown as KnowledgeStore;
  return { db, store };
}
const signal = () => new AbortController().signal;
async function base(store: KnowledgeStore) {
  await store.saveKnowledgeBase({
    base: {
      baseId: 'base',
      name: '测试库',
      purpose: '',
      language: 'zh',
      status: 'active',
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
    },
    expectedRevision: null,
  });
}
test('scan resumes from a durable cursor after database reopen and does not lose file 101', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-knowledge-durable-'));
  let connection;
  try {
    const sourceRoot = join(directory, 'sources');
    await mkdir(sourceRoot);
    await Promise.all(
      Array.from({ length: 212 }, (_, i) => writeFile(join(sourceRoot, `${i}.md`), `资料${i}`)),
    );
    const databasePath = join(directory, 'test.sqlite');
    connection = openStore(databasePath, true);
    await base(connection.store);
    let importer = createKnowledgeImporter({
      store: connection.store,
      sources: createKnowledgeSources(),
    });
    const first = await importer.scan(
      { baseId: 'base', approvedPath: sourceRoot, operationKey: 'scan' },
      signal(),
    );
    assert.equal(first.scanComplete, false);
    assert.equal(first.entries.length, 100);
    connection.db.close();
    connection = openStore(databasePath);
    importer = createKnowledgeImporter({
      store: connection.store,
      sources: createKnowledgeSources(),
    });
    let result = first;
    while (!result.scanComplete)
      result = await importer.scan(
        {
          baseId: 'base',
          approvedPath: sourceRoot,
          operationKey: 'scan',
          manifestId: first.manifest.manifestId,
        },
        signal(),
      );
    const entries = [];
    let cursor;
    do {
      const page = await importer.status({
        baseId: 'base',
        manifestId: first.manifest.manifestId,
        cursor,
        limit: 100,
      });
      entries.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    assert.equal(entries.length, 212);
    assert.equal(new Set(entries.map((entry) => entry.entryId)).size, 212);
  } finally {
    connection?.db.close();
    await rm(directory, { recursive: true, force: true });
  }
});
test('sealed managed bytes remain readable and re-extractable after deleting original', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-knowledge-sealed-'));
  const connection = openStore(join(directory, 'test.sqlite'), true);
  try {
    await base(connection.store);
    const source = join(directory, '研究.md');
    const text = '# 知识库\r\n中文与🙂\n' + '连续资料'.repeat(90_000);
    await writeFile(source, text);
    const importer = createKnowledgeImporter({
      store: connection.store,
      sources: createKnowledgeSources(),
    });
    const scanned = await importer.scan(
      { baseId: 'base', approvedPath: source, operationKey: 'one' },
      signal(),
    );
    const imported = await importer.import(
      { baseId: 'base', manifestId: scanned.manifest.manifestId, approvedPath: source },
      signal(),
    );
    assert.equal(imported.results[0].status, 'imported');
    assert.equal(imported.results[0].extractionStatus, 'complete');
    await rm(source);
    const versionId = imported.results[0].versionId;
    const version = await connection.store.getKnowledgeSourceVersion(versionId);
    assert.equal(version.status, 'sealed');
    assert.equal(
      Buffer.from(
        await connection.store.readKnowledgeSourceBytes({ versionId, offset: 0, length: 32 }),
      ).toString(),
      Buffer.from(text).subarray(0, 32).toString(),
    );
    const extraction = await importer.extract(
      {
        baseId: 'base',
        manifestId: scanned.manifest.manifestId,
        entryId: scanned.entries[0].entryId,
      },
      signal(),
    );
    const blocks = await connection.store.listKnowledgeTextBlocks({
      extractionId: extraction.extractionId,
      limit: 100,
    });
    assert.equal(blocks.items.map((block) => block.text).join(''), text);
  } finally {
    connection.db.close();
    await rm(directory, { recursive: true, force: true });
  }
});
test('explicit source update preserves old version bytes and switches current only after sealing', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-knowledge-update-'));
  const connection = openStore(join(directory, 'test.sqlite'), true);
  try {
    await base(connection.store);
    const path = join(directory, 'source.txt');
    await writeFile(path, 'old evidence');
    const importer = createKnowledgeImporter({
      store: connection.store,
      sources: createKnowledgeSources(),
    });
    const first = await importer.scan(
      { baseId: 'base', approvedPath: path, operationKey: 'old' },
      signal(),
    );
    const saved = await importer.import(
      { baseId: 'base', approvedPath: path, manifestId: first.manifest.manifestId },
      signal(),
    );
    const oldVersion = await connection.store.getKnowledgeSourceVersion(saved.results[0].versionId);
    await writeFile(path, 'new evidence');
    const second = await importer.scan(
      { baseId: 'base', approvedPath: path, operationKey: 'new' },
      signal(),
    );
    const updated = await importer.import(
      {
        baseId: 'base',
        approvedPath: path,
        manifestId: second.manifest.manifestId,
        entryIds: [second.entries[0].entryId],
        sourceId: oldVersion.sourceId,
      },
      signal(),
    );
    assert.notEqual(updated.results[0].versionId, oldVersion.versionId);
    const source = await connection.store.getKnowledgeSource(oldVersion.sourceId);
    assert.equal(source.currentVersionId, updated.results[0].versionId);
    assert.equal(
      Buffer.from(
        await connection.store.readKnowledgeSourceBytes({
          versionId: oldVersion.versionId,
          offset: 0,
          length: 100,
        }),
      ).toString(),
      'old evidence',
    );
    assert.equal((await connection.store.listKnowledgeSources({ baseId: 'base' })).items.length, 1);
    const retried = await importer.import(
      {
        baseId: 'base',
        approvedPath: path,
        manifestId: second.manifest.manifestId,
        entryIds: [second.entries[0].entryId],
        sourceId: oldVersion.sourceId,
      },
      signal(),
    );
    assert.equal(retried.results[0].versionId, updated.results[0].versionId);
    assert.equal(
      (await connection.store.listKnowledgeSourceVersions({ sourceId: oldVersion.sourceId })).items
        .length,
      2,
    );
  } finally {
    connection.db.close();
    await rm(directory, { recursive: true, force: true });
  }
});
test('same name and same bytes remain distinct sources unless an explicit source update is requested', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-knowledge-duplicates-'));
  const connection = openStore(join(directory, 'test.sqlite'), true);
  try {
    await base(connection.store);
    await mkdir(join(directory, 'a'));
    await mkdir(join(directory, 'b'));
    const importer = createKnowledgeImporter({
      store: connection.store,
      sources: createKnowledgeSources(),
    });
    const versions = [];
    for (const folder of ['a', 'b']) {
      const path = join(directory, folder, 'same.txt');
      await writeFile(path, 'identical evidence');
      const scanned = await importer.scan(
        { baseId: 'base', approvedPath: path, operationKey: folder },
        signal(),
      );
      const result = await importer.import(
        { baseId: 'base', approvedPath: path, manifestId: scanned.manifest.manifestId },
        signal(),
      );
      versions.push(await connection.store.getKnowledgeSourceVersion(result.results[0].versionId));
    }
    assert.equal(versions[0].hash, versions[1].hash);
    assert.notEqual(versions[0].sourceId, versions[1].sourceId);
    assert.equal((await connection.store.listKnowledgeSources({ baseId: 'base' })).items.length, 2);
  } finally {
    connection.db.close();
    await rm(directory, { recursive: true, force: true });
  }
});
test('cancelled copy keeps staging bytes unavailable and can resume explicitly', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-knowledge-cancel-'));
  const connection = openStore(join(directory, 'test.sqlite'), true);
  try {
    await base(connection.store);
    const path = join(directory, 'source.txt');
    await writeFile(path, 'x'.repeat(800_000));
    const controller = new AbortController();
    const originalWrite = connection.store.writeKnowledgeSourceBytes;
    connection.store.writeKnowledgeSourceBytes = async (input) => {
      await originalWrite(input);
      controller.abort(new Error('cancel-copy'));
    };
    const importer = createKnowledgeImporter({
      store: connection.store,
      sources: createKnowledgeSources(),
    });
    const scanned = await importer.scan(
      { baseId: 'base', approvedPath: path, operationKey: 'copy' },
      signal(),
    );
    await assert.rejects(
      importer.import(
        { baseId: 'base', approvedPath: path, manifestId: scanned.manifest.manifestId },
        controller.signal,
      ),
      /cancel-copy/,
    );
    const entry = await connection.store.getKnowledgeManifestEntry(scanned.entries[0].entryId);
    await assert.rejects(
      connection.store.readKnowledgeSourceBytes({
        versionId: entry.versionId,
        offset: 0,
        length: 1,
      }),
    );
    connection.store.writeKnowledgeSourceBytes = originalWrite;
    const retried = await importer.import(
      { baseId: 'base', approvedPath: path, manifestId: scanned.manifest.manifestId },
      signal(),
    );
    assert.equal(retried.results[0].status, 'imported');
  } finally {
    connection.db.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('retryFailed按持久游标越过正常素材，批量上限不使末尾提取中断项永久饥饿', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-knowledge-retry-pages-'));
  const connection = openStore(join(directory, 'test.sqlite'), true);
  try {
    await base(connection.store);
    const sourceRoot = join(directory, 'sources');
    await mkdir(sourceRoot);
    await Promise.all(
      Array.from({ length: 121 }, (_, index) =>
        writeFile(join(sourceRoot, index + '.txt'), '素材 ' + index),
      ),
    );
    const importer = createKnowledgeImporter({
      store: connection.store,
      sources: createKnowledgeSources(),
    });
    let scanned = await importer.scan(
      { baseId: 'base', approvedPath: sourceRoot, operationKey: 'many' },
      signal(),
    );
    while (!scanned.scanComplete)
      scanned = await importer.scan(
        {
          baseId: 'base',
          approvedPath: sourceRoot,
          operationKey: 'many',
          manifestId: scanned.manifest.manifestId,
        },
        signal(),
      );
    const manifestId = scanned.manifest.manifestId;
    const input = { baseId: 'base', manifestId, approvedPath: sourceRoot };
    let imported = await importer.import({ ...input, limit: 100 }, signal());
    assert.equal(imported.results.length, 100);
    assert.equal(imported.hasPending, true);
    imported = await importer.import({ ...input, limit: 100 }, signal());
    assert.equal(imported.results.length, 21);
    assert.equal(imported.hasPending, false);
    const firstPage = await connection.store.listKnowledgeManifestEntries({
      manifestId,
      limit: 100,
    });
    assert.ok(firstPage.nextCursor);
    const secondPage = await connection.store.listKnowledgeManifestEntries({
      manifestId,
      limit: 100,
      cursor: firstPage.nextCursor!,
    });
    const last = secondPage.items.slice(-2);
    for (const entry of last)
      await connection.store.saveKnowledgeManifestEntry({
        ...entry,
        reason: 'extraction-interrupted',
      });
    const retried = await importer.import({ ...input, retryFailed: true, limit: 1 }, signal());
    assert.equal(retried.results.length, 1);
    assert.equal(retried.results[0].entryId, last[0].entryId);
    assert.equal(retried.hasPending, true);
    const final = await importer.import({ ...input, retryFailed: true, limit: 1 }, signal());
    assert.equal(final.results.length, 1);
    assert.equal(final.results[0].entryId, last[1].entryId);
    assert.equal(final.hasPending, false);
    for (const entry of last)
      assert.equal((await connection.store.getKnowledgeManifestEntry(entry.entryId))!.reason, null);
  } finally {
    connection.db.close();
    await rm(directory, { recursive: true, force: true });
  }
});
