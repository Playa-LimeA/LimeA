import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import type { DatabaseProgress } from '../../shared/contracts/database.ts';
import {
  APPLICATION_ID,
  assertOwnership,
  checkLedger,
  loadMigrations,
  migrateDatabase,
} from './migrations.ts';
import type { Migration } from './migrations.ts';
import { createRepositories } from './repositories.ts';
import { recoverImageOutputs } from './image-outputs.ts';
import { fail, serializeFailure, StorageError } from './errors.ts';

export interface DatabaseOptions {
  databasePath: string;
  migrationsDirectory: string;
  onProgress?: (progress: DatabaseProgress) => void;
}

export function verifyDatabase(path: string, migrations: Migration[]): void {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    if (db.prepare('PRAGMA application_id').get()!['application_id'] !== APPLICATION_ID)
      fail('backup-identity', '备份不是 LimeA 数据库');
    if (
      db.prepare('PRAGMA integrity_check').get()!['integrity_check'] !== 'ok' ||
      db.prepare('PRAGMA foreign_key_check').get()
    )
      fail('backup-integrity', '备份完整性或关联约束检查失败');
    if (checkLedger(db, migrations).length === 0)
      fail('backup-history', '备份缺少已提交的初始迁移');
  } finally {
    db.close();
  }
}

export function sealBackup(path: string, migrations: Migration[]): void {
  // 备份是独立快照，不需要 WAL。封存为单文件，避免校验留下侧文件。
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode = DELETE');
  } finally {
    db.close();
  }
  verifyDatabase(path, migrations);
}

export async function openDatabase(options: DatabaseOptions) {
  if (!isAbsolute(options.databasePath) || !isAbsolute(options.migrationsDirectory))
    fail('database-path', '数据库和迁移目录必须使用绝对路径');
  let progress: DatabaseProgress = { phase: 'opening', total: 0, executed: 0, committed: 0 };
  const report = (value: DatabaseProgress): void => {
    progress = value;
    options.onProgress?.(value);
  };
  report(progress);
  let db: DatabaseSync | undefined;
  try {
    const migrations = loadMigrations(options.migrationsDirectory);
    mkdirSync(dirname(options.databasePath), { recursive: true });
    db = new DatabaseSync(options.databasePath);
    assertOwnership(db);
    report({ ...progress, phase: 'waiting-for-lock', total: migrations.length });
    db.exec(
      'PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;',
    );
    await migrateDatabase(db, migrations, report, async (from, to) => {
      const directory = join(dirname(options.databasePath), 'backups');
      mkdirSync(directory, { recursive: true });
      const destination = join(directory, `before-${from}-to-${to}-${randomUUID()}.sqlite`);
      // 写锁阻止旧事实继续变化；独立只读连接备份已提交的旧版本。
      // SQLite 不允许从自身持有写事务的连接执行备份。
      const source = new DatabaseSync(options.databasePath, { readOnly: true });
      try {
        await backup(source, destination);
      } finally {
        source.close();
      }
      sealBackup(destination, migrations);
      const snapshots = readdirSync(directory)
        .filter((file) =>
          /^before-\d{4}_[a-z0-9_]+-to-\d{4}_[a-z0-9_]+-[a-f0-9-]{36}\.sqlite$/.test(file),
        )
        .map((file) => ({ file, time: statSync(join(directory, file)).mtimeMs }))
        .sort((left, right) => right.time - left.time);
      for (const snapshot of snapshots.slice(5)) unlinkSync(join(directory, snapshot.file));
    });
    report({ ...progress, phase: 'recovering' });
    const repositories = createRepositories(db);
    const recoveredRuns = repositories.interruptRuns('process-interrupted');
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='computer_actions'").get())
      db.prepare(
        "UPDATE computer_actions SET status='unknown' WHERE status IN ('pending','responded')",
      ).run();
    repositories.recoverAutoSessionTitles();
    recoverImageOutputs(db);
    repositories.recoverConversationCommands();
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='subagent_tasks'").get())
      repositories.recoverAgentTasks();
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='memory_settings'").get())
      repositories.recoverMemoryJobs();
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='mcp_calls'").get()) {
      repositories.settleMcpCalls();
      for (const server of repositories.listMcpServers())
        if (server.generation)
          repositories.disconnectMcpServer({
            serverId: server.serverId,
            generation: server.generation,
          });
    }
    report({ ...progress, phase: 'ready', recoveredRuns });
    const connection = db;
    let closed = false;
    return {
      store: repositories,
      async backup(destination: string): Promise<void> {
        if (
          !isAbsolute(destination) ||
          resolve(destination) === resolve(options.databasePath) ||
          existsSync(destination)
        )
          fail('backup-path', '备份需要新的绝对路径，不能覆盖现有数据库');
        mkdirSync(dirname(destination), { recursive: true });
        await backup(connection, destination);
        sealBackup(destination, migrations);
      },
      close(): void {
        if (closed) return;
        let failure: unknown;
        try {
          repositories.interruptRuns('app-shutdown');
        } catch (error) {
          failure = error;
        }
        try {
          connection.close();
          closed = true;
        } catch (error) {
          if (failure) {
            throw new AggregateError([failure, error], '运行状态保存与关库失败', {
              // eslint-disable-next-line preserve-caught-error -- 首次保存失败是 cause；当前关库错误保留在 errors 中
              cause: failure,
            });
          }
          throw error;
        }
        if (failure) throw failure;
      },
    };
  } catch (cause) {
    const detail = serializeFailure(cause);
    const secondaryErrors = [...(detail.secondaryErrors ?? [])];
    try {
      db?.close();
    } catch (error) {
      secondaryErrors.push(String(error));
    }
    const stage = detail.stage ?? progress.phase;
    report({ ...progress, phase: 'failed' });
    throw new StorageError(
      { ...detail, stage, ...(secondaryErrors.length ? { secondaryErrors } : {}) },
      cause,
    );
  }
}
