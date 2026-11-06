import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { Umzug } from 'umzug';
import { z } from 'zod';
import type { DatabaseProgress } from '../../shared/contracts/database.ts';
import { StorageError, fail } from './errors.ts';
import { migrationHistoryCandidates } from './migration-lineage.ts';
import { migrationUtf16LengthV1 } from './migration-functions/0055-utf16-length.ts';

export const APPLICATION_ID = 0x4c494d41;
export interface Migration {
  id: string;
  checksum: string;
  sql: string;
}
const manifestSchema = z
  .array(
    z
      .object({
        id: z.string().regex(/^\d{4}_[a-z0-9_]+$/),
        file: z.string().regex(/^\d{4}_[a-z0-9_]+\.sql$/),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict(),
  )
  .min(1);

export function loadMigrations(directory: string): Migration[] {
  const manifest = manifestSchema.parse(
    JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8')),
  );
  let previous = '';
  return manifest.map((entry) => {
    if (entry.id <= previous || entry.file !== `${entry.id}.sql`) {
      fail('migration-manifest', `迁移清单顺序或文件名不兼容：${entry.id}`);
    }
    previous = entry.id;
    const sql = readFileSync(join(directory, entry.file), 'utf8').replace(/\r\n/g, '\n');
    const checksum = createHash('sha256').update(sql).digest('hex');
    if (checksum !== entry.sha256) {
      throw new StorageError({
        code: 'migration-resource-changed',
        message: `迁移发布内容校验失败：${entry.id}`,
        stage: 'checking',
        migrationId: entry.id,
      });
    }
    return { id: entry.id, sql, checksum };
  });
}

export function assertOwnership(db: DatabaseSync): void {
  const identity = db.prepare('PRAGMA application_id').get()!['application_id'];
  if (identity === APPLICATION_ID) return;
  const tables = db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all();
  if (identity !== 0 || tables.length !== 0)
    fail('wrong-database', '此文件不是兼容的 LimeA 数据库');
}

interface LedgerRow {
  id: string;
  checksum: string;
}
export function checkLedger(db: DatabaseSync, migrations: Migration[]): LedgerRow[] {
  const rows = db
    .prepare('SELECT id, checksum FROM _limea_migrations ORDER BY id')
    .all() as unknown as LedgerRow[];
  // 0050 首次提交前已有用户执行早期原文；只识别这一对已核实的摘要。
  // 必须同时携带冻结的 0052 补齐结构；保留原账本，备份及事务仍走正常升级流程。
  const canReconcileCommands = migrations.some(
    (entry) =>
      entry.id === '0052_command_lifecycle_reconcile' &&
      entry.checksum === '48f579802b287493d23062d7f8ff1ea3398e44abb2a2658361abea0677989c73',
  );
  // 0053 首次提交前已运行的精确原文有缺少的列、约束及审批类型。
  // 只有携带冻结补齐迁移才能接受；不改写旧账本，也不重放建表迁移。
  const canReconcileKnowledge = migrations.some(
    (entry) =>
      entry.id === '0055_knowledge_reconcile' &&
      entry.checksum === '019361ab52b39ea4384558e41425482fbc309586cb3c2a0b08f6553da7e5a8b7',
  );
  // 0034 的早期执行原文只有摘要表；必须带上冻结的补齐迁移才能兼容。
  const canReconcileCompaction = migrations.some(
    (entry) =>
      entry.id === '0056_context_compaction_reconcile' &&
      entry.checksum === '8b77edc81f394e18672f93af37d9e391f57275f59061a57cc67fc71b0389c562',
  );
  const matches = (expected: Migration | undefined, row: LedgerRow): boolean =>
    expected?.id === row.id &&
    (expected.checksum === row.checksum ||
      (canReconcileCommands &&
        row.id === '0050_command_lifecycle' &&
        expected.checksum === 'e59e1e07c247b5df3e970e0e60bdb587ea7e51b325aefc0f10a1b152354480f8' &&
        row.checksum === '701285c87533f0d85342ecc2f56bfb2363869f51fdadc700ea873958c296acaa') ||
      (canReconcileKnowledge &&
        row.id === '0053_knowledge' &&
        expected.checksum === 'edc0ae44d913f0013570aa768d2378d6e79a2964e25c8a1eb28602e29de02307' &&
        row.checksum === '61ae40cbc0d89c7c68ca2e04b436e37d9fc7e0a16c8877186fc0c96133d17bc0') ||
      (canReconcileCompaction &&
        row.id === '0034_context_compaction' &&
        expected.checksum === 'dce9ae460843fb7c499b89e5035dfdd541bc5c8a35d5b4620fc772a2841ab998' &&
        row.checksum === 'dfea2a1cddf474a70b1dce7ba8ce538a5aa188a564d612b018d397ea4709e93b') ||
      // 已核实的 0054 早期原文只多两个末尾换行，不泛化忽略其他空白变化。
      (row.id === '0054_context_archive' &&
        expected.checksum === 'abd3db9d19d50f5e33b3475d69fd170351c0c7c691874a2b5f3bf7d6595b9a78' &&
        row.checksum === 'ed57afdbf647d10087fc2791bb4f7f06d2e80ba451f893baf327e13971ac8819'));
  if (
    migrationHistoryCandidates(migrations, rows.at(-1)?.id).some((candidate) =>
      rows.every((row, index) => matches(candidate[index], row)),
    )
  )
    return rows;
  for (const [index, row] of rows.entries()) {
    const expected = migrations[index];
    if (!matches(expected, row)) {
      throw new StorageError({
        code: 'migration-history-incompatible',
        message: `迁移历史不兼容或内容被修改：${row.id}`,
        stage: 'checking',
        migrationId: row.id,
      });
    }
  }
  return rows;
}

export async function migrateDatabase(
  db: DatabaseSync,
  migrations: Migration[],
  report: (value: DatabaseProgress) => void,
  backupBeforeUpgrade: (from: string, to: string) => Promise<void>,
): Promise<void> {
  let progress: DatabaseProgress = {
    phase: 'waiting-for-lock',
    total: migrations.length,
    executed: 0,
    committed: 0,
  };
  const update = (patch: Partial<DatabaseProgress>): void => {
    progress = { ...progress, ...patch };
    report(progress);
  };
  const foreignKeys = db.prepare('PRAGMA foreign_keys').get()!['foreign_keys'] === 1;
  try {
    // SQLite documented table-rebuild procedure: disable before BEGIN, validate before COMMIT.
    // This preserves referencing tables, including features added on other branches.
    db.exec('PRAGMA foreign_keys=OFF');
    update({ phase: 'waiting-for-lock' });
    // 写锁先于账本检查。整个升级批次和账本在一个事务内提交。
    db.exec('BEGIN IMMEDIATE');
    update({ phase: 'checking' });
    assertOwnership(db);
    db.exec(`PRAGMA application_id = ${APPLICATION_ID};
      CREATE TABLE IF NOT EXISTS _limea_migrations (
        id TEXT PRIMARY KEY,
        checksum TEXT NOT NULL CHECK (length(checksum) = 64),
        applied_at INTEGER NOT NULL,
        execution_ms INTEGER NOT NULL CHECK (execution_ms >= 0)
      ) STRICT;`);
    const history = checkLedger(db, migrations);
    const applied = new Set(history.map((entry) => entry.id));
    const pending = migrations.filter((entry) => !applied.has(entry.id));
    update({ committed: history.length });
    if (history.length > 0 && history.length < migrations.length) {
      update({ phase: 'backing-up', migrationId: pending[0]!.id });
      await backupBeforeUpgrade(history.at(-1)!.id, migrations.at(-1)!.id);
    }
    const timings = new Map<string, number>();
    const byId = new Map(migrations.map((item) => [item.id, item]));
    const compactionRepair = byId.get('0056_context_compaction_reconcile');
    // 0054 已发布内容依赖请求表；精确早期 0034 必须在它之前补表。
    // 复用冻结且幂等的 0056 SQL，仍在正常备份之后、同一升级事务内；
    // 0056 按原顺序登记，任何后续失败都会连同这次补齐一起回滚。
    if (
      compactionRepair?.checksum ===
        '8b77edc81f394e18672f93af37d9e391f57275f59061a57cc67fc71b0389c562' &&
      history.some(
        (entry) =>
          entry.id === '0034_context_compaction' &&
          entry.checksum === 'dfea2a1cddf474a70b1dce7ba8ce538a5aa188a564d612b018d397ea4709e93b',
      ) &&
      !applied.has('0056_context_compaction_reconcile')
    ) {
      update({ phase: 'migrating', migrationId: '0056_context_compaction_reconcile' });
      db.exec(compactionRepair.sql);
    }
    const migrator = new Umzug<DatabaseSync>({
      context: db,
      logger: undefined,
      migrations: migrations.map((migration) => ({
        name: migration.id,
        async up({ context }) {
          update({ phase: 'migrating', migrationId: migration.id });
          const start = performance.now();
          // 冻结的 v1 语义：与知识库正文范围一样使用 UTF-16 单位。
          // SQLite length() 使用 Unicode 码点，含表情字符时不能替代 JS string.length。
          if (migration.id === '0055_knowledge_reconcile')
            context.function(
              'limea_utf16_length_v1',
              { deterministic: true },
              migrationUtf16LengthV1,
            );
          // 0041 的冻结表结构已包含 PopQuiz 及插件工具约束，覆盖 0036 的效果。
          // 从旧 Chat 升级时补记其已覆盖能力；重放 0036 会拒绝已有插件记录。
          // 此分支只在完整历史和摘要校验、升级备份之后进入，并与补齐其他迁移同事务。
          if (!(migration.id === '0036_pop_quiz' && applied.has('0041_plugin_tools')))
            context.exec(migration.sql);
          timings.set(migration.id, Math.round(performance.now() - start));
        },
      })),
      storage: {
        async executed() {
          return checkLedger(db, migrations).map((item) => item.id);
        },
        async logMigration({ name }) {
          db.prepare(
            'INSERT INTO _limea_migrations(id, checksum, applied_at, execution_ms) VALUES (?, ?, ?, ?)',
          ).run(name, byId.get(name)!.checksum, Date.now(), timings.get(name)!);
          update({ executed: progress.executed + 1 });
        },
        async unlogMigration() {
          fail('migration-down-disabled', '数据降级使用经过校验的备份恢复，不自动执行反向迁移');
        },
      },
    });
    await migrator.up();
    update({ phase: 'committing' });
    if (db.prepare('PRAGMA foreign_key_check').get())
      fail('migration-foreign-key', '迁移后的外键校验失败');
    db.exec('COMMIT');
    update({ committed: migrations.length });
  } catch (cause) {
    const secondaryErrors: string[] = [];
    if (db.isTransaction) {
      try {
        db.exec('ROLLBACK');
      } catch (error) {
        secondaryErrors.push(String(error));
      }
    }
    const detail =
      cause instanceof StorageError
        ? cause.detail
        : {
            code: 'migration-failed',
            message: cause instanceof Error ? cause.message : String(cause),
            stage: progress.phase,
            ...(progress.migrationId ? { migrationId: progress.migrationId } : {}),
          };
    throw new StorageError(
      { ...detail, ...(secondaryErrors.length ? { secondaryErrors } : {}) },
      cause,
    );
  } finally {
    if (foreignKeys && !db.isTransaction) db.exec('PRAGMA foreign_keys=ON');
  }
}
