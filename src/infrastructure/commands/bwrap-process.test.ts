import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { createSkillResources } from '../../application/skills/skill-resources.ts';
import {
  CommandError,
  type CommandRecord,
  type CommandScope,
} from '../../shared/contracts/commands.ts';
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
    grants: Partial<
      Pick<CommandScope, 'readPaths' | 'writePaths' | 'projectRoots' | 'skillResources'>
    > = {},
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

test('受限技能命令只挂载本轮副本，放行前撤销不执行脚本', { skip }, async (t) => {
  const f = await fixture(t);
  const reservedRoot = join(f.area, 'skill-staging');
  const source = join(f.area, 'sample-skill');
  const skill = { directory: source, name: 'sample-skill', source: 'user' as const };
  const body = Buffer.from('fixture skill');
  await mkdir(join(source, 'assets'), { recursive: true });
  await mkdir(join(source, 'scripts'));
  await writeFile(join(source, 'SKILL.md'), body);
  await writeFile(join(source, 'assets', 'asset.txt'), 'skill-asset');
  await writeFile(
    join(source, 'scripts', 'copy.sh'),
    '#!/bin/sh\ncp -- "$1" copied.txt && ! test -r "$2" && ! touch "$1"\n',
    { mode: 0o700 },
  );
  const manager = createSkillResources({
    directory: reservedRoot,
    hasUnsettledCommands: async () => false,
  });
  const signal = new AbortController().signal;
  const version = await manager.prepare({
    runId: 'current',
    skill,
    expectedBodyBytes: body,
    signal,
    isCurrent: async () => true,
    workspaceRoots: [f.workspace],
  });
  assert.ok(version);
  const stage = version.directory;
  assert.equal(await manager.activate('current', stage, signal), true);
  const sibling = join(reservedRoot, 'other-run');
  await mkdir(sibling);
  const file = join(stage, 'assets', 'asset.txt');
  const other = join(sibling, 'asset.txt');
  const script = join(stage, 'scripts', 'copy.sh');
  await writeFile(other, 'sibling-asset');
  const resources = (active: boolean, read = true) => ({
    reservedRoot,
    readRoots: read ? [stage] : [],
    async recheck() {
      if (!active) throw new CommandError('INVALID_SCOPE');
    },
  });

  const hidden = await f.run(`test ! -r "${file}"`, { skillResources: resources(true, false) });
  assert.equal((await hidden.child.ended).exitCode, 0);
  const read = await f.run(`"${script}" "${file}" "${other}"`, {
    readPaths: [stage],
    skillResources: resources(true),
  });
  assert.equal((await read.child.ended).exitCode, 0);
  assert.equal(await readFile(join(f.workspace, 'copied.txt'), 'utf8'), 'skill-asset');
  assert.equal(await readFile(file, 'utf8'), 'skill-asset');

  await assert.rejects(
    f.run('exit 0', {
      readPaths: [reservedRoot],
      skillResources: resources(true, false),
    }),
    { code: 'INVALID_SCOPE' },
  );
  await assert.rejects(
    f.run('touch revoked-start.txt', {
      readPaths: [stage],
      skillResources: resources(false),
    }),
    { code: 'INVALID_SCOPE' },
  );
  await assert.rejects(readFile(join(f.workspace, 'revoked-start.txt')), { code: 'ENOENT' });
});

test(
  '受限执行：工作区可写，工作区外不可见且写只读挂载失败，家目录内容被临时目录覆盖',
  { skip },
  async (t) => {
    const f = await fixture(t);
    const ok = await f.run(
      `echo hi > out.txt && cat out.txt && ls -A "${f.area}" && ls -A "${homedir()}"`,
    );
    const ended = await ok.child.ended;
    const [stdout] = await ok.output;
    assert.equal(ended.exitCode, 0);
    assert.equal(ended.treeExited, true);
    assert.equal(await ok.child.cleanup(), true);
    // 测试目录下只看得到工作区，同级的外部目录与控制目录不可见；家目录下只有挂载点
    // （测试目录与 PATH 推导出的工具链，均为隐藏目录），没有宿主家目录中的其他内容。
    const [hi, areaEntry, ...homeEntries] = stdout.trim().split('\n');
    assert.equal(hi, 'hi');
    assert.equal(areaEntry, 'workspace');
    assert.ok(homeEntries.includes(basename(f.area)));
    for (const entry of homeEntries) assert.ok(entry.startsWith('.'), entry);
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

    const project = await f.run(
      `echo first > first-member.txt && echo second > "${join(f.outside, 'second-member.txt')}" && test ! -e "${f.control}"`,
      { projectRoots: [f.workspace, f.outside] },
    );
    assert.equal((await project.child.ended).exitCode, 0);
    assert.equal(await readFile(join(f.workspace, 'first-member.txt'), 'utf8'), 'first\n');
    assert.equal(await readFile(join(f.outside, 'second-member.txt'), 'utf8'), 'second\n');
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
  const bad = (overrides: { workspaceRoot?: string; bwrap?: string }, executionId: string) =>
    startBwrapProcess(
      {
        executionId,
        logVersion: executionId,
        cwd: f.workspace,
        command: `touch "${join(f.workspace, executionId)}"`,
        permissionMode: 'auto',
        shell: { file: '/bin/bash', args: ['-c'], dialect: 'bash' },
      } as unknown as CommandRecord,
      {
        workspaceRoot: overrides.workspaceRoot ?? f.workspace,
        signal: new AbortController().signal,
      } as unknown as CommandScope,
      {
        controlDirectory: f.control,
        bwrap: overrides.bwrap ?? bwrap,
        environment: { PATH: process.env['PATH'] },
        mode: 'restricted',
      },
    );
  // 外层在输出初始进程身份前就失败：可证明命令未运行。
  await assert.rejects(bad({ bwrap: '/nonexistent/bwrap' }, 'no-bwrap'), { code: 'SPAWN_FAILED' });
  await assert.rejects(readFile(join(f.workspace, 'no-bwrap')));
  // 挂载失败与身份读取存在真实竞争：沙箱可能在输出身份前就退出（可证明未运行），
  // 也可能在放行后才退出（如实返回非零退出码，不声称未运行）。两种结果命令都不会执行。
  for (let attempt = 0; attempt < 3; attempt++) {
    const id = `mount-failed-${attempt}`;
    const outcome = await bad({ workspaceRoot: '/nonexistent-workspace' }, id).then(
      async (started) => {
        started.stdout.resume();
        started.stderr.resume();
        return started.ended;
      },
      (error: { code?: string }) => ({ rejected: error.code }),
    );
    if ('rejected' in outcome) assert.equal(outcome.rejected, 'SPAWN_FAILED');
    else {
      assert.notEqual(outcome.exitCode, 0);
      assert.equal(outcome.treeExited, true);
    }
    await assert.rejects(readFile(join(f.workspace, id)));
  }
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
