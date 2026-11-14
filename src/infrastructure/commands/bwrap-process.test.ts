import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import type { CommandRecord, CommandScope } from '../../shared/contracts/commands.ts';
import {
  linuxBwrapPath,
  probeBwrap,
  processStart,
  readBwrapReceipt,
  reconcileBwrap,
  startBwrapProcess,
} from './bwrap-process.ts';

// 真实 bubblewrap 边界：只在 Linux x64 且系统允许非特权用户命名空间时运行。
const bwrap = linuxBwrapPath();
const usable =
  process.platform === 'linux' && process.arch === 'x64' && (await probeBwrap(bwrap)) === 'ready';
const skip = usable ? false : '需要 Linux 与可用的 bubblewrap';

async function fixture(t: test.TestContext) {
  // 工作区与外部目录放在家目录下，覆盖“家目录内容不可见、按授权逐项开放”的真实场景。
  const area = await realpath(await mkdtemp(join(homedir(), '.limea-bwrap-test-')));
  t.after(() => rm(area, { recursive: true, force: true }));
  const workspace = join(area, 'workspace');
  const outside = join(area, 'outside');
  const control = join(area, 'control');
  for (const dir of [workspace, outside, control]) await mkdir(dir);
  await writeFile(join(outside, 'secret.txt'), 'OUTSIDE_SECRET');
  let sequence = 0;
  const run = async (
    command: string,
    grants: { readPaths?: string[]; writePaths?: string[] } = {},
    mode: 'restricted' | 'full' = 'restricted',
  ) => {
    const record = {
      executionId: `exec-${++sequence}`,
      logVersion: `log-${sequence}`,
      cwd: workspace,
      command,
      permissionMode: mode === 'full' ? 'full' : 'auto',
      shell: { file: '/bin/bash', args: ['-c'], dialect: 'bash' },
    } as unknown as CommandRecord;
    const controller = new AbortController();
    const scope = {
      workspaceRoot: workspace,
      signal: controller.signal,
      ...grants,
    } as unknown as CommandScope;
    const child = await startBwrapProcess(record, scope, {
      controlDirectory: control,
      bwrap,
      environment: { PATH: process.env['PATH'], HOME: homedir(), LANG: 'C' },
      mode,
    });
    const collect = async (stream: Readable) => {
      let text = '';
      for await (const chunk of stream) text += chunk;
      return text;
    };
    const output = Promise.all([collect(child.stdout), collect(child.stderr)]);
    return { record, child, output, controller };
  };
  return { area, workspace, outside, control, run };
}

test(
  '受限执行：工作区可写，工作区外不可见且写只读挂载失败，家目录内容被临时目录覆盖',
  { skip },
  async (t) => {
    const f = await fixture(t);
    const ok = await f.run(`echo hi > out.txt && cat out.txt && ls "${homedir()}" | wc -l`);
    const ended = await ok.child.ended;
    const [stdout] = await ok.output;
    assert.equal(ended.exitCode, 0);
    assert.equal(ended.treeExited, true);
    assert.equal(await ok.child.cleanup(), true);
    // 家目录下只看得到为工作区创建的挂载点。
    assert.match(stdout, /^hi\n1\n$/);
    assert.equal(await readFile(join(f.workspace, 'out.txt'), 'utf8'), 'hi\n');

    const read = await f.run(`cat "${join(f.outside, 'secret.txt')}"`);
    assert.equal((await read.child.ended).exitCode, 1);
    assert.match((await read.output)[1], /No such file or directory/);

    const ro = await f.run(`echo x > "${join(f.outside, 'new.txt')}"`, { readPaths: [f.outside] });
    assert.notEqual((await ro.child.ended).exitCode, 0);
    assert.match((await ro.output)[1], /Read-only file system/);

    const granted = await f.run(
      `cat "${join(f.outside, 'secret.txt')}" && touch "${join(f.outside, 'w.txt')}"`,
      {
        writePaths: [f.outside],
      },
    );
    assert.equal((await granted.child.ended).exitCode, 0);
    assert.equal((await granted.output)[0], 'OUTSIDE_SECRET');
  },
);

test('受限执行默认断网', { skip }, async (t) => {
  const f = await fixture(t);
  const net = await f.run('exec 3<>/dev/tcp/1.1.1.1/80 && echo connected');
  assert.notEqual((await net.child.ended).exitCode, 0);
  assert.doesNotMatch((await net.output)[0], /connected/);
});

test('主命令先退出、后台子进程关闭输出流：以初始进程退出作为清理证据', { skip }, async (t) => {
  const f = await fixture(t);
  const bg = await f.run('(exec >/dev/null 2>&1; sleep 30) & echo started');
  const ended = await bg.child.ended;
  assert.equal(ended.exitCode, 0);
  assert.equal(ended.treeExited, true);
  const receipt = await readBwrapReceipt(f.control, bg.record);
  assert.equal(receipt?.phase, 'finished');
  assert.equal(receipt?.verified, true);
  assert.equal(await processStart(receipt!.childPid).then((s) => s === receipt!.childStart), false);
});

test('停止：先通知命名空间成员，宽限后结束整棵树', { skip }, async (t) => {
  const f = await fixture(t);
  const long = await f.run('trap "echo term; exit 7" TERM; sleep 30 & wait');
  await delay(300);
  const started = Date.now();
  await long.child.stop();
  const ended = await long.child.ended;
  assert.equal(ended.treeExited, true);
  assert.ok(Date.now() - started < 5000);
  assert.match((await long.output)[0], /term/);
});

test('放行后外层被强杀：初始进程随之结束并按身份核实', { skip }, async (t) => {
  const f = await fixture(t);
  const long = await f.run('sleep 30 & sleep 30');
  await delay(300);
  const outer = Number(long.child.identity.split(':')[1]);
  process.kill(outer, 'SIGKILL');
  const ended = await long.child.ended;
  assert.equal(ended.treeExited, true);
});

test('握手期间命令不会先于身份记录执行；放行前失败可证明未运行', { skip }, async (t) => {
  const f = await fixture(t);
  const marker = join(f.workspace, 'ran');
  const quick = await f.run(`touch "${marker}"`);
  const receipt = await readBwrapReceipt(f.control, quick.record);
  // 返回时身份已经落盘；命令在此之后才被放行。
  assert.ok(receipt && receipt.phase === 'running' && receipt.childPid > 0);
  await quick.child.ended;
  await assert.rejects(
    startBwrapProcess(
      {
        executionId: 'bad',
        logVersion: 'bad',
        cwd: f.workspace,
        command: `touch "${join(f.workspace, 'never')}"`,
        permissionMode: 'auto',
        shell: { file: '/bin/bash', args: ['-c'], dialect: 'bash' },
      } as unknown as CommandRecord,
      {
        workspaceRoot: '/nonexistent-workspace',
        signal: new AbortController().signal,
      } as unknown as CommandScope,
      {
        controlDirectory: f.control,
        bwrap,
        environment: { PATH: process.env['PATH'] },
        mode: 'restricted',
      },
    ),
    { code: 'SPAWN_FAILED' },
  );
  await assert.rejects(readFile(join(f.workspace, 'never')));
});

test('应用重启后核对：初始进程已退出时清理可证明，结果仍记为未知', { skip }, async (t) => {
  const f = await fixture(t);
  const done = await f.run('true');
  await done.child.ended;
  const record = done.record;
  const finished = await reconcileBwrap(f.control, record);
  assert.equal(finished?.exitCode, 0);
  // 模拟崩溃：回执停在 running。
  const receipt = (await readBwrapReceipt(f.control, record))!;
  await writeFile(
    join(f.control, `${record.executionId}.bwrap.json`),
    JSON.stringify({ ...receipt, phase: 'running', verified: undefined, exitCode: undefined }),
  );
  const unknown = await reconcileBwrap(f.control, record);
  assert.equal(unknown?.reason, 'EXECUTION_UNKNOWN_PROCESS_TREE_GONE');
  assert.equal(unknown?.exitCode, null);
});

test('完全访问：文件与网络不受限，只用 PID 命名空间收尾', { skip }, async (t) => {
  const f = await fixture(t);
  const full = await f.run(`cat "${join(f.outside, 'secret.txt')}"`, {}, 'full');
  const ended = await full.child.ended;
  assert.equal(ended.exitCode, 0);
  assert.equal(ended.treeExited, true);
  assert.equal((await full.output)[0], 'OUTSIDE_SECRET');
});

// 留出时间让后台用例的 sleep 进程结束，避免残留在测试机上。
test.after(() => delay(100));
