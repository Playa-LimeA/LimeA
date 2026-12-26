import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import test from 'node:test';
import { withWindowsSystem32First } from './mxc-runtime.ts';

test('withWindowsSystem32First 在 Windows 上临时将 System32 置顶并在结束后恢复', async () => {
  const env: NodeJS.ProcessEnv = {
    SystemRoot: 'C:\\Windows',
    Path: 'C:\\Program Files\\Git\\usr\\bin;C:\\Windows\\System32',
  };
  let observed: string | undefined;
  const result = await withWindowsSystem32First(
    async () => {
      observed = env['Path'];
      return 'ok';
    },
    env,
    'win32',
  );
  assert.equal(result, 'ok');
  assert.equal(
    observed,
    'C:\\Windows\\System32;C:\\Program Files\\Git\\usr\\bin;C:\\Windows\\System32',
  );
  assert.equal(env['Path'], 'C:\\Program Files\\Git\\usr\\bin;C:\\Windows\\System32');
});

test('withWindowsSystem32First 抛错时也会恢复原 PATH，且已置顶或非 Windows 不改写', async () => {
  const env: NodeJS.ProcessEnv = {
    SystemRoot: 'C:\\Windows',
    PATH: 'C:\\msys64\\usr\\bin',
  };
  await assert.rejects(
    withWindowsSystem32First(
      async () => {
        assert.equal(env['PATH'], 'C:\\Windows\\System32;C:\\msys64\\usr\\bin');
        throw new Error('boom');
      },
      env,
      'win32',
    ),
    /boom/,
  );
  assert.equal(env['PATH'], 'C:\\msys64\\usr\\bin');

  const alreadyFirst: NodeJS.ProcessEnv = {
    SystemRoot: 'C:\\Windows',
    Path: 'c:\\windows\\system32\\;C:\\Program Files\\Git\\usr\\bin',
  };
  await withWindowsSystem32First(
    async () => {
      assert.equal(
        alreadyFirst['Path'],
        'c:\\windows\\system32\\;C:\\Program Files\\Git\\usr\\bin',
      );
    },
    alreadyFirst,
    'win32',
  );

  const linuxEnv: NodeJS.ProcessEnv = { PATH: '/usr/local/bin:/usr/bin' };
  await withWindowsSystem32First(
    async () => {
      assert.equal(linuxEnv['PATH'], '/usr/local/bin:/usr/bin');
    },
    linuxEnv,
    'linux',
  );
});

test(
  'Windows 下 withWindowsSystem32First 让 whoami /user 命中系统原生程序',
  { skip: process.platform !== 'win32' },
  async () => {
    const output = await withWindowsSystem32First(async () =>
      execSync('whoami /user /fo csv /nh', {
        encoding: 'utf8',
        timeout: 3000,
        windowsHide: true,
      }).trim(),
    );
    assert.match(output, /"(S-[\d-]+)"/);
  },
);
