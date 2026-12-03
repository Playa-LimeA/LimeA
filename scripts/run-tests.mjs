import { globSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

// Native Node tests share one build. The relay has its own runtime; packaged tests need a release.
const files = globSync(['src/**/*.test.ts', 'tests/**/*.test.ts', 'packages/**/*.test.ts'], {
  exclude: [
    '**/node_modules/**',
    '**/dist/**',
    'src/infrastructure/commands/command-sandbox-packaged.test.ts',
    'tests/package-contents.test.ts',
  ],
}).sort();
if (!files.length) throw new Error('No application tests discovered');
if (process.argv.includes('--list')) {
  console.log(files.join('\n'));
} else {
  const child = spawn(process.execPath, ['--test', '--test-concurrency=1', ...files], {
    stdio: 'inherit',
    windowsHide: true,
    env: { ...process.env, LIMEA_KNOWLEDGE_BUILD_DIRECTORY: resolve('out') },
  });
  child.once('error', (error) => {
    console.error(error);
    process.exitCode = 1;
  });
  child.once('exit', (code) => {
    process.exitCode = code ?? 1;
  });
}
