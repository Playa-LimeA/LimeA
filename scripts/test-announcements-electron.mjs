import { spawnSync } from 'node:child_process';

// 固定缓存用例与发布构建的公网公告配置隔离。
const build = spawnSync('pnpm build', {
  env: { ...process.env, LIMEA_ANNOUNCEMENT_SOURCES: '' },
  shell: true,
  stdio: 'inherit',
});
if (build.error) throw build.error;
if (build.status !== 0) process.exit(build.status ?? 1);

const tests = spawnSync(
  process.execPath,
  [
    '--test',
    '--test-concurrency=1',
    'tests/announcement-center-electron.test.ts',
    'tests/first-launch-window-electron.test.ts',
  ],
  { stdio: 'inherit' },
);
if (tests.error) throw tests.error;
process.exitCode = tests.status ?? 1;
