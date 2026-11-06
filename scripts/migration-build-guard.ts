import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';

interface CheckedMigrations {
  files: { file: string; source: string }[];
  watchFiles: string[];
  history: 'complete' | 'shallow' | 'none';
}

export function migrationBuildGuard(
  options: { project?: string; checkerPath?: string } = {},
): Plugin {
  const project = resolve(options.project ?? '.');
  const checker = options.checkerPath ?? resolve(project, 'scripts/check-database-migrations.mjs');
  let startedFiles: string | undefined;
  const check = (): CheckedMigrations =>
    JSON.parse(
      execFileSync(process.execPath, [checker, '--project', project, '--snapshot'], {
        cwd: project,
        encoding: 'utf8',
        windowsHide: true,
        maxBuffer: 32 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    );
  return {
    name: 'limea-migration-freeze',
    enforce: 'pre',
    buildStart() {
      // 即使首次预检失败，也要监听修复后的文件，允许 watch 模式恢复。
      this.addWatchFile(resolve(project, 'src/infrastructure/database/migrations'));
      this.addWatchFile(resolve(project, 'src/infrastructure/database/migration-functions'));
      this.addWatchFile(checker);
      const checked = check();
      startedFiles = JSON.stringify(checked.files);
      for (const file of checked.watchFiles) this.addWatchFile(file);
      if (checked.history !== 'complete')
        this.warn('迁移发布历史覆盖受限；发布验证应使用完整 Git 历史。');
    },
    buildEnd(error) {
      if (error) return;
      // Vite 在 renderStart 清空输出目录；转换阶段出现的变化要在它之前拒绝。
      if (startedFiles !== JSON.stringify(check().files))
        throw new Error('迁移在构建期间改变，请等待下一次重新构建；本次保留已有产物。');
    },
    generateBundle() {
      // 再查账本，并发出本次已经验证的字节；不在校验后重新读一份可能改变的 SQL。
      const checked = check();
      if (startedFiles !== JSON.stringify(checked.files))
        throw new Error('迁移在构建期间改变，请等待下一次重新构建；本次不写入混合版本产物。');
      for (const file of checked.watchFiles) this.addWatchFile(file);
      for (const file of checked.files)
        this.emitFile({
          type: 'asset',
          fileName: `database-migrations/${file.file}`,
          source: file.source,
        });
    },
  };
}
