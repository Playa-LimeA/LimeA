import { DatabaseSync, backup, constants } from 'node:sqlite';
import { mkdir, lstat, realpath, link, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Umzug } from 'umzug';
import type { PluginDatabaseStatement, PluginDatabaseResult } from '@limea/plugin-api';
import {
  databaseOptionsSchema,
  pluginStorageId,
  PluginDatabaseError,
  type PluginDatabaseWorkerData,
} from './database-protocol.ts';

const APPLICATION_ID = 0x4c504442;
const reserved = (name: string | null) => name?.toLowerCase().startsWith('_limea_');
/** 这些约束保护托管连接、路径和迁移事务；不把可信插件代码包装成系统沙箱。 */
function pluginSql<T>(db: DatabaseSync, action: () => T): T {
  db.setAuthorizer((operation, first, second) => {
    if (
      reserved(first) ||
      reserved(second) ||
      [
        constants.SQLITE_ATTACH,
        constants.SQLITE_DETACH,
        constants.SQLITE_TRANSACTION,
        constants.SQLITE_SAVEPOINT,
      ].includes(operation) ||
      (operation === constants.SQLITE_PRAGMA &&
        [
          'writable_schema',
          'ignore_check_constraints',
          'foreign_keys',
          'journal_mode',
          'synchronous',
          'application_id',
          'locking_mode',
        ].includes(first?.toLowerCase() ?? ''))
    )
      return constants.SQLITE_DENY;
    return constants.SQLITE_OK;
  });
  try {
    return action();
  } finally {
    db.setAuthorizer(null);
  }
}
async function regularFile(path: string): Promise<boolean> {
  const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!stat) return false;
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
    throw new PluginDatabaseError('plugin-database-path');
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const sidecar = await lstat(path + suffix).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (sidecar && (!sidecar.isFile() || sidecar.isSymbolicLink() || sidecar.nlink !== 1))
      throw new PluginDatabaseError('plugin-database-path');
  }
  return true;
}
async function childDirectory(parent: string, name: string): Promise<string> {
  const path = join(parent, name);
  await mkdir(path, { recursive: true });
  if ((await lstat(path)).isSymbolicLink() || resolve(await realpath(path)) !== resolve(path))
    throw new PluginDatabaseError('plugin-database-path');
  return path;
}
function verify(db: DatabaseSync): void {
  if (
    db.prepare('PRAGMA integrity_check').get()?.['integrity_check'] !== 'ok' ||
    db.prepare('PRAGMA foreign_key_check').get()
  )
    throw new PluginDatabaseError('plugin-database-integrity');
}

export async function openPluginDatabaseStore(input: PluginDatabaseWorkerData) {
  pluginStorageId.parse(input.pluginId);
  const options = databaseOptionsSchema.parse(input.options);
  // 上层先对插件数据目录的完整路径做规范化，禁止目录链接合并不同插件的存档。
  await mkdir(input.directory, { recursive: true });
  if (
    (await lstat(input.directory)).isSymbolicLink() ||
    resolve(await realpath(input.directory)) !== resolve(input.directory)
  )
    throw new PluginDatabaseError('plugin-database-path');
  const directory = await childDirectory(input.directory, 'databases');
  const target = join(directory, options.name + '.sqlite');
  const existing = await regularFile(target);
  const staging = existing ? undefined : join(directory, `.opening-${randomUUID()}.sqlite`);
  const path = staging ?? target;
  let db: DatabaseSync | undefined;
  try {
    if (staging && options.legacyFile) {
      const legacy = join(input.directory, options.legacyFile);
      if (await regularFile(legacy)) {
        const source = new DatabaseSync(legacy, { readOnly: true });
        try {
          verify(source);
          if (
            source.prepare('PRAGMA application_id').get()?.['application_id'] !== 0 ||
            source.prepare("SELECT 1 FROM sqlite_schema WHERE name GLOB '_limea_*'").get()
          )
            throw new PluginDatabaseError('plugin-database-owner');
          await backup(source, staging);
        } finally {
          source.close();
        }
      }
    }
    db = new DatabaseSync(path);
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;');
    if (existing) {
      if (db.prepare('PRAGMA application_id').get()?.['application_id'] !== APPLICATION_ID)
        throw new PluginDatabaseError('plugin-database-owner');
      const owner = db.prepare('SELECT plugin_id, database_name FROM _limea_plugin_identity').get();
      if (owner?.['plugin_id'] !== input.pluginId || owner['database_name'] !== options.name)
        throw new PluginDatabaseError('plugin-database-owner');
    }
    const connection = db;
    connection.exec('BEGIN IMMEDIATE');
    try {
      if (!existing) {
        connection.exec(`PRAGMA application_id=${APPLICATION_ID};
          CREATE TABLE _limea_plugin_identity (singleton INTEGER PRIMARY KEY CHECK(singleton=1), plugin_id TEXT NOT NULL, database_name TEXT NOT NULL) STRICT;
          CREATE TABLE _limea_plugin_migrations (id TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL) STRICT;`);
        connection
          .prepare('INSERT INTO _limea_plugin_identity VALUES(1,?,?)')
          .run(input.pluginId, options.name);
      }
      const migrations = options.migrations.map((migration) => {
        const sql = migration.sql.replace(/\r\n/g, '\n');
        return { ...migration, sql, checksum: createHash('sha256').update(sql).digest('hex') };
      });
      const applied = connection
        .prepare('SELECT id,checksum FROM _limea_plugin_migrations ORDER BY rowid')
        .all();
      if (
        applied.some(
          (row, index) =>
            row['id'] !== migrations[index]?.id || row['checksum'] !== migrations[index]?.checksum,
        )
      )
        throw new PluginDatabaseError('plugin-database-migration-changed');
      if (existing && applied.length < migrations.length) {
        const backups = await childDirectory(directory, 'backups');
        const source = new DatabaseSync(target, { readOnly: true });
        try {
          const snapshot = join(backups, `${options.name}-${Date.now()}-${randomUUID()}.sqlite`);
          await backup(source, snapshot);
          const saved = new DatabaseSync(snapshot);
          try {
            saved.exec('PRAGMA journal_mode=DELETE');
            verify(saved);
          } finally {
            saved.close();
          }
        } finally {
          source.close();
        }
      }
      const migrator = new Umzug({
        context: connection,
        logger: undefined,
        migrations: migrations.map((migration) => ({
          name: migration.id,
          async up() {
            pluginSql(connection, () => connection.exec(migration.sql));
          },
        })),
        storage: {
          async executed() {
            return connection
              .prepare('SELECT id FROM _limea_plugin_migrations ORDER BY rowid')
              .all()
              .map((row) => String(row['id']));
          },
          async logMigration({ name }) {
            connection
              .prepare('INSERT INTO _limea_plugin_migrations VALUES(?,?,?)')
              .run(name, migrations.find((m) => m.id === name)!.checksum, Date.now());
          },
          async unlogMigration() {
            throw new PluginDatabaseError('plugin-database-downgrade');
          },
        },
      });
      await migrator.up();
      if (applied.length < migrations.length) verify(connection);
      connection.exec('COMMIT');
    } catch (cause) {
      if (connection.isTransaction) connection.exec('ROLLBACK');
      if (cause instanceof PluginDatabaseError) throw cause;
      throw new PluginDatabaseError(
        'plugin-database-migration-failed',
        '插件数据库升级失败，原数据已保留',
        { cause },
      );
    }
    if (staging) {
      // 完整成功后才发布文件；硬链接的独占创建防止两个注册者互相覆盖。
      connection.exec('PRAGMA journal_mode=DELETE');
      connection.close();
      db = undefined;
      await link(staging, target);
      await unlink(staging);
      db = new DatabaseSync(target);
    }
    const ready = db!;
    ready.exec(
      'PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;',
    );
    const statement = (input: PluginDatabaseStatement): PluginDatabaseResult =>
      pluginSql(ready, () => {
        const prepared = ready.prepare(input.sql);
        const params = [...(input.params ?? [])];
        if (input.result === 'all') return prepared.all(...params);
        if (input.result === 'get') return prepared.get(...params) ?? null;
        return prepared.run(...params);
      });
    return {
      statement,
      transaction(statements: readonly PluginDatabaseStatement[]) {
        ready.exec('BEGIN IMMEDIATE');
        try {
          const results = statements.map(statement);
          ready.exec('COMMIT');
          return results;
        } catch (error) {
          if (ready.isTransaction) ready.exec('ROLLBACK');
          throw error;
        }
      },
      close: () => ready.close(),
    };
  } catch (error) {
    db?.close();
    throw error;
  } finally {
    if (staging) await unlink(staging).catch(() => {});
  }
}
