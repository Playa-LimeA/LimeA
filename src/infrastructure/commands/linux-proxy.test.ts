import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  readlink,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { CommandRecord, CommandScope } from '../../shared/contracts/commands.ts';
import { processStart } from './bwrap-launch.ts';
import { linuxBwrapPath, probeBwrap, reconcileBwrap, startBwrapProcess } from './bwrap-process.ts';
import { linuxSocatPath, readProxyReceipt } from './linux-proxy.ts';

// 真实 bubblewrap + socat + 上游代理：只在 Linux x64、bwrap 可用且已安装 socat 时运行；需要外网。
const bwrap = linuxBwrapPath();
const socat = linuxSocatPath(undefined, existsSync);
const usable =
  process.platform === 'linux' &&
  process.arch === 'x64' &&
  socat !== null &&
  (await probeBwrap(bwrap)) === 'ready';
const skip = usable ? false : '需要 Linux、可用的 bubblewrap 与 socat';
const hostScript = fileURLToPath(new URL('./linux-proxy-host.ts', import.meta.url));
const ALLOWED = 'example.com';
const DENIED = 'example.org';
const LARGE = 'speed.cloudflare.com';

async function fixture(t: test.TestContext) {
  const area = await realpath(await mkdtemp(join(homedir(), '.limea-proxy-test-')));
  t.after(() => rm(area, { recursive: true, force: true }));
  const workspace = join(area, 'workspace');
  const control = join(area, 'control');
  for (const dir of [workspace, control]) await mkdir(dir);
  const ripgrep = (await import('@vscode/ripgrep')).rgPath;
  let sequence = 0;
  const run = async (command: string, options: { domains?: string[]; script?: string } = {}) => {
    const record = {
      executionId: `exec-${++sequence}`,
      logVersion: `log-${sequence}`,
      cwd: workspace,
      command,
      permissionMode: 'auto',
      shell: { file: '/bin/bash', args: ['-c'], dialect: 'bash' },
    } as unknown as CommandRecord;
    const scope = {
      workspaceRoot: workspace,
      signal: new AbortController().signal,
      domains: options.domains ?? [ALLOWED],
    } as unknown as CommandScope;
    const child = await startBwrapProcess(record, scope, {
      controlDirectory: control,
      bwrap,
      environment: { PATH: process.env['PATH'], HOME: homedir(), LANG: 'C' },
      mode: 'restricted',
      proxy: {
        socat: await realpath(socat!),
        ripgrep,
        node: process.execPath,
        hostScript: options.script ?? hostScript,
      },
    });
    const collect = async (stream: Readable) => {
      let text = '';
      for await (const chunk of stream) text += chunk;
      return text;
    };
    const output = Promise.all([collect(child.stdout), collect(child.stderr)]);
    return { record, child, output };
  };
  return { area, workspace, control, run };
}

/** PID 命名空间内仍存在的进程。 */
async function namespaceProcesses(namespace: string) {
  const found: number[] = [];
  for (const name of await readdir('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    if ((await readlink(`/proc/${name}/ns/pid`).catch(() => null)) === namespace)
      found.push(Number(name));
  }
  return found;
}

test('批准的域名经代理可达，未批准域名被拒，直接连接不通，沙箱回环直连', { skip }, async (t) => {
  const f = await fixture(t);
  const curl = (url: string, extra = '') =>
    `curl -s -o /dev/null -w '%{http_code}' --max-time 20 ${extra} ${url}; echo " $?"`;
  const script = [
    `echo "allowed=$(${curl(`https://${ALLOWED}/`)})"`,
    `echo "denied=$(${curl(`https://${DENIED}/`)})"`,
    `echo "noproxy=$(${curl(`https://${ALLOWED}/`, "--noproxy '*'")})"`,
    `(exec 3<>/dev/tcp/1.1.1.1/443) 2>/dev/null && echo direct=open || echo direct=closed`,
    // 沙箱内自己的本地服务：NO_PROXY 放行回环。
    `printf 'HTTP/1.0 200 OK\\r\\nContent-Length: 8\\r\\n\\r\\nlocal-ok' > reply.http`,
    `socat -u FILE:reply.http TCP-LISTEN:18080,bind=127.0.0.1,reuseaddr & sleep 0.3`,
    `echo "local=$(curl -s --max-time 5 http://127.0.0.1:18080/)"`,
    'rm -f /run/limea/proxy.sock 2>/dev/null && echo socket=removed || echo socket=kept',
    'exit 7',
  ].join('\n');
  const run = await f.run(script);
  const ended = await run.child.ended;
  const [stdout, stderr] = await run.output;
  assert.equal(ended.exitCode, 7, stderr);
  assert.equal(ended.treeExited, true);
  assert.match(stdout, /^allowed=200 0$/m);
  assert.doesNotMatch(stdout, /^denied=200/m);
  assert.doesNotMatch(stdout, /^noproxy=200/m);
  assert.match(stdout, /^direct=closed$/m);
  assert.match(stdout, /^local=local-ok$/m);
  assert.match(stdout, /^socket=kept$/m);
  const receipt = await readProxyReceipt(f.control, run.record);
  assert.equal(receipt?.phase, 'finished');
  assert.equal(receipt?.verified, true);
  await assert.rejects(access(receipt!.directory));
  assert.equal(await run.child.cleanup(), true);
});

test('用户命令语义不变：exec、后台子进程与 wait', { skip }, async (t) => {
  const f = await fixture(t);
  const run = await f.run('sleep 0.2 & wait; echo waited; exec bash -c "exit 3"');
  const ended = await run.child.ended;
  assert.equal(ended.exitCode, 3);
  assert.equal(ended.treeExited, true);
  assert.equal((await run.output)[0], 'waited\n');
});

test('长连接中停止：代理命名空间内的桥及其连接子进程全部结束', { skip }, async (t) => {
  const f = await fixture(t);
  // 慢速下载保持一条经桥转发的连接。
  const run = await f.run(
    `curl -s -o /dev/null --limit-rate 2k "https://${LARGE}/__down?bytes=50000000"; sleep 30`,
    { domains: [LARGE] },
  );
  await delay(2500);
  const receipt = await readProxyReceipt(f.control, run.record);
  assert.equal(receipt?.phase, 'ready');
  const namespace = await readlink(`/proc/${receipt!.childPid}/ns/pid`);
  // 初始进程、辅助进程、桥主进程，以及至少一个为连接派生的桥子进程。
  assert.ok((await namespaceProcesses(namespace)).length >= 4);
  await run.child.stop();
  const ended = await run.child.ended;
  await run.output;
  assert.equal(ended.treeExited, true);
  assert.deepEqual(await namespaceProcesses(namespace), []);
  assert.equal((await readProxyReceipt(f.control, run.record))?.verified, true);
});

test('运行中代理被强杀：连接失败、命令照常结束，清理按代理初始进程核实', { skip }, async (t) => {
  const f = await fixture(t);
  const run = await f.run(
    `sleep 1.5; curl -s -o /dev/null -w '%{http_code}' --max-time 5 https://${ALLOWED}/; echo " $?"`,
  );
  await delay(500);
  const receipt = await readProxyReceipt(f.control, run.record);
  const namespace = await readlink(`/proc/${receipt!.childPid}/ns/pid`);
  for (const pid of await namespaceProcesses(namespace)) process.kill(pid, 'SIGKILL');
  const ended = await run.child.ended;
  const [stdout] = await run.output;
  assert.doesNotMatch(stdout, /^200/);
  assert.equal(ended.treeExited, true);
  assert.equal((await readProxyReceipt(f.control, run.record))?.verified, true);
});

test('代理就绪前超时：命令沙箱未启动，代理已结束并清理，记为未启动', { skip }, async (t) => {
  const f = await fixture(t);
  const stall = join(f.area, 'stall.mjs');
  await writeFile(stall, 'setInterval(() => {}, 1000);\n');
  const marker = join(f.workspace, 'ran');
  await assert.rejects(f.run(`touch "${marker}"`, { script: stall }), { code: 'SPAWN_FAILED' });
  await assert.rejects(access(marker));
  const record = { executionId: 'exec-1', logVersion: 'log-1' };
  const receipt = await readProxyReceipt(f.control, record);
  assert.equal(receipt?.phase, 'finished');
  assert.equal(receipt?.verified, true);
  assert.equal(await processStart(receipt!.childPid).then((s) => s === receipt!.childStart), false);
  await assert.rejects(access(receipt!.directory));
  await assert.rejects(access(join(f.control, 'exec-1.bwrap.json')));
});

test('就绪前崩溃后重启核对：按代理回执结束残留进程并删除代理目录', { skip }, async (t) => {
  const f = await fixture(t);
  // 模拟 LimeA 在放行前崩溃：代理沙箱的初始进程阻塞存活，回执停在 starting。
  const directory = await mkdtemp('/tmp/limea-proxy-');
  const child = spawn(
    bwrap,
    [
      '--bind',
      '/',
      '/',
      '--unshare-pid',
      '--json-status-fd',
      '3',
      '--block-fd',
      '4',
      '--',
      '/bin/sleep',
      '60',
    ],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], detached: true },
  );
  t.after(() => child.kill('SIGKILL'));
  let status = '';
  for await (const chunk of child.stdio[3] as Readable) {
    status += chunk;
    if (status.includes('\n')) break;
  }
  const childPid = (JSON.parse(status.split('\n')[0]!) as { 'child-pid': number })['child-pid'];
  const childStart = (await processStart(childPid))!;
  const record = {
    executionId: 'crashed',
    logVersion: 'log-crashed',
    permissionMode: 'auto',
  } as unknown as CommandRecord;
  await writeFile(
    join(f.control, 'crashed.proxy.json'),
    JSON.stringify({
      executionId: 'crashed',
      logVersion: 'log-crashed',
      phase: 'starting',
      childPid,
      childStart,
      startedAt: Date.now(),
      directory,
    }),
  );
  // 没有命令回执：命令结果仍按阶段一规则保持未知，但代理已被结束并清理。
  assert.equal(await reconcileBwrap(f.control, record), null);
  assert.notEqual(await processStart(childPid), childStart);
  await assert.rejects(access(directory));
  assert.equal((await readProxyReceipt(f.control, record))?.verified, true);
});

test('没有批准域名时不启动代理，与阶段一相同完全断网', { skip }, async (t) => {
  const f = await fixture(t);
  const run = await f.run('printenv HTTPS_PROXY || echo none', { domains: [] });
  await run.child.ended;
  assert.equal((await run.output)[0], 'none\n');
  assert.equal(await readProxyReceipt(f.control, run.record), null);
});

test.after(() => delay(100));
