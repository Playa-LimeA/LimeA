import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import electron from 'electron';
test(
  '真实 CMD 与 PowerShell 5.1 的编码、退出码、授权撤回、联网、截止和停止',
  // 两个真实解释器串行执行 24 次沙箱启停，外层还需覆盖各次授权回收时间。
  { skip: process.platform !== 'win32' || process.arch !== 'x64', timeout: 250000 },
  async () => {
    const { stdout } = await promisify(execFile)(
      electron as unknown as string,
      ['tests/fixtures/command-shells-runner.ts'],
      {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        windowsHide: true,
        timeout: 240000,
        maxBuffer: 1024 * 1024,
      },
    );
    assert.match(stdout, /"checks":\d+,"result":"PASS"/);
  },
);
