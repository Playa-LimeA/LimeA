import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';

test(
  '打包资源中的 MXC 接口、原生库和辅助进程保持真实隔离行为',
  { timeout: 120000, skip: process.platform !== 'win32' || process.arch !== 'x64' },
  async () => {
    const packageDirectory = resolve(process.env.LIMEA_TEST_PACKAGE_DIR ?? 'release/win-unpacked');
    const { stdout } = await promisify(execFile)(
      resolve(packageDirectory, 'LimeA.exe'),
      ['tests/fixtures/command-sandbox-runner.ts'],
      {
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
          LIMEA_COMMAND_RESOURCE_BASE: resolve(packageDirectory, 'resources/app.asar/out/main'),
        },
        windowsHide: true,
        timeout: 110000,
        maxBuffer: 1024 * 1024,
      },
    );
    assert.match(stdout, /"result":"PASS"/);
  },
);
