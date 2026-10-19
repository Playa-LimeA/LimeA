import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import electron from 'electron';

test(
  'Windows 受限命令真实文件、授权撤回、网络和进程树边界',
  { timeout: 120000, skip: process.platform !== 'win32' || process.arch !== 'x64' },
  async () => {
    const { stdout, stderr } = await promisify(execFile)(
      electron as unknown as string,
      ['tests/fixtures/command-sandbox-runner.ts'],
      {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        windowsHide: true,
        timeout: 110000,
        maxBuffer: 1024 * 1024,
      },
    );
    assert.match(stdout, /"result":"PASS"/);
    assert.doesNotMatch(stderr, /HOST_FAILED|SANDBOX_EXECUTION_FAILED/);
  },
);
