// 原型用：实测候选 MXC 版本在 Windows 系统原生容器档位下的进程树收尾。
// 每个睡眠子进程的命令行带唯一标记，事后在宿主进程列表里查找残留；警告数组只作记录。
// 用法：node scripts/probes/sandbox-mxc/cleanup.mjs [输出文件]
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir, release } from 'node:os';
import { join, resolve, dirname, parse } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const base = join(root, 'node_modules/.cache/limea-mxc-proto');
process.env.MXC_FFI_DIR = join(base, 'native');
const sdk = await import(pathToFileURL(join(base, 'sdk/dist/v1/index.js')).href);
const windows = process.env.SystemRoot ?? 'C:\\Windows';
const powershell = `${windows}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 宿主可见的、命令行包含标记的进程。 */
function survivors(tag) {
  const text = execFileSync(
    powershell,
    [
      '-NoProfile',
      '-Command',
      // 排除查询进程自身（它的命令行也含标记）。
      `@(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*${tag}*' }).Count`,
    ],
    { encoding: 'utf8' },
  );
  return Number(text.trim());
}

function request(command, workspace, timeoutMs = 30000) {
  return {
    command: `"${powershell}" -NoLogo -NoProfile -NonInteractive -Command ${JSON.stringify(command)}`,
    workingDirectory: workspace,
    filesystem: {
      readonlyPaths: [parse(workspace).root],
      readwritePaths: [workspace],
      clearPolicyOnExit: true,
    },
    network: { egress: { default: 'allow' }, ingress: { default: 'allow', hostLoopback: 'allow' } },
    environment: {
      SystemRoot: windows,
      PATH: `${windows}\\System32;${dirname(powershell)}`,
      TEMP: workspace,
      TMP: workspace,
      LOCALAPPDATA: workspace,
    },
    inheritDefaultEnvironment: false,
    timeoutMs,
    ui: { disable: false, clipboard: 'none', allowInputInjection: false },
  };
}
/** 根进程：派生一个带标记的睡眠子进程，然后按 rootTail 决定自己是继续睡还是立即退出。 */
const tree = (tag, rootTail) =>
  `Start-Process -NoNewWindow '${powershell}' '-NoProfile -Command \"$t=''${tag}''; Start-Sleep 90\"'; Write-Output spawned; ${rootTail}`;

const workspace = await mkdtemp(join(tmpdir(), 'limea-mxc-cleanup-'));
const results = [];
async function record(id, title, run) {
  const outcome = await run();
  results.push({ id, title, ...outcome });
  console.log(`${outcome.pass ? 'PASS' : 'FAIL'} ${id} ${title} — ${JSON.stringify(outcome)}`);
}

// K1：宿主主动结束运行中的命令树。
await record('K1', '宿主主动结束运行中的命令树', async () => {
  const tag = `limea-k1-${randomUUID()}`;
  const process_ = await sdk.spawn(request(tree(tag, 'Start-Sleep 90'), workspace), {
    telemetry: { enabled: false },
  });
  process_.standardInput?.end();
  await sleep(3000);
  const before = survivors(tag);
  process_.kill();
  const result = await process_.wait();
  await sleep(1500);
  const after = survivors(tag);
  return { before, after, result, warnings: process_.warnings, pass: before > 0 && after === 0 };
});

// K2：根进程先退出，留下仍在运行的子进程。
await record('K2', '根进程退出后遗留的子进程', async () => {
  const tag = `limea-k2-${randomUUID()}`;
  const process_ = await sdk.spawn(request(tree(tag, 'Start-Sleep 2; exit 0'), workspace), {
    telemetry: { enabled: false },
  });
  process_.standardInput?.end();
  const result = await process_.wait();
  await sleep(1500);
  const after = survivors(tag);
  return { after, result, warnings: process_.warnings, pass: after === 0 };
});

// K3：持有沙箱的宿主进程被强杀（模拟应用闪退）。
await record('K3', '宿主进程被强杀后的沙箱进程', async () => {
  const tag = `limea-k3-${randomUUID()}`;
  const script = join(workspace, 'holder.mjs');
  await writeFile(
    script,
    `process.env.MXC_FFI_DIR=${JSON.stringify(process.env.MXC_FFI_DIR)};
const sdk = await import(${JSON.stringify(pathToFileURL(join(base, 'sdk/dist/v1/index.js')).href)});
const p = await sdk.spawn(${JSON.stringify(request(tree(tag, 'Start-Sleep 90'), workspace))}, { telemetry: { enabled: false } });
p.standardInput?.end(); console.log('holding'); await p.wait();`,
  );
  const holder = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((accept) => holder.stdout.on('data', (d) => d.includes('holding') && accept()));
  await sleep(3000);
  const before = survivors(tag);
  execFileSync('taskkill', ['/F', '/PID', String(holder.pid)]);
  await sleep(3000);
  const after = survivors(tag);
  return { before, after, pass: before > 0 && after === 0 };
});

const build = JSON.parse(await readFile(join(base, 'native/build.json'), 'utf8'));
const summary = { mxc: build, os: release(), date: new Date().toISOString(), results };
const output = process.argv[2] ?? join(base, 'results-cleanup.json');
await writeFile(output, JSON.stringify(summary, null, 2) + '\n');
console.log(`written to ${output}`);
await rm(workspace, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
