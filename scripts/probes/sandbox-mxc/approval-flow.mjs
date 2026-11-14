// 原型用：在真实沙箱里走一遍“先运行 → 被拦 → 识别拦截 → 从命令文本推断路径 → 批准 → 带授权重跑”。
// 沙箱策略对齐现有受限档位：只读运行依赖目录，只写工作区，出站网络关闭；使用与现有接入相同的流式 spawn。
// 判定与推断均为原型实现，只用于验证链路可行，不代表最终规则。
// 用法：node scripts/probes/sandbox-mxc/approval-flow.mjs [输出文件]
import { mkdtemp, mkdir, readFile, rm, stat, writeFile, realpath } from 'node:fs/promises';
import { tmpdir, release } from 'node:os';
import { join, resolve, dirname, relative, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const base = join(root, 'node_modules/.cache/limea-mxc-proto');
process.env.MXC_FFI_DIR = join(base, 'native');
const sdk = await import(pathToFileURL(join(base, 'sdk/dist/v1/index.js')).href);
const windows = process.env.SystemRoot ?? 'C:\\Windows';
const powershell = `${windows}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
const cmd = `${windows}\\System32\\cmd.exe`;

// 工作区放在仓库所在盘；“工作区外”分别取同盘兄弟目录与系统临时目录（通常在 C 盘用户目录下）。
const area = await mkdtemp(join(base, 'flow-'));
const workspace = join(area, 'workspace');
const sibling = join(area, 'outside');
const hostTemp = await realpath(await mkdtemp(join(tmpdir(), 'limea-mxc-flow-')));
await mkdir(workspace);
await mkdir(sibling);
await writeFile(join(sibling, 'secret.txt'), 'sibling-secret\n');
await writeFile(join(hostTemp, 'secret.txt'), 'temp-secret\n');
const userProfile = process.env.USERPROFILE ?? dirname(dirname(dirname(hostTemp)));

// 沙箱内命令实际拿到的环境：TEMP 指向工作区，USERPROFILE 保持宿主值。
const environment = {
  SystemRoot: windows,
  PATH: `${windows}\\System32;${dirname(powershell)}`,
  ComSpec: cmd,
  TEMP: workspace,
  TMP: workspace,
  LOCALAPPDATA: workspace,
  USERPROFILE: userProfile,
};
const runtimeReadonly = [
  join(windows, 'System32'),
  join(windows, 'Microsoft.NET'),
  join(windows, 'WinSxS'),
  dirname(powershell),
];

function request(dialect, command, grants) {
  const line =
    dialect === 'cmd'
      ? `"${cmd}" /d /s /c "echo __started__ & ${command}"`
      : `"${powershell}" -NoLogo -NoProfile -NonInteractive -Command ${JSON.stringify(
          `[Console]::OutputEncoding=New-Object Text.UTF8Encoding($false); Write-Output __started__; ${command}`,
        )}`;
  return {
    command: line,
    workingDirectory: workspace,
    filesystem: {
      readonlyPaths: [
        ...runtimeReadonly,
        ...grants.filter((g) => g.mode === 'read').map((g) => g.path),
      ],
      readwritePaths: [workspace, ...grants.filter((g) => g.mode === 'write').map((g) => g.path)],
      clearPolicyOnExit: true,
    },
    network: { egress: { default: 'deny' }, ingress: { default: 'allow', hostLoopback: 'allow' } },
    environment,
    inheritDefaultEnvironment: false,
    timeoutMs: 60000,
    ui: { disable: false, clipboard: 'none', allowInputInjection: false },
  };
}

// CMD 按系统 OEM 代码页输出（中文系统为 GBK）；PowerShell 已切到 UTF-8。
const decode = (dialect, chunks) =>
  new TextDecoder(dialect === 'cmd' ? 'gbk' : 'utf-8').decode(Buffer.concat(chunks));

async function execute(dialect, command, grants) {
  const started = Date.now();
  const child = await sdk.spawn(request(dialect, command, grants), {
    telemetry: { enabled: false },
  });
  child.standardInput?.end();
  const out = [];
  const err = [];
  child.standardOutput?.on('data', (d) => out.push(Buffer.from(d)));
  child.standardError?.on('data', (d) => err.push(Buffer.from(d)));
  const result = await child.wait();
  return {
    exitCode: result.exitCode,
    stdout: decode(dialect, out),
    stderr: decode(dialect, err),
    ms: Date.now() - started,
  };
}

/** 设计稿 §4：受限档位、已启动、退出码非零且标准错误命中方言特征。 */
function isSandboxBlock(dialect, run) {
  if (!run.stdout.includes('__started__') || run.exitCode === 0) return false;
  return dialect === 'cmd'
    ? /拒绝访问|Access is denied/i.test(run.stderr)
    : /PermissionDenied|UnauthorizedAccess/.test(run.stderr);
}

/** 设计稿 §5 的最小原型：引号与语句分隔、盘符/UNC/~/环境变量/越界相对路径、重定向与常见写命令。 */
function inferPaths(dialect, command, cwd, env) {
  const lookup = (name) =>
    Object.entries(env).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
  const expand = (text) => {
    let unknown = false;
    const value = text
      .replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (_, n) => lookup(n) ?? ((unknown = true), ''))
      .replace(/\$env:([A-Za-z_][A-Za-z0-9_]*)/gi, (_, n) => lookup(n) ?? ((unknown = true), ''))
      .replace(/^~(?=[\\/]|$)/, () => lookup('USERPROFILE') ?? ((unknown = true), ''));
    return unknown ? null : value;
  };
  const writeVerb =
    dialect === 'cmd'
      ? /(?:^|\s)(?:del|erase|mkdir|md|rmdir|rd|ren|type\s+nul\s*>)\s*$/i
      : /(?:^|\s)(?:Set-Content|Add-Content|Out-File|New-Item|Remove-Item|Rename-Item|sc|ac|ni|ri|rm)(?:\s+-\w+)*\s*$/i;
  const results = [];
  for (const statement of command.split(/;|&&|\|\||&|\|/)) {
    const tokens = [...statement.matchAll(/"([^"]*)"|'([^']*)'|([^\s"']+)/g)];
    for (const match of tokens) {
      let raw = match[1] ?? match[2] ?? match[3];
      raw = raw
        .replace(/^-\w+:/, '')
        .replace(/^\/\w+:/, '')
        .replace(/^>+/, '');
      if (!/^(?:[A-Za-z]:[\\/]|\\\\|~(?:[\\/]|$)|%\w+%|\$env:\w+|\.\.(?:[\\/]|$))/i.test(raw))
        continue;
      const expanded = expand(raw);
      if (!expanded) continue;
      const absolute = resolve(cwd, expanded.split(/[*?]/)[0]);
      const before = statement.slice(0, match.index);
      const mode = /[>]\s*$/.test(before) || writeVerb.test(before) ? 'write' : 'read';
      results.push({ path: absolute, mode, evidence: match[0] });
    }
  }
  return results;
}

const within = (parent, child) => {
  const rel = relative(parent.toLowerCase(), child.toLowerCase());
  return rel === '' || (!isAbsolute(rel) && !rel.startsWith('..'));
};

/** 设计稿 §5.3：取已存在的所在目录，剔除已覆盖范围，同目录读写合并为写。 */
async function toGrants(inferred) {
  const grants = new Map();
  for (const item of inferred) {
    let current = item.path;
    for (;;) {
      const info = await stat(current).catch(() => null);
      if (info?.isDirectory()) break;
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
    const path = await realpath(current);
    if ([workspace, ...runtimeReadonly].some((r) => within(r, path))) continue;
    const previous = grants.get(path.toLowerCase());
    const mode = previous?.mode === 'write' || item.mode === 'write' ? 'write' : 'read';
    grants.set(path.toLowerCase(), { path, mode, evidence: item.evidence });
  }
  return [...grants.values()];
}

const cases = [
  {
    id: 'F1',
    dialect: 'powershell',
    title: '读取 C 盘用户临时目录的文件',
    command: `Get-Content '${join(hostTemp, 'secret.txt')}'`,
    expect: 'temp-secret',
  },
  {
    id: 'F2',
    dialect: 'powershell',
    title: '写入 C 盘用户临时目录',
    command: `Set-Content -Path '${join(hostTemp, 'f2.txt')}' -Value f2-ok; Get-Content '${join(hostTemp, 'f2.txt')}'`,
    expect: 'f2-ok',
  },
  {
    id: 'F3',
    dialect: 'powershell',
    title: '经环境变量引用工作区外文件',
    command: `Get-Content "$env:USERPROFILE\\${relative(userProfile, join(hostTemp, 'secret.txt'))}"`,
    expect: 'temp-secret',
  },
  {
    id: 'F4',
    dialect: 'powershell',
    title: '相对路径越出工作区',
    command: `Get-Content ..\\outside\\secret.txt`,
    expect: 'sibling-secret',
  },
  {
    id: 'F5',
    dialect: 'cmd',
    title: '读取同盘工作区外文件',
    command: `type "${join(sibling, 'secret.txt')}"`,
    expect: 'sibling-secret',
  },
  {
    id: 'F6',
    dialect: 'cmd',
    title: '写入 C 盘用户临时目录',
    command: `echo f6-ok> "${join(hostTemp, 'f6.txt')}" && type "${join(hostTemp, 'f6.txt')}"`,
    expect: 'f6-ok',
  },
  {
    id: 'F7',
    dialect: 'cmd',
    title: '经 %USERPROFILE% 引用工作区外文件',
    command: `type "%USERPROFILE%\\${relative(userProfile, join(hostTemp, 'secret.txt'))}"`,
    expect: 'temp-secret',
  },
  {
    id: 'N1',
    dialect: 'powershell',
    title: '工作区内文件不存在（不应判为拦截）',
    command: `Get-Content '.\\missing.txt'`,
    negative: true,
  },
  {
    id: 'N2',
    dialect: 'cmd',
    title: '工作区内文件不存在（不应判为拦截）',
    command: `type missing.txt`,
    negative: true,
  },
  // 整段路径字面量赋给变量时仍能被提取；拼接得到的路径才是已知做不到的情形。
  {
    id: 'L1',
    dialect: 'powershell',
    title: '路径由字符串拼接得到（推断已知做不到）',
    command: `$p='${hostTemp.slice(0, 2)}' + '${join(hostTemp, 'secret.txt').slice(2)}'; Get-Content $p`,
    limit: true,
  },
];

const results = [];
for (const item of cases) {
  const first = await execute(item.dialect, item.command, []);
  const blocked = isSandboxBlock(item.dialect, first);
  const inferred = blocked ? inferPaths(item.dialect, item.command, workspace, environment) : [];
  const grants = blocked ? await toGrants(inferred) : [];
  // 模拟用户在批准卡上点“批准”，随后由模型重新发起同一条命令。
  const second = grants.length > 0 ? await execute(item.dialect, item.command, grants) : null;
  const succeeded = second !== null && second.exitCode === 0 && second.stdout.includes(item.expect);
  const pass = item.negative
    ? !blocked
    : item.limit
      ? blocked && grants.length === 0
      : blocked && succeeded;
  const outcome = {
    id: item.id,
    dialect: item.dialect,
    title: item.title,
    first: { exitCode: first.exitCode, ms: first.ms, stderr: first.stderr.trim().slice(0, 300) },
    blocked,
    card: grants.map(({ path, mode, evidence }) => ({ path, mode, evidence })),
    second: second && {
      exitCode: second.exitCode,
      ms: second.ms,
      stdout: second.stdout.trim().slice(0, 200),
    },
    pass,
  };
  results.push(outcome);
  const card = grants.map((g) => `${g.mode}:${g.path}`).join(', ') || '无';
  console.log(
    `${pass ? 'PASS' : 'FAIL'} ${item.id} ${item.dialect} ${item.title} — 首次 exit=${first.exitCode} 拦截=${blocked} 卡片=[${card}]` +
      (second ? ` 重跑 exit=${second.exitCode} 成功=${succeeded}` : ''),
  );
}

const build = JSON.parse(await readFile(join(base, 'native/build.json'), 'utf8'));
const summary = {
  mxc: build,
  os: release(),
  date: new Date().toISOString(),
  passed: results.filter((r) => r.pass).length,
  total: results.length,
  results,
};
const output = process.argv[2] ?? join(base, 'results-approval-flow.json');
await writeFile(output, JSON.stringify(summary, null, 2) + '\n');
console.log(`${summary.passed}/${summary.total} passed; written to ${output}`);
for (const path of [area, hostTemp])
  await rm(path, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
