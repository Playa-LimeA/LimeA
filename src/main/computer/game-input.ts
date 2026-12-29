import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, parse, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { probeWindowsProcess } from '../../infrastructure/commands/windows-process-probe.ts';
import { gameInputSha256 } from './game-integrity.ts';
import type { visualPlan } from './visual.ts';
import type { WindowTarget } from './windows.ts';

type Plan = ReturnType<typeof visualPlan>;
export interface GameBroker {
  prepare(plan: Plan, observedTick?: number): Promise<number>;
  commit(beforeInput: () => void): Promise<void>;
}

// Keep directory names and file content stable across the whole UAC prompt, including cancellation.
function lockHelper(file: string) {
  const k = createRequire(import.meta.url)('koffi').load('kernel32.dll');
  const open = k.func(
    'uintptr_t CreateFileW(void*,uint32_t,uint32_t,void*,uint32_t,uint32_t,void*)',
  );
  const info = k.func('int GetFileInformationByHandle(uintptr_t,void*)');
  const close = k.func('int CloseHandle(uintptr_t)');
  const locked: (number | bigint)[] = [];
  const release = () => {
    while (locked.length) close(locked.pop());
  };
  try {
    let dir = parse(file).root;
    if (!/^[a-z]:\\$/i.test(dir)) throw Error('需要本地组件');
    for (const part of file.slice(dir.length).split('\\')) {
      dir = join(dir, part);
      const leaf = dir === file;
      const handle = open(
        Buffer.from(dir + '\0', 'utf16le'),
        leaf ? 0x80000000 : 0x80,
        leaf ? 1 : 3,
        null,
        3,
        0x02200000,
        null,
      );
      const buf = Buffer.alloc(52);
      if (!info(handle, buf)) {
        close(handle);
        throw Error('无法锁定游戏助手');
      }
      locked.push(handle);
      const attrs = buf.readUInt32LE();
      if (attrs & 0x400 || !!(attrs & 16) === leaf) throw Error('游戏助手路径无效');
    }
    if (createHash('sha256').update(readFileSync(file)).digest('hex') !== gameInputSha256)
      throw Error('游戏助手校验失败');
    return release;
  } catch (err) {
    release();
    throw err;
  }
}
function start(root: string, args: string[], signal: AbortSignal) {
  signal.throwIfAborted();
  const file = resolve(root, 'LimeAGame.exe');
  const release = lockHelper(file);
  try {
    const SystemRoot = process.env.SystemRoot!;
    const child = spawn(file, args, {
      windowsHide: true,
      cwd: join(SystemRoot, 'System32'),
      env: { SystemRoot },
      stdio: 'pipe',
    });
    const kill = () => {
      child.kill();
    };
    signal.addEventListener('abort', kill, { once: true });
    child.once('close', () => {
      signal.removeEventListener('abort', kill);
      release();
    });
    child.stdin.on('error', kill);
    return child;
  } catch (err) {
    release();
    throw err;
  }
}
function identity(target: WindowTarget) {
  if (!target.game) throw Error('未选择游戏');
  return [String(target.id), String(target.pid), target.start];
}
export async function verifyCandidate(root: string, target: WindowTarget) {
  try {
    const child = start(root, ['--probe', ...identity(target)], AbortSignal.timeout(8000));
    return await new Promise<boolean>((done) => {
      child.once('error', () => done(false));
      child.once('close', (code) => done(code === 0));
    });
  } catch {
    return false;
  }
}

const keys: Record<string, number> = {
  tab: 9,
  escape: 27,
  space: 32,
  end: 35,
  home: 36,
  left: 37,
  up: 38,
  right: 39,
  down: 40,
};
export function gameCommand(plan: Plan, seq: number) {
  const key = 'key' in plan.args ? plan.args.key : undefined;
  if (plan.method === 'pressKey' && key) {
    const vk = keys[key] ?? (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);
    if (!vk) throw Error('未知按键');
    return ['P', seq, 'K', vk, 0].join(' ');
  }
  if (!plan.point) throw Error('未定位');
  return ['P', seq, plan.method === 'click' ? 'C' : 'M', plan.point.x, plan.point.y].join(' ');
}
export async function openGame(
  root: string,
  target: WindowTarget,
  signal: AbortSignal,
  continuous = false,
): Promise<GameBroker> {
  const mode = continuous ? 'continuous' : 'step';
  const host = probeWindowsProcess(process.pid);
  if (host.status !== 'alive') throw Error('无法确认应用身份');
  const child = start(
    root,
    ['--launch', ...identity(target), String(process.pid), host.creationFileTime, mode],
    signal,
  );
  const output = createInterface({ input: child.stdout });
  let seq = 0,
    armed = false,
    expires = 0,
    ended = false;
  let pending: PromiseWithResolvers<string> | undefined;
  const finish = () => {
    if (ended) return;
    ended = true;
    child.kill();
    pending?.reject(Error('游戏输入助手已关闭或 Windows 未授权'));
  };
  child.on('error', finish);
  child.once('close', finish);
  output.on('line', (line) => {
    if (!pending || signal.aborted) return finish();
    const waiting = pending;
    pending = undefined;
    waiting.resolve(line);
  });
  async function exchange(ms: number, cmd?: string) {
    signal.throwIfAborted();
    if (ended || pending) throw Error('游戏输入助手不可用');
    pending = Promise.withResolvers<string>();
    const result = pending.promise;
    const timer = setTimeout(finish, ms);
    try {
      if (cmd) child.stdin.write(cmd + '\n');
      const line = await result;
      signal.throwIfAborted();
      return line;
    } finally {
      clearTimeout(timer);
    }
  }
  if ((await exchange(60000)) !== 'READY ' + mode) {
    finish();
    throw Error('初始化失败');
  }
  return {
    async prepare(plan, observedTick) {
      if (armed) throw Error('上一步未结束');
      const command = gameCommand(plan, ++seq);
      if (continuous !== (observedTick !== undefined)) throw Error('输入模式不匹配');
      const response = await exchange(
        continuous ? 3000 : 22000,
        continuous ? command + ' ' + observedTick : command,
      );
      const match = /^A (\d+) (\d+)$/.exec(response);
      if (!match || Number(match[1]) !== seq || (continuous && Number(match[2]) !== observedTick))
        throw Error('未确认');
      armed = true;
      expires = performance.now() + 2600;
      return Number(match[2]);
    },
    async commit(beforeInput) {
      signal.throwIfAborted();
      if (
        !armed ||
        ended ||
        pending ||
        !child.stdin.writable ||
        child.exitCode !== null ||
        performance.now() >= expires
      )
        throw Error('确认已过期');
      beforeInput();
      armed = false;
      if ((await exchange(3500, 'C ' + seq)) !== 'D ' + seq) throw Error('游戏操作结果未知');
    },
  };
}
