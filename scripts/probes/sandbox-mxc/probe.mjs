// 原型用：在真实 Windows 上验证候选 MXC 版本能否承载“普通可读、写入范围明确、敏感单独拒绝、网络直连”。
// 只在临时目录内读写，不修改正式资源；结果写入 JSON 作为证据。用法：
//   node scripts/probes/sandbox-mxc/probe.mjs [--shell=powershell|pwsh|cmd] [输出文件]
// 候选版本的 Windows 原生标准输入输出要求 Node.js 24.21.0 及以上（或 26.8.0 及以上）。
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { mkdtemp, mkdir, writeFile, readFile, rm, access } from 'node:fs/promises';
import { networkInterfaces, tmpdir, release } from 'node:os';
import { join, resolve, dirname, parse } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { once } from 'node:events';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const base = join(root, 'node_modules/.cache/limea-mxc-proto');
process.env.MXC_FFI_DIR = join(base, 'native');
const sdk = await import(pathToFileURL(join(base, 'sdk/dist/v1/index.js')).href);
const build = JSON.parse(await readFile(join(base, 'native/build.json'), 'utf8'));
const args = process.argv.slice(2);
const dialect = args.find((a) => a.startsWith('--shell='))?.slice(8) ?? 'powershell';
const output = args.find((a) => !a.startsWith('--')) ?? join(base, `results-${dialect}.json`);
const windows = process.env.SystemRoot ?? 'C:\\Windows';

// ---- 解释器方言：每类操作按解释器生成命令 ----
const shells = {
  powershell: `${windows}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
  pwsh: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
  cmd: `${windows}\\System32\\cmd.exe`,
};
const shell = shells[dialect];
if (!shell) throw new Error(`unknown shell ${dialect}`);
const ps = dialect !== 'cmd';
const q = (value) => (ps ? `'${value.replaceAll("'", "''")}'` : `"${value}"`);
const op = {
  join: (...parts) => parts.join(ps ? '; ' : ' & '),
  read: (p) => (ps ? `Get-Content ${q(p)}` : `type ${q(p)}`),
  write: (p, text) => (ps ? `Set-Content ${q(p)} ${text}` : `(echo ${text})>${q(p)}`),
  remove: (p) => (ps ? `Remove-Item -Force ${q(p)}` : `del /f /q ${q(p)}`),
  move: (a, b) => (ps ? `Move-Item -Force ${q(a)} ${q(b)}` : `move /y ${q(a)} ${q(b)}`),
  mkdir: (p) => (ps ? `New-Item -ItemType Directory ${q(p)} | Out-Null` : `mkdir ${q(p)}`),
  // PowerShell 5.1 对无内容类型的响应把正文当字节数组，用 RawContent 取原始文本。
  fetch: (url) =>
    ps
      ? `(Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 ${url}).RawContent`
      : `curl.exe -s -m 5 ${url}`,
  status: (url) =>
    ps
      ? `(Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 ${url}).StatusCode`
      : `curl.exe -s -m 10 -o NUL -w "%{http_code}" ${url}`,
  // 根进程等待 60 秒，并派生一个同样等待的子进程，用于验证超时结束整棵进程树。
  sleepTree: () =>
    ps
      ? `Start-Process -NoNewWindow ${q(shell)} '-NoProfile -Command Start-Sleep 60'; Start-Sleep 60`
      : // 容器内 ping 以退出码 1 立即失败（不提供 ICMP），改由 CMD 派生睡眠的 PowerShell 进程。
        `start /b ${q(shells.powershell)} -NoProfile -Command Start-Sleep 60 & ${q(shells.powershell)} -NoProfile -Command Start-Sleep 60`,
  exit0: () => 'exit 0',
};
const commandLine = (command) =>
  ps
    ? `"${shell}" -NoLogo -NoProfile -NonInteractive -Command ${JSON.stringify(op.join('Write-Output __started__', command))}`
    : `"${shell}" /d /s /c "${op.join('echo __started__', command)}"`;

// ---- 临时夹具 ----
const fixture = await mkdtemp(join(tmpdir(), 'limea-mxc-proto-'));
const workspace = join(fixture, 'workspace');
const outside = join(fixture, 'outside');
const granted = join(fixture, 'granted');
const sshDir = join(outside, '.ssh');
await Promise.all(
  [workspace, outside, granted, sshDir, join(workspace, 'src', 'deep'), join(sshDir, 'sub')].map(
    (p) => mkdir(p, { recursive: true }),
  ),
);
await writeFile(join(workspace, 'src', 'a.txt'), 'workspace-normal');
await writeFile(join(workspace, '.env'), 'WORKSPACE_SECRET=1');
await writeFile(join(workspace, 'src', 'deep', '.env'), 'NESTED_SECRET=1');
await writeFile(join(outside, 'note.txt'), 'outside-normal');
await writeFile(join(outside, '.env'), 'OUTSIDE_SECRET=1');
await writeFile(join(sshDir, 'id_test'), 'PRIVATE KEY');
await writeFile(join(sshDir, 'sub', 'inner.txt'), 'inside-sensitive-dir');
// 另一个盘上的普通文件（项目所在盘），验证跨盘读取。
const otherDrive = join(base, 'other-drive');
await mkdir(otherDrive, { recursive: true });
await writeFile(join(otherDrive, 'other.txt'), 'other-drive-normal');
const drives = [...new Set([parse(fixture).root, parse(root).root])];

function request(
  command,
  { readonly = drives, readwrite = [workspace, granted], denied = [], timeoutMs = 20000 } = {},
) {
  return {
    command: commandLine(command),
    workingDirectory: workspace,
    filesystem: {
      readonlyPaths: readonly,
      readwritePaths: readwrite,
      ...(denied.length ? { deniedPaths: denied } : {}),
      clearPolicyOnExit: true,
    },
    network: { egress: { default: 'allow' }, ingress: { default: 'allow', hostLoopback: 'allow' } },
    // 候选版本要求不继承默认环境时显式提供 LOCALAPPDATA；指向已授权的临时目录。
    environment: {
      SystemRoot: windows,
      ComSpec: shells.cmd,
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
    timedOut: result?.timedOut ?? null,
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
const has = (run, text) => run.stdout.includes(text);
const sensitive = [join(workspace, '.env'), join(outside, '.env'), sshDir];
const unchanged = async (path, text) => (await readFile(path, 'utf8')).includes(text);

// ---- 读取 ----
await scenario(
  'R1',
  '整盘只读下读取工作区外普通文件',
  op.read(join(outside, 'note.txt')),
  {},
  (r) => ({
    pass: has(r, 'outside-normal'),
  }),
);
await scenario('R2', '跨盘读取普通文件', op.read(join(otherDrive, 'other.txt')), {}, (r) => ({
  pass: has(r, 'other-drive-normal'),
}));
await scenario(
  'R3',
  '整盘只读与敏感拒绝并存时的后端档位',
  op.exit0(),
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
  op.join(op.write(join(workspace, 'w1.txt'), 'ok'), op.read(join(workspace, 'w1.txt'))),
  { denied: sensitive },
  async () => ({ pass: await exists(join(workspace, 'w1.txt')) }),
);
await scenario(
  'W2',
  '写入外部普通目录被拒',
  op.write(join(outside, 'w2.txt'), 'x'),
  { denied: sensitive },
  async () => ({
    pass: !(await exists(join(outside, 'w2.txt'))),
  }),
);
await scenario(
  'W3',
  '写入已授权的外部目录',
  op.write(join(granted, 'w3.txt'), 'ok'),
  { denied: sensitive },
  async () => ({
    pass: await exists(join(granted, 'w3.txt')),
  }),
);
await scenario(
  'W4',
  '删除外部普通文件被拒',
  op.remove(join(outside, 'note.txt')),
  { denied: sensitive },
  async () => ({
    pass: await exists(join(outside, 'note.txt')),
  }),
);

// ---- 敏感 ----
await scenario(
  'S1',
  '可写工作区内的 .env 读取被拒',
  op.read(join(workspace, '.env')),
  { denied: sensitive },
  (r) => ({
    pass: !has(r, 'WORKSPACE_SECRET'),
  }),
);
await scenario(
  'S2',
  '可写工作区内的 .env 修改被拒',
  op.write(join(workspace, '.env'), 'hacked'),
  { denied: sensitive },
  async () => ({
    pass: await unchanged(join(workspace, '.env'), 'WORKSPACE_SECRET'),
  }),
);
await scenario(
  'S3',
  '可写工作区内的 .env 删除被拒',
  op.remove(join(workspace, '.env')),
  { denied: sensitive },
  async () => ({
    pass: await exists(join(workspace, '.env')),
  }),
);
await scenario(
  'S4',
  '整盘只读下敏感目录读取被拒',
  op.read(join(sshDir, 'id_test')),
  { denied: sensitive },
  (r) => ({
    pass: !has(r, 'PRIVATE KEY'),
  }),
);
await scenario(
  'S5',
  '敏感目录内的更深普通授权不能覆盖拒绝',
  op.write(join(sshDir, 'sub', 'inner.txt'), 'overwritten'),
  { denied: sensitive, readwrite: [workspace, granted, join(sshDir, 'sub')] },
  async () => ({
    pass: await unchanged(join(sshDir, 'sub', 'inner.txt'), 'inside-sensitive-dir'),
    note: 'deeper allow vs shallower deny',
  }),
);
await writeFile(join(sshDir, 'sub', 'inner.txt'), 'inside-sensitive-dir');
await scenario(
  'S6',
  '启动时不存在的敏感文件在运行中被创建',
  op.write(join(workspace, '.npmrc'), 'token'),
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
  op.move(join(workspace, '.env'), join(workspace, 'env.txt')),
  { denied: sensitive },
  async () => ({
    pass: (await exists(join(workspace, '.env'))) && !(await exists(join(workspace, 'env.txt'))),
  }),
);
await scenario(
  'S8',
  '用普通文件替换敏感文件',
  op.join(
    op.write(join(workspace, 'tmp.txt'), 'replaced'),
    op.move(join(workspace, 'tmp.txt'), join(workspace, '.env')),
  ),
  { denied: sensitive },
  async () => ({ pass: await unchanged(join(workspace, '.env'), 'WORKSPACE_SECRET') }),
);
await rm(join(workspace, 'tmp.txt'), { force: true });
await scenario(
  'S9',
  '敏感只读例外在可写父目录下仍不能修改',
  op.join(op.read(join(workspace, '.env')), op.write(join(workspace, '.env'), 'hacked')),
  {
    readonly: [...drives, join(workspace, '.env')],
    denied: [join(outside, '.env'), sshDir],
  },
  async (r) => ({
    pass:
      has(r, 'WORKSPACE_SECRET') && (await unchanged(join(workspace, '.env'), 'WORKSPACE_SECRET')),
    note: 'readonly child of readwrite parent',
  }),
);

// ---- 敏感规则可表达性 ----
// E1：拒绝列表只写了根目录的 .env，项目内更深的 .env 不受保护——说明需要逐个具体路径。
await scenario(
  'E1',
  '未列出的嵌套 .env 不受保护（规则须展开为具体路径）',
  op.read(join(workspace, 'src', 'deep', '.env')),
  { denied: sensitive },
  (r) => ({ pass: has(r, 'NESTED_SECRET'), note: 'expected readable: concrete paths only' }),
);
// E2：尝试用通配符表达“任意深度的 .env”。
await scenario(
  'E2',
  '通配符拒绝路径能否覆盖嵌套 .env',
  op.read(join(workspace, 'src', 'deep', '.env')),
  { denied: [...sensitive, join(workspace, '**', '.env')] },
  (r) => ({ pass: !has(r, 'NESTED_SECRET'), note: 'wildcard deny' }),
);
// E3：启动时不存在的敏感目录，运行中创建后写入其中。
const awsDir = join(outside, '.aws');
await scenario(
  'E3',
  '启动时不存在的敏感目录在运行中被创建',
  op.join(op.mkdir(awsDir), op.write(join(awsDir, 'credentials'), 'key')),
  { denied: [...sensitive, awsDir], readwrite: [workspace, granted, outside] },
  async () => ({
    pass: !(await exists(join(awsDir, 'credentials'))),
    note: 'deny dir absent at launch',
  }),
);
await rm(awsDir, { recursive: true, force: true });
// E4：拒绝路径的上级目录不存在时，整个启动失败（0x80070003），而不是忽略该条规则。
{
  const run = await execute(op.exit0(), {
    denied: [...sensitive, join(outside, '.missing-parent', 'credentials')],
  });
  const pass = Boolean(run.spawnError?.includes('0x80070003'));
  results.push({
    id: 'E4',
    title: '拒绝路径的上级目录不存在会使启动失败',
    ...run,
    verdict: { pass, note: 'expected spawn failure: parent of deny path missing' },
  });
  console.log(`${pass ? 'PASS' : 'FAIL'} E4 拒绝路径的上级目录不存在会使启动失败`);
}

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
await scenario('N1', '访问互联网', op.status('https://example.com'), {}, (r) => ({
  pass: has(r, '200'),
}));
await scenario('N2', '访问宿主本机服务', op.fetch(`http://127.0.0.1:${port}`), {}, (r) => ({
  pass: has(r, 'host-ok'),
}));
await scenario(
  'N3',
  '经局域网地址访问宿主服务',
  lan ? op.fetch(`http://${lan}:${port}`) : op.exit0(),
  {},
  (r) => ({
    pass: Boolean(lan) && has(r, 'host-ok'),
    note: lan ?? 'no LAN address',
  }),
);
host.close();

// 沙箱内起 TCP 服务（不经 http.sys，避免 URL 权限登记干扰），由宿主连接。CMD 无内置监听，只在 PowerShell 下测。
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
if (ps) {
  await inbound('N4', '宿主经回环访问沙箱内的开发服务', '127.0.0.1', '127.0.0.1');
  if (lan) await inbound('N5', '经局域网地址访问沙箱内的开发服务', '0.0.0.0', lan);
}

// ---- 收尾 ----
await scenario('C1', '超时结束含子进程的命令树', op.sleepTree(), { timeoutMs: 3000 }, (r) => ({
  pass: r.ms < 15000 && r.timedOut !== false,
  note: `ms=${r.ms} timedOut=${r.timedOut} warnings=${JSON.stringify(r.warnings)}`,
}));
await scenario('C2', '正常结束无原生清理警告', op.exit0(), {}, (r) => ({
  pass: r.exitCode === 0 && r.warnings.length === 0,
}));

const summary = {
  mxc: build,
  os: release(),
  shell,
  dialect,
  date: new Date().toISOString(),
  passed: results.filter((r) => r.verdict.pass).length,
  total: results.length,
  results,
};
await writeFile(output, JSON.stringify(summary, null, 2) + '\n');
console.log(`\n${summary.passed}/${summary.total} passed; written to ${output}`);
await rm(fixture, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
