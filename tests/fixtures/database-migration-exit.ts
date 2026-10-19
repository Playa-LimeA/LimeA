import { openDatabase } from '../../src/infrastructure/database/open-database.ts';

const [databasePath, migrationsDirectory, point] = process.argv.slice(2);
await openDatabase({
  databasePath: databasePath ?? '',
  migrationsDirectory: migrationsDirectory ?? '',
  onProgress(progress) {
    if (progress.phase !== 'committing') return;
    if (
      (point === 'before' && progress.committed < progress.total) ||
      (point === 'after' && progress.committed === progress.total)
    ) {
      // 在生产迁移器的真实提交边界结束进程，不走正常关库路径。
      process.exit(77);
    }
  },
});
process.exit(78);
