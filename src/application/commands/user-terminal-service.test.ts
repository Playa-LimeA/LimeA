import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { createUserTerminalRepositories } from '../../infrastructure/database/user-terminals.ts';
import { createUserTerminalService } from './user-terminal-service.ts';
import type { ShellSnapshot } from '../../shared/contracts/commands.ts';
import type { UserTerminalProcess } from '../ports/user-terminal-process.ts';
const shell: ShellSnapshot = {
  id: 'cmd',
  name: 'cmd',
  dialect: 'cmd',
  file: 'cmd.exe',
  args: [],
  version: '1',
  platform: 'win32',
};
function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(
    'CREATE TABLE user_terminals(terminal_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, created_at INTEGER NOT NULL, value TEXT NOT NULL)',
  );
  const repo = createUserTerminalRepositories(db);
  let count = 0;
  let failSpawn = false;
  let failClose = false;
  let failWrite = false;
  let revoked = false;
  const writes: string[] = [];
  const failures: Error[] = [];
  const service = createUserTerminalService({
    store: {
      listUserTerminals: async (id) => repo.listUserTerminals(id),
      saveUserTerminal: async (record) => repo.saveUserTerminal(structuredClone(record)),
      recoverUserTerminals: async () => repo.recoverUserTerminals(),
    },
    workspace: async (id) => (!revoked && ['one', 'two'].includes(id) ? tmpdir() : null),
    shells: async () => [shell],
    onFailure: (error) => failures.push(error),
    spawn: () => {
      count++;
      assert.equal(
        repo.listUserTerminals('one')[0]?.status,
        'starting',
        'intent must precede spawn',
      );
      if (failSpawn) throw new Error('spawn failed');
      const done = Promise.withResolvers<number>();
      const result: UserTerminalProcess = {
        done: done.promise,
        write(data) {
          assert.equal(repo.listUserTerminals('one')[0]?.inputPending, true);
          writes.push(data);
          if (failWrite) throw new Error('write uncertain');
        },
        resize() {},
        async read(cursor) {
          return { data: 'retained output', cursor: 15, reset: cursor === undefined };
        },
        async snapshot() {
          return 'retained output';
        },
        async close() {
          if (failClose) throw new Error('cleanup uncertain');
          done.resolve(0);
        },
        dispose() {},
      };
      return result;
    },
  });
  return {
    service,
    repo,
    db,
    writes,
    failures,
    count: () => count,
    revokeWorkspace: () => {
      revoked = true;
    },
    failSpawn: () => {
      failSpawn = true;
    },
    failClose: (value: boolean) => {
      failClose = value;
    },
    failWrite: () => {
      failWrite = true;
    },
  };
}
const create = {
  action: 'create',
  sessionId: 'one',
  terminalId: 'terminal',
  shellId: 'cmd',
} as const;
test('workspace removal blocks terminal input and retains the stop action', async () => {
  const f = fixture();
  await f.service.initialize();
  try {
    await f.service.request(create);
    f.revokeWorkspace();
    assert.equal(
      (await f.service.request({ action: 'list', sessionId: 'one' })).terminals?.length,
      1,
    );
    await assert.rejects(
      f.service.request({
        action: 'write',
        sessionId: 'one',
        terminalId: 'terminal',
        data: 'ignored',
      }),
      /workspace is unavailable/,
    );
    await f.service.request({ action: 'close', sessionId: 'one', terminalId: 'terminal' });
    assert.deepEqual((await f.service.request({ action: 'list', sessionId: 'one' })).terminals, []);
  } finally {
    await f.service.dispose();
    f.db.close();
  }
});
test('durable intent, no duplicate spawn, session ownership and uncertain input', async () => {
  const f = fixture();
  await f.service.initialize();
  try {
    await f.service.request(create);
    await f.service.request(create);
    assert.equal(f.count(), 1);
    for (const action of ['read', 'close', 'write'] as const)
      await assert.rejects(
        f.service.request(
          action === 'write'
            ? { action, sessionId: 'two', terminalId: 'terminal', data: 'unsafe' }
            : { action, sessionId: 'two', terminalId: 'terminal' },
        ),
      );
    await f.service.request({
      action: 'write',
      sessionId: 'one',
      terminalId: 'terminal',
      data: 'echo one',
    });
    assert.equal(f.repo.listUserTerminals('one')[0]?.inputPending, false);
    f.failWrite();
    await assert.rejects(
      f.service.request({
        action: 'write',
        sessionId: 'one',
        terminalId: 'terminal',
        data: 'uncertain',
      }),
    );
    const record = f.repo.listUserTerminals('one')[0]!;
    assert.equal(record.status, 'interrupted');
    assert.equal(record.inputPending, true);
    await assert.rejects(
      f.service.request({
        action: 'write',
        sessionId: 'one',
        terminalId: 'terminal',
        data: 'must not replay',
      }),
    );
    assert.deepEqual(f.writes, ['echo one', 'uncertain']);
  } finally {
    await f.service.dispose();
    f.db.close();
  }
});
test('cleanup failure retains identity and permits explicit retry', async () => {
  const f = fixture();
  await f.service.initialize();
  try {
    await f.service.request(create);
    f.failClose(true);
    await assert.rejects(
      f.service.request({ action: 'close', sessionId: 'one', terminalId: 'terminal' }),
    );
    assert.equal(f.repo.listUserTerminals('one')[0]?.status, 'interrupted');
    f.failClose(false);
    await f.service.request({ action: 'close', sessionId: 'one', terminalId: 'terminal' });
    assert.deepEqual((await f.service.request({ action: 'list', sessionId: 'one' })).terminals, []);
    await assert.rejects(f.service.request({ ...create, sessionId: 'two' }));
    assert.equal(f.count(), 1);
  } finally {
    f.failClose(false);
    await f.service.dispose();
    f.db.close();
  }
});
test('failed startup and recovered execution identities are never automatically replayed', async () => {
  const f = fixture();
  await f.service.initialize();
  try {
    f.failSpawn();
    await assert.rejects(f.service.request(create));
    await f.service.request(create);
    assert.equal(f.count(), 1);
    const record = f.repo.listUserTerminals('one')[0]!;
    f.repo.saveUserTerminal({
      ...record,
      status: 'running',
      screen: 'saved before restart',
      inputPending: true,
    });
    f.repo.recoverUserTerminals();
    const read = await f.service.request({
      action: 'read',
      sessionId: 'one',
      terminalId: 'terminal',
    });
    assert.equal(read.terminal?.status, 'interrupted');
    assert.equal(read.output?.data, 'saved before restart');
    await f.service.request(create);
    assert.equal(f.count(), 1);
  } finally {
    await f.service.dispose();
    f.db.close();
  }
});
