// 原型用：实测候选 MXC 版本的拒绝捕获（captureDenials）能否告诉宿主“命令被拦在了哪条路径上”，
// 以支撑“先在受限档位真跑一次，被拦后再出批准卡”的交互。
// 工作区只授权自身读写，命令去读写工作区外的文件；对比命令结果、标准错误与拒绝记录。
// 用法：node scripts/probes/sandbox-mxc/denials.mjs [输出文件]
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir, release } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const base = join(root, 'node_modules/.cache/limea-mxc-proto');
process.env.MXC_FFI_DIR = join(base, 'native');
const sdkUrl = pathToFileURL(join(base, 'sdk/dist/v1/index.js')).href;
const sdk = await import(sdkUrl);
const windows = process.env.SystemRoot ?? 'C:\\Windows';
const powershell = `${windows}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
const cmd = `${windows}\\System32\\cmd.exe`;

// 工作区在系统临时目录（C 盘）；“外部”分别放在同盘用户目录与仓库所在盘，覆盖同盘与跨盘。
const workspace = await mkdtemp(join(tmpdir(), 'limea-mxc-denials-ws-'));
const outsideSameDrive = await mkdtemp(join(tmpdir(), 'limea-mxc-denials-out-'));
const outsideOtherDrive = join(base, `denials-out-${process.pid}`);
await mkdir(outsideOtherDrive, { recursive: true });
await writeFile(join(workspace, 'inside.txt'), 'inside\n');
await writeFile(join(outsideSameDrive, 'secret.txt'), 'secret\n');
await writeFile(join(outsideOtherDrive, 'secret.txt'), 'secret\n');

function request(shell, body) {
  const command =
    shell === 'cmd'
      ? `"${cmd}" /d /s /c "echo __started__ & ${body}"`
      : `"${powershell}" -NoLogo -NoProfile -NonInteractive -Command ${JSON.stringify(`Write-Output __started__; ${body}`)}`;
  return {
    command,
    workingDirectory: workspace,
    // 只授权工作区，模拟“工作区外的操作需要批准”。
    filesystem: { readonlyPaths: [], readwritePaths: [workspace], clearPolicyOnExit: true },
    network: { egress: { default: 'allow' }, ingress: { default: 'allow', hostLoopback: 'allow' } },
    environment: {
      SystemRoot: windows,
      PATH: `${windows}\\System32;${dirname(powershell)}`,
      ComSpec: cmd,
      TEMP: workspace,
      TMP: workspace,
      LOCALAPPDATA: workspace,
    },
    inheritDefaultEnvironment: false,
    timeoutMs: 60000,
    ui: { disable: false, clipboard: 'none', allowInputInjection: false },
    // 拒绝捕获只在 containment 对象里生效；写在顶层会被静默忽略。
    containment: { type: 'processcontainer', config: { captureDenials: { mode: 'block' } } },
  };
}

const read = (shell, path) => (shell === 'cmd' ? `type "${path}"` : `Get-Content '${path}'`);
const write = (shell, path) => (shell === 'cmd' ? `echo x> "${path}"` : `Set-Content '${path}' x`);
const cases = [
  { id: 'D1', title: '读取工作区内文件（对照）', target: join(workspace, 'inside.txt'), op: read },
  {
    id: 'D2',
    title: '读取同盘工作区外文件',
    target: join(outsideSameDrive, 'secret.txt'),
    op: read,
  },
  {
    id: 'D3',
    title: '读取跨盘工作区外文件',
    target: join(outsideOtherDrive, 'secret.txt'),
    op: read,
  },
  { id: 'D4', title: '写入同盘工作区外文件', target: join(outsideSameDrive, 'new.txt'), op: write },
];

const lower = (value) => value.toLowerCase().replace(/[\\/]+$/, '');
const results = [];
for (const shell of ['powershell', 'cmd']) {
  for (const item of cases) {
    const started = Date.now();
    // 流式 spawn 与拒绝捕获同用会令宿主进程崩溃（见 D9），这里使用一次性 run。
    let result;
    try {
      result = await sdk.run(request(shell, item.op(shell, item.target)), {
        telemetry: { enabled: false },
      });
    } catch (error) {
      // 部分系统版本上捕获接口存在但未实现，整条命令启动失败。
      const outcome = {
        id: item.id,
        shell,
        title: item.title,
        captureError: String(error?.message ?? error),
      };
      results.push(outcome);
      console.log(`${item.id} ${shell} ${item.title}: capture failed — ${outcome.captureError}`);
      continue;
    }
    const capture = result.outputMetadata?.captureDenials;
    const denials = capture ? JSON.parse(await readFile(capture.outputPath, 'utf8')).denials : [];
    const target = lower(item.target);
    const files = denials.filter((d) => d.resourceType === 'file').map((d) => d.resource);
    const outcome = {
      id: item.id,
      shell,
      title: item.title,
      ms: Date.now() - started,
      started: result.stdout.includes('__started__'),
      exitCode: result.exitCode,
      // PowerShell 的错误类别不随系统语言变化；CMD 只能看到本地化文本。
      stderrPermissionDenied: /PermissionDenied|UnauthorizedAccess/.test(result.stderr),
      stderrNonEmpty: result.stderr.trim().length > 0,
      totalDenials: capture?.totalDenials ?? null,
      targetRecorded: files.some((f) => lower(f) === target),
      ancestorRecorded: files.filter((f) => target.startsWith(lower(f) + '\\')),
      deniedFiles: files,
    };
    results.push(outcome);
    console.log(
      `${outcome.id} ${shell} ${item.title}: exit=${outcome.exitCode} started=${outcome.started} ` +
        `denials=${outcome.totalDenials} target=${outcome.targetRecorded} ancestors=${JSON.stringify(outcome.ancestorRecorded)}`,
    );
    if (capture) await rm(capture.outputPath, { force: true });
  }
}

// D9：在子进程里用流式 spawn 开启拒绝捕获，观察宿主进程是否存活。
const holder = join(workspace, 'spawn-capture.mjs');
await writeFile(
  holder,
  `process.env.MXC_FFI_DIR=${JSON.stringify(process.env.MXC_FFI_DIR)};
const sdk = await import(${JSON.stringify(sdkUrl)});
const p = await sdk.spawn(${JSON.stringify(request('cmd', 'exit 0'))}, { telemetry: { enabled: false } });
p.standardInput?.end(); const r = await p.wait();
console.log(JSON.stringify({ exitCode: r.exitCode, metadata: p.outputMetadata ?? null }));`,
);
const child = spawnSync(process.execPath, [holder], { encoding: 'utf8', timeout: 120000 });
const spawnOutcome = {
  id: 'D9',
  title: '流式 spawn 开启拒绝捕获时宿主进程存活',
  hostExitCode: child.status,
  hostExitHex:
    child.status === null ? null : `0x${(child.status >>> 0).toString(16).toUpperCase()}`,
  stdout: child.stdout.trim(),
  pass: child.status === 0,
};
results.push(spawnOutcome);
console.log(
  `D9 ${spawnOutcome.title}: hostExit=${spawnOutcome.hostExitHex} stdout=${spawnOutcome.stdout}`,
);

const build = JSON.parse(await readFile(join(base, 'native/build.json'), 'utf8'));
const probe = await sdk.probe({ command: 'x' });
const summary = {
  mxc: build,
  os: release(),
  nativeCaptureAvailable: probe.probes?.nativeCaptureAvailable,
  date: new Date().toISOString(),
  results,
};
const output = process.argv[2] ?? join(base, 'results-denials.json');
await writeFile(output, JSON.stringify(summary, null, 2) + '\n');
console.log(`written to ${output}`);
for (const path of [workspace, outsideSameDrive, outsideOtherDrive]) {
  await rm(path, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
}
