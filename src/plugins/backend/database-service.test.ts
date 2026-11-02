import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, mkdir, readdir, copyFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createPluginStorage } from './database-service.ts';

const initial = {
  id: '1000_initial',
  sql: 'CREATE TABLE scores (id TEXT PRIMARY KEY, score INTEGER NOT NULL);',
};
test('线程在写入提交后丢失回执，客户端失败且不重放；重开可核对已保存结果', async () =>
  fixture(async (root) => {
    const workerPath = join(root, 'crash-worker.mjs');
    await writeFile(
      workerPath,
      `
      import { parentPort, workerData } from 'node:worker_threads';
      import { openPluginDatabaseStore } from ${JSON.stringify(new URL('./database-store.ts', import.meta.url).href)};
      const store = await openPluginDatabaseStore(workerData);
      parentPort.on('message', (request) => { store.statement(request.statements[0]); process.exit(1); });
      parentPort.postMessage({type:'ready'});
    `,
    );
    const options = {
      directory: join(root, 'crash'),
      pluginId: 'test.crash',
      isActive: () => true,
    };
    const storage = createPluginStorage({ ...options, workerPath });
    const registration = { name: 'game', migrations: [initial] };
    try {
      const db = await storage.openDatabase(registration);
      await assert.rejects(db.run("INSERT INTO scores VALUES('player',1)"), /interrupted/);
    } finally {
      await storage.dispose().catch(() => {});
    }
    const reopened = createPluginStorage(options);
    try {
      const db = await reopened.openDatabase(registration);
      assert.deepEqual(await db.all('SELECT * FROM scores'), [{ id: 'player', score: 1 }]);
    } finally {
      await reopened.dispose();
    }
  }));
async function fixture(
  action: (root: string, storage: ReturnType<typeof createPluginStorage>) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), 'limea-plugin-db-'));
  const storage = createPluginStorage({
    directory: join(root, 'one'),
    pluginId: 'test.one',
    isActive: () => true,
  });
  try {
    await action(root, storage);
  } finally {
    await storage.dispose().catch(() => {});
    assert.ok(resolve(root).startsWith(resolve(join(tmpdir(), 'limea-plugin-db-'))));
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
test('不同插件同名库同名表隔离；批次事务回滚；停用关闭句柄且重启恢复', async () =>
  fixture(async (root, first) => {
    const second = createPluginStorage({
      directory: join(root, 'two'),
      pluginId: 'test.two',
      isActive: () => true,
    });
    try {
      const options = { name: 'game', migrations: [initial] };
      const [a, b] = await Promise.all([first.openDatabase(options), second.openDatabase(options)]);
      assert.equal(await first.openDatabase(options), a);
      await a.run('INSERT INTO scores VALUES (?,?)', ['player', 7]);
      assert.equal(await b.get('SELECT * FROM scores'), null);
      await assert.rejects(
        a.transaction([
          { sql: 'UPDATE scores SET score=99' },
          { sql: 'INSERT INTO missing VALUES(1)' },
        ]),
      );
      assert.equal((await a.get('SELECT score FROM scores'))?.['score'], 7);
      await assert.rejects(a.run('DELETE FROM _limea_plugin_migrations'));
      await assert.rejects(
        a.run('ATTACH DATABASE ? AS other', [join(root, 'two/databases/game.sqlite')]),
      );
      await assert.rejects(a.run('COMMIT'));
      await first.dispose();
      await assert.rejects(a.run('DELETE FROM scores'), /closed/);
      const reopened = createPluginStorage({
        directory: join(root, 'one'),
        pluginId: 'test.one',
        isActive: () => true,
      });
      try {
        assert.equal(
          (await (await reopened.openDatabase(options)).get('SELECT score FROM scores'))?.['score'],
          7,
        );
      } finally {
        await reopened.dispose();
      }
    } finally {
      await second.dispose();
    }
  }));
test('迁移从1000开始；升级保留数据和备份；改历史、降级和冒用库归属被拒绝', async () =>
  fixture(async (root, storage) => {
    await assert.rejects(
      storage.openDatabase({ name: 'game', migrations: [{ ...initial, id: '0001_initial' }] }),
    );
    await assert.rejects(storage.openDatabase({ name: '../game', migrations: [initial] }));
    const old = await storage.openDatabase({ name: 'game', migrations: [initial] });
    await old.run('INSERT INTO scores VALUES(?,?)', ['player', 3]);
    await assert.rejects(
      storage.openDatabase({ name: 'game', migrations: [{ ...initial, sql: 'SELECT 1;' }] }),
      /duplicate/,
    );
    await old.close();
    const migrations = [
      initial,
      {
        id: '1001_streak',
        sql: 'ALTER TABLE scores ADD COLUMN streak INTEGER NOT NULL DEFAULT 0;',
      },
    ];
    const upgraded = await storage.openDatabase({ name: 'game', migrations });
    // 旧句柄的重复关闭不能移除新连接登记，否则停用时会遗漏连接。
    await old.close();
    assert.equal(await storage.openDatabase({ name: 'game', migrations }), upgraded);
    await assert.rejects(old.get('SELECT * FROM scores'), /closed/);
    assert.deepEqual(await upgraded.get('SELECT * FROM scores'), {
      id: 'player',
      score: 3,
      streak: 0,
    });
    const files = await readdir(join(root, 'one/databases/backups'));
    assert.equal(files.length, 1);
    const snapshot = new DatabaseSync(join(root, 'one/databases/backups', files[0]!), {
      readOnly: true,
    });
    try {
      assert.equal(snapshot.prepare('SELECT score FROM scores').get()?.['score'], 3);
    } finally {
      snapshot.close();
    }
    await upgraded.close();
    await assert.rejects(
      storage.openDatabase({ name: 'game', migrations: [initial] }),
      /migration-changed/,
    );
    await assert.rejects(
      storage.openDatabase({
        name: 'game',
        migrations: [{ ...initial, sql: initial.sql + '\nSELECT 1;' }, migrations[1]!],
      }),
      /migration-changed/,
    );
    await mkdir(join(root, 'two/databases'), { recursive: true });
    await copyFile(
      join(root, 'one/databases/game.sqlite'),
      join(root, 'two/databases/game.sqlite'),
    );
    const wrong = createPluginStorage({
      directory: join(root, 'two'),
      pluginId: 'test.two',
      isActive: () => true,
    });
    try {
      await assert.rejects(wrong.openDatabase({ name: 'game', migrations }), /owner/);
    } finally {
      await wrong.dispose();
    }
  }));
test('失败迁移整批回滚，保留旧表和账本；升级前备份失败阻断修改', async () =>
  fixture(async (root, storage) => {
    let db = await storage.openDatabase({ name: 'game', migrations: [initial] });
    await db.run("INSERT INTO scores VALUES('player',11)");
    await db.close();
    const bad = {
      id: '1001_bad',
      sql: 'ALTER TABLE scores ADD COLUMN lost TEXT; UPDATE scores SET score=100; INSERT INTO missing VALUES(1);',
    };
    await assert.rejects(
      storage.openDatabase({ name: 'game', migrations: [initial, bad] }),
      /升级失败/,
    );
    db = await storage.openDatabase({ name: 'game', migrations: [initial] });
    assert.deepEqual(await db.get('SELECT * FROM scores'), { id: 'player', score: 11 });
    await db.close();
    const backups = join(root, 'one/databases/backups');
    // 在独立插件目录验证备份失败路径，不删除已有备份。
    const directory = join(root, 'no-backup');
    await mkdir(join(directory, 'databases'), { recursive: true });
    const blocked = createPluginStorage({
      directory,
      pluginId: 'test.blocked',
      isActive: () => true,
    });
    try {
      await (await blocked.openDatabase({ name: 'game', migrations: [initial] })).close();
      await writeFile(join(directory, 'databases/backups'), 'not a directory');
      await assert.rejects(
        blocked.openDatabase({
          name: 'game',
          migrations: [
            initial,
            { id: '1001_new', sql: 'ALTER TABLE scores ADD COLUMN blocked TEXT;' },
          ],
        }),
      );
      const original = await blocked.openDatabase({ name: 'game', migrations: [initial] });
      assert.equal((await original.all('PRAGMA table_info(scores)')).length, 2);
    } finally {
      await blocked.dispose();
    }
    assert.equal((await readdir(backups)).length, 1);
  }));
test('接管旧鲨鱼存档保留源文件，后续启动只读托管库；事务逃逸不能提交部分迁移', async () =>
  fixture(async (root, storage) => {
    await mkdir(join(root, 'one'), { recursive: true });
    const path = join(root, 'one/rounds.sqlite');
    const legacy = new DatabaseSync(path);
    legacy.exec(
      "PRAGMA journal_mode=WAL; CREATE TABLE rounds(scope TEXT PRIMARY KEY,state TEXT); INSERT INTO rounds VALUES('a','saved-trap');",
    );
    const options = {
      name: 'rounds',
      legacyFile: 'rounds.sqlite',
      migrations: [
        {
          id: '1000_initial',
          sql: 'CREATE TABLE IF NOT EXISTS rounds(scope TEXT PRIMARY KEY,state TEXT);',
        },
      ],
    };
    try {
      const managed = await storage.openDatabase(options);
      assert.equal((await managed.get('SELECT state FROM rounds'))?.['state'], 'saved-trap');
      await managed.run("UPDATE rounds SET state='pressed'");
      assert.equal(legacy.prepare('SELECT state FROM rounds').get()?.['state'], 'saved-trap');
      await managed.close();
      assert.equal(
        (await (await storage.openDatabase(options)).get('SELECT state FROM rounds'))?.['state'],
        'pressed',
      );
      await assert.rejects(
        storage.openDatabase({
          name: 'escape',
          migrations: [{ id: '1000_initial', sql: 'CREATE TABLE partial(id); COMMIT; SELECT 1;' }],
        }),
        /升级失败/,
      );
      const repaired = await storage.openDatabase({
        name: 'escape',
        migrations: [{ id: '1000_initial', sql: 'CREATE TABLE partial(id);' }],
      });
      assert.equal((await repaired.all('SELECT * FROM partial')).length, 0);
    } finally {
      legacy.close();
    }
  }));
