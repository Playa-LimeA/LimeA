import { probeWindowsProcess } from '../../infrastructure/commands/windows-process-probe.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gameCommand, openGame, verifyCandidate } from './game-input.ts';
import { gameInputSha256 } from './game-integrity.ts';
const root = resolve('resources/game-input/win-x64');
const exe = join(root, 'LimeAGame.exe');
const fake = {
  game: true,
  id: 1,
  pid: process.pid,
  exe: process.execPath,
  title: 'StarRail',
  start: '3',
  label: 'fixture',
  geometry: '',
  dpi: 96,
};
const windows = process.platform === 'win32' && process.arch === 'x64';
test('游戏助手只接收已换算的屏幕坐标或单个虚拟键', () => {
  assert.equal(
    gameCommand(
      { method: 'click', args: { x: 3, y: 1 }, point: { x: -297, y: 11 }, description: '' },
      1,
    ),
    'P 1 C -297 11',
  );
  assert.equal(
    gameCommand({ method: 'pressKey', args: { key: 'w' }, point: undefined, description: '' }, 2),
    'P 2 K 87 0',
  );
  assert.equal(
    gameCommand(
      { method: 'pressKey', args: { key: 'escape' }, point: undefined, description: '' },
      3,
    ),
    'P 3 K 27 0',
  );
});
test(
  '助手固定摘要、协议自检、伪造窗口与错误文件拒绝，不触发系统授权',
  { skip: !windows },
  async () => {
    assert.equal(createHash('sha256').update(readFileSync(exe)).digest('hex'), gameInputSha256);
    const run = (...args: string[]) => execFileSync(exe, args, { windowsHide: true });
    run('--self-test');
    const own = probeWindowsProcess(process.pid);
    assert.equal(own.status, 'alive');
    assert.throws(() => run('--check-host', String(process.pid), own.creationFileTime));
    assert.throws(() => run('--verify-file', exe));
    assert.throws(() => run('--probe', '1', String(process.pid), '3'));
    assert.equal(await verifyCandidate(root, fake), false);
    await assert.rejects(openGame(root, fake, AbortSignal.timeout(5000)), /已关闭|未授权/);
    await assert.rejects(
      openGame(root, { ...fake, game: false }, AbortSignal.timeout(5000)),
      /未选择/,
    );
    await assert.rejects(openGame(root, fake, AbortSignal.abort()), { name: 'AbortError' });
  },
);
