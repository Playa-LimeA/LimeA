import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';

test(
  'real independent command processes with no deadline in full and restricted modes',
  { timeout: 120000, skip: process.platform !== 'win32' },
  async () => {
    const { stdout } = await promisify(execFile)(
      createRequire(import.meta.url)('electron') as string,
      ['tests/fixtures/command-concurrency-runner.ts'],
      { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, timeout: 110000 },
    );
    assert.match(stdout, /"checks":2,"result":"PASS"/);
  },
);
