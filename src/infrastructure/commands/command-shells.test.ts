import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import electron from 'electron';
test(
  '真实 CMD 与 PowerShell 5.1 的编码、退出码、授权撤回、联网、截止和停止',
  { skip: process.platform !== 'win32' || process.arch !== 'x64', timeout: 100000 },
  async () => {
    const { stdout } = await promisify(execFile)(
      electron as unknown as string,
      ['tests/fixtures/command-shells-runner.ts'],
      {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        windowsHide: true,
        timeout: 90000,
        maxBuffer: 1024 * 1024,
      },
    );
    assert.match(stdout, /"checks":\d+,"result":"PASS"/);
  },
);
