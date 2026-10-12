import { openDatabase } from '../../out/storage/infrastructure/database/open-database.js';

const [databasePath, migrationsDirectory, point] = process.argv.slice(2);
await openDatabase({
  databasePath,
  migrationsDirectory,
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
