import { createDatabaseClient } from '../src/infrastructure/database/client.ts';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';

const directory = await mkdtemp(join(tmpdir(), 'limea-kb-50m-'));
const databasePath = join(directory, 'bench.sqlite');
const make = (path) =>
  createDatabaseClient({
    workerPath: resolve('src/infrastructure/database/worker.ts'),
    databasePath: path,
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
const client = make(databasePath);
let restored;
try {
  await client.ready;
  const store = client.store;
  await store.createSession({ sessionId: 'session', title: 'storage benchmark' });
  await store.beginRun({
    sessionId: 'session',
    runId: 'run',
    requestKey: 'request',
    inputMessageId: 'user',
    outputMessageId: 'assistant',
    content: 'local storage benchmark',
  });
  await store.saveKnowledgeBase({
    base: {
      baseId: 'base',
      name: 'benchmark',
      purpose: 'temporary local database',
      language: 'zh',
      status: 'active',
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
    },
    expectedRevision: null,
  });
  const bytes = Buffer.alloc(262144, 0x61);
  const digest = createHash('sha256');
  for (let i = 0; i < 200; i++) digest.update(bytes);
  const hash = digest.digest('hex');
  await store.beginKnowledgeSource({
    source: {
      sourceId: 'source',
      baseId: 'base',
      name: '50MiB.txt',
      currentVersionId: null,
      status: 'active',
      createdAt: 1,
      updatedAt: 1,
    },
    version: {
      versionId: 'version',
      sourceId: 'source',
      baseId: 'base',
      format: 'text',
      byteLength: 52428800,
      hash: '',
      status: 'staging',
      operationKey: 'import',
      fingerprint: 'fixed-benchmark',
      originalPath: 'benchmark',
      createdAt: 1,
      sealedAt: null,
      error: null,
    },
  });
  const start = performance.now(),
    latencies = [];
  let revision = 0;
  for (let i = 0; i < 200; i++) {
    await store.writeKnowledgeSourceBytes({ versionId: 'version', ordinal: i, bytes });
    if (i % 10 === 0) {
      const mark = performance.now();
      await store.saveOutput({ runId: 'run', revision: ++revision, content: 'chat write ' + i });
      latencies.push(performance.now() - mark);
    }
  }
  const written = performance.now();
  await store.sealKnowledgeSource({ versionId: 'version', hash, now: 2 });
  const sealed = performance.now(),
    backups = [];
  for (let i = 0; i < 5; i++) {
    const mark = performance.now(),
      path = join(directory, 'backup' + i + '.sqlite');
    await client.backup(path);
    backups.push({ ms: Math.round(performance.now() - mark), bytes: (await stat(path)).size });
  }
  await client.close();
  restored = make(join(directory, 'backup4.sqlite'));
  await restored.ready;
  const version = await restored.store.getKnowledgeSourceVersion('version');
  const tail = await restored.store.readKnowledgeSourceBytes({
    versionId: 'version',
    offset: 52428790,
    length: 10,
  });
  assert.equal(version.hash, hash);
  assert.ok(Buffer.from(tail).equals(bytes.subarray(0, 10)));
  latencies.sort((a, b) => a - b);
  console.log(
    JSON.stringify(
      {
        inputBytes: 52428800,
        writeMs: Math.round(written - start),
        sealMs: Math.round(sealed - written),
        chatWriteSamples: latencies.length,
        p50Ms: latencies[10],
        p95Ms: latencies[18],
        maxMs: latencies.at(-1),
        databaseBytes: (await stat(databasePath)).size,
        backups,
        restoredHashAndTailVerified: true,
      },
      null,
      2,
    ),
  );
} finally {
  await restored?.close();
  await client.close();
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
