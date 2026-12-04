import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import test from 'node:test';

test(
  'Windows windows-acl 受限令牌真实写入/删除隔离、外部授权撤销、跨工作区隔离与进程树停止',
  { timeout: 120000, skip: process.platform !== 'win32' || process.arch !== 'x64' },
  async () => {
    const electron = createRequire(import.meta.url)('electron') as string;
    const { stdout, stderr } = await promisify(execFile)(
      electron,
      ['tests/fixtures/windows-acl-sandbox-runner.ts'],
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
