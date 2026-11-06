import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createDatabaseClient } from './client.ts';
import { loadMigrations, migrateDatabase } from './migrations.ts';
import { createRepositories } from './repositories.ts';
import { DEFAULT_CONNECTION_STATE } from '../../application/ports/connection-store.ts';

test('0060 upgrades existing databases, preserves conversations and uses revision CAS for encrypted connection state', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const migrations = loadMigrations(resolve('src/infrastructure/database/migrations'));
    await migrateDatabase(
      db,
      migrations.filter((m) => m.id < '0060'),
      () => {},
      async () => {},
    );
    const old = createRepositories(db);
    old.createSession({ sessionId: 's', title: 'Existing' });
    old.beginRun({
      sessionId: 's',
      runId: 'r',
      requestKey: 'request',
      inputMessageId: 'i',
      outputMessageId: 'o',
      content: 'Existing message',
    });
    await migrateDatabase(
      db,
      migrations,
      () => {},
      async () => {},
    );
    const store = createRepositories(db);
    assert.equal(store.getRun('r')?.status, 'running');
    assert.deepEqual(store.getConnectionState(), DEFAULT_CONNECTION_STATE);
    store.saveConnectionState({
      expectedRevision: 0,
      state: { ...DEFAULT_CONNECTION_STATE, revision: 1 },
    });
    assert.throws(() =>
      store.saveConnectionState({
        expectedRevision: 0,
        state: { ...DEFAULT_CONNECTION_STATE, revision: 1 },
      }),
    );
    assert.equal(store.getConnectionState().revision, 1);
    const binding = {
      runId: 'r',
      sessionId: 's',
      connectionId: randomUUID(),
      generation: 1,
      grantVersion: 1,
      installationId: randomUUID(),
      digest: 'a'.repeat(64),
    };
    store.bindConnectionRun(binding);
    store.bindConnectionRun({ ...binding, connectionId: randomUUID() });
    assert.deepEqual(store.getConnectionRun('r'), binding);
    assert.throws(() => store.bindConnectionRun({ ...binding, sessionId: 'other' }));
    store.beginConnectionRead({
      id: 'read',
      runId: 'r',
      sessionId: 's',
      executionId: 'execution',
      connectionId: binding.connectionId,
      generation: 1,
      operation: 'search',
      createdAt: Date.now(),
    });
    store.recoverConnectionReads();
    assert.equal(
      db.prepare('SELECT status FROM connection_reads WHERE id=?').get('read')!['status'],
      'unknown',
    );
    store.finishConnectionRead({ id: 'read', status: 'completed', code: null });
    assert.equal(
      db.prepare('SELECT status FROM connection_reads WHERE id=?').get('read')!['status'],
      'unknown',
    );
    store.finishConnectionRun('r');
    assert.equal(store.getConnectionRun('r'), null);
  } finally {
    db.close();
  }
});

test('real database worker persists connection snapshots across close/reopen and rejects stale writers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-connection-db-'));
  const options = {
    workerPath: fileURLToPath(new URL('./worker.ts', import.meta.url)),
    databasePath: join(root, 'limea.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  };
  let client = createDatabaseClient(options);
  try {
    await client.ready;
    const state = {
      ...DEFAULT_CONNECTION_STATE,
      revision: 1,
      current: {
        id: randomUUID(),
        generation: 1,
        credentialVersion: 1,
        status: 'connected' as const,
        identity: { workspaceName: 'Fixture' },
        credentials: 'encrypted-vault-envelope',
        expiresAt: null,
        expiryKnowledge: 'unknown' as const,
        remoteRevocation: 'not_requested' as const,
        error: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    };
    await client.store.saveConnectionState({ expectedRevision: 0, state });
    await assert.rejects(client.store.saveConnectionState({ expectedRevision: 0, state }));
    await client.close();
    client = createDatabaseClient(options);
    await client.ready;
    assert.deepEqual(await client.store.getConnectionState(), state);
  } finally {
    await client.close();
    await rm(root, { recursive: true, force: true });
  }
});
