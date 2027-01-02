import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const [tool, ...args] = process.argv.slice(2);
const executables = { cf: 'bin/cf', vitest: 'vitest.mjs' };
if (!Object.hasOwn(executables, tool)) throw new Error('Unsupported project tool');
const executable = resolve(dirname(require.resolve(`${tool}/package.json`)), executables[tool]);
const environment = { ...process.env, CF_SEND_TELEMETRY: 'false' };
if (process.platform === 'win32') {
  // workerd cannot create its cache under this host's redirected system temp directory.
  const temporary = resolve(root, '.tmp');
  await mkdir(temporary, { recursive: true });
  environment.TEMP = temporary;
  environment.TMP = temporary;
  // 开发服务的注册表默认写到 AppData 下，同样可能没有权限。
  environment.XDG_CONFIG_HOME = resolve(temporary, 'config');
}
const child = spawn(process.execPath, [executable, ...args], {
  cwd: root,
  env: environment,
  stdio: 'inherit',
  windowsHide: true,
});
child.once('error', () => {
  process.exitCode = 1;
});
child.once('exit', (code) => {
  process.exitCode = code ?? 1;
});
