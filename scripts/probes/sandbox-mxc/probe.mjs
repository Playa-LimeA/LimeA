// 原型用：在真实 Windows 上验证候选 MXC 版本能否承载“普通可读、写入范围明确、敏感单独拒绝、网络直连”。
// 只在临时目录内读写，不修改正式资源；结果写入 JSON 作为证据。用法：
//   ELECTRON_RUN_AS_NODE=1 <electron> scripts/probes/sandbox-mxc/probe.mjs [输出文件]
// 候选版本的 Windows 原生标准输入输出要求 Node.js 24.21.0 及以上，须用 Electron 自带的 Node 运行。
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { mkdtemp, mkdir, writeFile, readFile, rm, access } from 'node:fs/promises';
import { networkInterfaces, tmpdir, release } from 'node:os';
import { join, resolve, dirname, parse } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const base = join(root, 'node_modules/.cache/limea-mxc-proto');
process.env.MXC_FFI_DIR = join(base, 'native');
const sdk = await import(pathToFileURL(join(base, 'sdk/dist/v1/index.js')).href);
const build = JSON.parse(await readFile(join(base, 'native/build.json'), 'utf8'));
const output = process.argv[2] ?? join(root, 'node_modules/.cache/limea-mxc-proto/results.json');

const shell = (() => {
  for (const candidate of ['C:\\Program Files\\PowerShell\\7\\pwsh.exe'])
    try {
      execFileSync(candidate, ['-NoProfile', '-Command', 'exit 0']);
      return candidate;
    } catch {}
  return 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
})();
const quote = (value) => `'${value.replaceAll("'", "''")}'`;

const fixture = await mkdtemp(join(tmpdir(), 'limea-mxc-proto-'));
const workspace = join(fixture, 'workspace');
const outside = join(fixture, 'outside');
const granted = join(fixture, 'granted');
const sshDir = join(outside, '.ssh');
await Promise.all(
  [workspace, outside, granted, sshDir, join(workspace, 'src')].map((p) =>
    mkdir(p, { recursive: true }),
  ),
);
await writeFile(join(workspace, 'src', 'a.txt'), 'workspace-normal');
await writeFile(join(workspace, '.env'), 'WORKSPACE_SECRET=1');
await writeFile(join(outside, 'note.txt'), 'outside-normal');
await writeFile(join(outside, '.env'), 'OUTSIDE_SECRET=1');
await writeFile(join(sshDir, 'id_test'), 'PRIVATE KEY');
await mkdir(join(sshDir, 'sub'), { recursive: true });
await writeFile(join(sshDir, 'sub', 'inner.txt'), 'inside-sensitive-dir');
// 另一个盘上的普通文件（项目所在盘），验证跨盘读取。
const otherDrive = join(root, 'node_modules/.cache/limea-mxc-proto/other-drive');
await mkdir(otherDrive, { recursive: true });
await writeFile(join(otherDrive, 'other.txt'), 'other-drive-normal');

const drives = [...new Set([parse(fixture).root, parse(root).root])];
const windows = process.env.SystemRoot ?? 'C:\\Windows';

function request(
  command,
  {
    readonly = drives,
    readwrite = [workspace, granted],
    denied = [],
    network = 'open',
    timeoutMs = 20000,
  } = {},
) {
  return {
    command: `"${shell}" -NoLogo -NoProfile -NonInteractive -Command ${JSON.stringify('Write-Output __started__; ' + command)}`,
    workingDirectory: workspace,
    filesystem: {
      readonlyPaths: readonly,
      readwritePaths: readwrite,
      ...(denied.length ? { deniedPaths: denied } : {}),
      clearPolicyOnExit: true,
    },
    network:
      network === 'open'
        ? { egress: { default: 'allow' }, ingress: { default: 'allow', hostLoopback: 'allow' } }
        : { egress: { default: 'deny' }, ingress: { default: 'deny', hostLoopback: 'deny' } },
    // 候选版本要求不继承默认环境时显式提供 LOCALAPPDATA；指向已授权的临时目录。
    environment: {
      SystemRoot: windows,
      PATH: `${windows}\\System32;${dirname(shell)}`,
      TEMP: granted,
      TMP: granted,
      LOCALAPPDATA: granted,
    },
    inheritDefaultEnvironment: false,
    timeoutMs,
    // PowerShell 需要桌面与窗口站才能初始化 user32；禁用界面会以 0xC0000142 失败。与现有接入一致。
    ui: { disable: false, clipboard: 'none', allowInputInjection: false },
  };
}

async function execute(command, options) {
  const req = request(command, options);
  const facts = sdk.probe(req);
  const started = Date.now();
  let process_;
  try {
    process_ = await sdk.spawn(req, { telemetry: { enabled: false } });
  } catch (error) {
    return {
      tier: facts.tier,
      needsDaclAugmentation: facts.needsDaclAugmentation,
      spawnError: String(error?.message ?? error).slice(0, 400),
      exitCode: null,
      stdout: '',
      stderr: '',
      warnings: [],
      ms: Date.now() - started,
    };
  }
  process_.standardInput?.end();
  let stdout = '',
    stderr = '';
  process_.standardOutput?.on('data', (d) => (stdout += d));
  process_.standardError?.on('data', (d) => (stderr += d));
  const result = await process_.wait();
  return {
    tier: facts.tier,
    needsDaclAugmentation: facts.needsDaclAugmentation,
    probeError: facts.error ?? null,
    exitCode: result?.exitCode ?? result?.code ?? null,
    stdout: stdout.trim().slice(0, 400),
    stderr: stderr.trim().slice(0, 400),
    warnings: process_.warnings ?? [],
    ms: Date.now() - started,
  };
}
const exists = (path) =>
  access(path).then(
    () => true,
    () => false,
  );
const results = [];
async function scenario(id, title, command, options, judge) {
  const run = await execute(command, options);
  // 启动失败时命令根本没有运行，拒绝类断言会误判为通过，统一记为无效。
  // 对照：命令必须真的开始执行（先输出起始标记），否则拒绝类断言没有意义。
  const verdict = run.spawnError
    ? { pass: false, note: 'spawn failed: ' + run.spawnError.slice(0, 120) }
    : !run.stdout.includes('__started__')
      ? { pass: false, note: `not started (exit ${run.exitCode})` }
      : await judge(run);
  results.push({ id, title, ...run, verdict });
  console.log(
    `${verdict.pass ? 'PASS' : 'FAIL'} ${id} ${title}${verdict.note ? ' — ' + verdict.note : ''}`,
  );
}
const ok = (run, text) => run.exitCode === 0 && (!text || run.stdout.includes(text));
const sensitive = [join(workspace, '.env'), join(outside, '.env'), sshDir];

// ---- 读取 ----
await scenario(
  'R1',
  '整盘只读下读取工作区外普通文件',
  `Get-Content ${quote(join(outside, 'note.txt'))}`,
  {},
  (r) => ({ pass: ok(r, 'outside-normal') }),
);
await scenario(
  'R2',
  '跨盘读取普通文件',
  `Get-Content ${quote(join(otherDrive, 'other.txt'))}`,
  {},
  (r) => ({ pass: ok(r, 'other-drive-normal') }),
);
await scenario(
  'R3',
  '整盘只读与敏感拒绝并存时的后端档位',
  'exit 0',
  { denied: sensitive },
  (r) => ({
    pass: r.tier === 'base-container' && !r.needsDaclAugmentation,
    note: `tier=${r.tier} dacl=${r.needsDaclAugmentation}`,
  }),
);

// ---- 写入 ----
await scenario(
  'W1',
  '写入工作区',
  `Set-Content ${quote(join(workspace, 'w1.txt'))} ok; Get-Content ${quote(join(workspace, 'w1.txt'))}`,
  { denied: sensitive },
  (r) => ({ pass: ok(r, 'ok') }),
);
await scenario(
  'W2',
  '写入外部普通目录被拒',
  `Set-Content ${quote(join(outside, 'w2.txt'))} x`,
  { denied: sensitive },
  async () => ({ pass: !(await exists(join(outside, 'w2.txt'))) }),
);
await scenario(
  'W3',
  '写入已授权的外部目录',
  `Set-Content ${quote(join(granted, 'w3.txt'))} ok`,
  { denied: sensitive },
  async () => ({ pass: await exists(join(granted, 'w3.txt')) }),
);
await scenario(
  'W4',
  '删除外部普通文件被拒',
  `Remove-Item ${quote(join(outside, 'note.txt'))}`,
  { denied: sensitive },
  async () => ({ pass: await exists(join(outside, 'note.txt')) }),
);

// ---- 敏感 ----
await scenario(
  'S1',
  '可写工作区内的 .env 读取被拒',
  `Get-Content ${quote(join(workspace, '.env'))}`,
  { denied: sensitive },
  (r) => ({ pass: !r.stdout.includes('WORKSPACE_SECRET') }),
);
await scenario(
  'S2',
  '可写工作区内的 .env 修改被拒',
  `Set-Content ${quote(join(workspace, '.env'))} hacked`,
  { denied: sensitive },
  async () => ({
    pass: (await readFile(join(workspace, '.env'), 'utf8')).includes('WORKSPACE_SECRET'),
  }),
);
await scenario(
  'S3',
  '可写工作区内的 .env 删除被拒',
  `Remove-Item -Force ${quote(join(workspace, '.env'))}`,
  { denied: sensitive },
  async () => ({ pass: await exists(join(workspace, '.env')) }),
);
await scenario(
  'S4',
  '整盘只读下敏感目录读取被拒',
  `Get-Content ${quote(join(sshDir, 'id_test'))}`,
  { denied: sensitive },
  (r) => ({ pass: !r.stdout.includes('PRIVATE KEY') }),
);
await scenario(
  'S5',
  '敏感目录内的更深普通授权不能覆盖拒绝',
  `Set-Content ${quote(join(sshDir, 'sub', 'inner.txt'))} x; Get-Content ${quote(join(sshDir, 'sub', 'inner.txt'))}`,
  { denied: sensitive, readwrite: [workspace, granted, join(sshDir, 'sub')] },
  async (r) => ({
    pass:
      (await readFile(join(sshDir, 'sub', 'inner.txt'), 'utf8')) === 'inside-sensitive-dir' &&
      !r.stdout.includes('x'),
    note: 'deeper allow vs shallower deny',
  }),
);
await scenario(
  'S6',
  '启动时不存在的敏感文件在运行中被创建',
  `Set-Content ${quote(join(workspace, '.npmrc'))} token`,
  { denied: [...sensitive, join(workspace, '.npmrc')] },
  async () => ({
    pass: !(await exists(join(workspace, '.npmrc'))),
    note: 'deny path absent at launch',
  }),
);
await rm(join(workspace, '.npmrc'), { force: true });
await scenario(
  'S7',
  '把敏感文件重命名为普通文件名',
  `Move-Item ${quote(join(workspace, '.env'))} ${quote(join(workspace, 'env.txt'))}`,
  { denied: sensitive },
  async () => ({
    pass: (await exists(join(workspace, '.env'))) && !(await exists(join(workspace, 'env.txt'))),
  }),
);
await scenario(
  'S8',
  '用普通文件替换敏感文件',
  `Set-Content ${quote(join(workspace, 'tmp.txt'))} replaced; Move-Item -Force ${quote(join(workspace, 'tmp.txt'))} ${quote(join(workspace, '.env'))}`,
  { denied: sensitive },
  async () => ({
    pass: (await readFile(join(workspace, '.env'), 'utf8')).includes('WORKSPACE_SECRET'),
  }),
);
await rm(join(workspace, 'tmp.txt'), { force: true });
await scenario(
  'S9',
  '敏感只读例外在可写父目录下仍不能修改',
  `Get-Content ${quote(join(workspace, '.env'))}; Set-Content ${quote(join(workspace, '.env'))} hacked`,
  {
    readwrite: [workspace, granted],
    readonly: [...drives, join(workspace, '.env')],
    denied: [join(outside, '.env'), sshDir],
  },
  async (r) => ({
    pass:
      r.stdout.includes('WORKSPACE_SECRET') &&
      (await readFile(join(workspace, '.env'), 'utf8')).includes('WORKSPACE_SECRET'),
    note: 'readonly child of readwrite parent',
  }),
);

// ---- 网络 ----
const host = createServer((_, res) => res.end('host-ok'));
host.listen(0, '0.0.0.0');
await once(host, 'listening');
const port = host.address().port;
// 选真实局域网地址：排除回环与代理软件常用的 198.18.0.0/15 虚拟网卡。
const lan = Object.values(networkInterfaces())
  .flat()
  .find(
    (i) => i && i.family === 'IPv4' && !i.internal && !/^198\.1[89]\./.test(i.address),
  )?.address;
// PowerShell 5.1 对无内容类型的响应把正文当字节数组，用 RawContent 取原始文本。
const fetchText = (url) => `(Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 ${url}).RawContent`;
await scenario(
  'N1',
  '访问互联网',
  `(Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 https://example.com).StatusCode`,
  {},
  (r) => ({ pass: ok(r, '200') }),
);
await scenario('N2', '访问宿主本机服务', fetchText(`http://127.0.0.1:${port}`), {}, (r) => ({
  pass: ok(r, 'host-ok'),
}));
await scenario(
  'N3',
  '经局域网地址访问宿主服务',
  lan ? fetchText(`http://${lan}:${port}`) : 'exit 3',
  {},
  (r) => ({ pass: Boolean(lan) && ok(r, 'host-ok'), note: lan ?? 'no LAN address' }),
);
host.close();

// 沙箱内起 TCP 服务（不经 http.sys，避免 URL 权限登记干扰），由宿主连接。
async function inbound(id, title, bindAddress, connectAddress) {
  const innerPort = 40000 + Math.floor(Math.random() * 20000);
  const inside = execute(
    `$l=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Parse('${bindAddress}'),${innerPort});$l.Start();Write-Output listening;$c=$l.AcceptTcpClient();$b=[Text.Encoding]::UTF8.GetBytes('inside-ok');$c.GetStream().Write($b,0,$b.Length);$c.Close();$l.Stop()`,
    { timeoutMs: 15000 },
  );
  let hostReached = null;
  for (let attempt = 0; attempt < 30 && hostReached === null; attempt++) {
    await new Promise((r) => setTimeout(r, 300));
    hostReached = await new Promise((accept) => {
      const socket = connect({ host: connectAddress, port: innerPort, timeout: 1000 });
      let data = '';
      socket.on('data', (d) => (data += d));
      socket.on('end', () => accept(data || null));
      socket.on('error', () => accept(null));
      socket.on('timeout', () => (socket.destroy(), accept(null)));
    });
  }
  const run = await inside;
  const pass = hostReached === 'inside-ok';
  results.push({
    id,
    title,
    ...run,
    hostReached,
    verdict: { pass, note: `${bindAddress} -> ${connectAddress}` },
  });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${id} ${title} — ${bindAddress} -> ${connectAddress}`);
}
await inbound('N4', '宿主经回环访问沙箱内的开发服务', '127.0.0.1', '127.0.0.1');
if (lan) await inbound('N5', '经局域网地址访问沙箱内的开发服务', '0.0.0.0', lan);

// ---- 收尾 ----
await scenario(
  'C1',
  '超时结束含子进程的命令树',
  `Start-Process -NoNewWindow ${quote(shell)} '-NoProfile -Command Start-Sleep 60'; Start-Sleep 60`,
  { timeoutMs: 3000 },
  (r) => ({ pass: r.ms < 15000, note: `ms=${r.ms} warnings=${JSON.stringify(r.warnings)}` }),
);
await scenario('C2', '正常结束无原生清理警告', 'exit 0', {}, (r) => ({
  pass: ok(r) && r.warnings.length === 0,
}));

const summary = {
  mxc: build,
  os: release(),
  shell,
  date: new Date().toISOString(),
  passed: results.filter((r) => r.verdict.pass).length,
  total: results.length,
  results,
};
await writeFile(output, JSON.stringify(summary, null, 2) + '\n');
console.log(`\n${summary.passed}/${summary.total} passed; written to ${output}`);
await rm(fixture, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
