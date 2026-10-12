import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, unlinkSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { loadMigrations } from './migrations.ts';
import { sealBackup } from './open-database.ts';
import { fail } from './errors.ts';

// 离线维护入口：调用方必须先关闭业务后台及所有数据库连接。
// 先生成并校验一致性副本，再替换；原库及其 WAL 保留用于诊断/回退。
export async function restoreDatabase(options: {
  databasePath: string;
  backupPath: string;
  migrationsDirectory: string;
}): Promise<{ previousPath: string | null }> {
  const { databasePath, backupPath, migrationsDirectory } = options;
  if (
    ![databasePath, backupPath, migrationsDirectory].every(isAbsolute) ||
    resolve(databasePath) === resolve(backupPath)
  )
    fail('restore-path', '恢复路径必须是不同的绝对路径');
  const migrations = loadMigrations(migrationsDirectory);
  mkdirSync(dirname(databasePath), { recursive: true });
  const token = randomUUID();
  const staging = `${databasePath}.restore-${token}`;
  const previous = `${databasePath}.previous-${token}`;
  const moved: string[] = [];
  try {
    const source = new DatabaseSync(backupPath, { readOnly: true });
    try {
      await backup(source, staging);
    } finally {
      source.close();
    }
    sealBackup(staging, migrations);
    for (const suffix of ['', '-wal', '-shm']) {
      if (existsSync(databasePath + suffix)) {
        renameSync(databasePath + suffix, previous + suffix);
        moved.push(suffix);
      }
    }
    renameSync(staging, databasePath);
    return { previousPath: moved.includes('') ? previous : null };
  } catch (error) {
    // 如果备份校验或移动过程失败，恢复所有已经移走的原文件。
    const errors: unknown[] = [error];
    for (const suffix of [...moved].reverse()) {
      try {
        if (!existsSync(databasePath + suffix))
          renameSync(previous + suffix, databasePath + suffix);
      } catch (rollbackError) {
        errors.push(rollbackError);
      }
    }
    try {
      if (existsSync(staging)) unlinkSync(staging);
    } catch (cleanupError) {
      errors.push(cleanupError);
    }
    if (errors.length > 1)
      throw new AggregateError(errors, '恢复失败且回退或清理失败', { cause: error });
    throw error;
  }
}
