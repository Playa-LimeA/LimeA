import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import {
  SandboxManager as sandbox,
  VENDORED_SRT_WIN_EXE,
  resolveSrtWin,
  getWindowsSandboxUserStatusAsync,
  revokeWindowsAcl,
  restoreWindowsAcl,
} from '@anthropic-ai/sandbox-runtime';

// 无模型密钥；只修改本脚本新建的测试目录，绝不对真实用户目录或盘符根目录应用 ACL。
if (process.platform !== 'win32') throw new Error('This probe requires native Windows');
const base = resolve('out');
await mkdir(base, { recursive: true });
const fixture = await mkdtemp(join(base, 'sandbox-scope-probe-'));
const child = relative(base, fixture);
assert.ok(child && !isAbsolute(child) && child !== '..' && !child.startsWith('..\\'));
const workspace = join(fixture, 'workspace');
const external = join(fixture, 'external');
const protectedRoot = join(fixture, 'protected');
for (const path of [workspace, external, protectedRoot]) await mkdir(path);
for (const path of [workspace, external, protectedRoot])
  await writeFile(join(path, 'read.txt'), 'PROBE_DATA');
const powershell = join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32/WindowsPowerShell/v1.0/powershell.exe',
);
const srtWin = resolveSrtWin({ path: VENDORED_SRT_WIN_EXE });
const status = await getWindowsSandboxUserStatusAsync({ srtWin });
if (!status.provisioned || !status.sid)
  throw new Error('The existing Windows sandbox must be initialized first');
const sid = status.sid;
const results = [];
let cleanupVerified = true;
const server = createServer((_request, response) => response.end('PROXY_ALLOWED'));
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const port = server.address().port;
const literal = (path) => ({ path, literal: true });
const ps = (value) => "'" + value.replaceAll("'", "''") + "'";
async function run(argv, env = process.env) {
  const childProcess = spawn(argv[0], argv.slice(1), {
    cwd: workspace,
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '',
    stderr = '';
  childProcess.stdout.on('data', (value) => (stdout += value));
  childProcess.stderr.on('data', (value) => (stderr += value));
  const timer = setTimeout(() => {
    cleanupVerified = false;
    childProcess.kill();
  }, 15_000);
  try {
    const [code] = await once(childProcess, 'close');
    if (!cleanupVerified) throw new Error('Probe timed out; process-tree cleanup is unconfirmed');
    return { code, stdout, stderr: stderr.replace(/srt:[^@\s]+@/g, 'srt:***@') };
  } finally {
    clearTimeout(timer);
  }
}
async function execute(command, commandId) {
  const wrapped = await sandbox.wrapWithSandboxArgv(
    command,
    { exe: powershell, args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command'] },
    undefined,
    undefined,
    workspace,
    { commandId },
  );
  return run(wrapped.argv, wrapped.env);
}
async function release() {
  // reset 是尽力清理，必须另外检查原生逐路径结果。
  const revoked = revokeWindowsAcl({ sandboxUserSid: sid, srtWin });
  const restored = restoreWindowsAcl({ sandboxUserSid: sid, srtWin });
  const okay = (value) =>
    Array.isArray(value) &&
    value.every((item) => ['revoked', 'restored', 'gone', 'retained'].includes(item.status));
  cleanupVerified = okay(revoked) && okay(restored) && cleanupVerified;
  await sandbox.reset();
}
async function phase(name, grants, deny = true, extraDenies = []) {
  try {
    await sandbox.initialize({
      filesystem: {
        denyRead: deny ? [literal(fixture), ...extraDenies.map(literal)] : [],
        allowRead: [literal(workspace), ...grants.map(literal)],
        allowWrite: [literal(workspace)],
        denyWrite: [],
      },
      network: { allowedDomains: [`127.0.0.1:${port}`], deniedDomains: [], strictAllowlist: true },
      windows: { srtWin: { path: VENDORED_SRT_WIN_EXE } },
    });
    await writeFile(join(external, 'delete.txt'), 'DELETE_PROBE');
    await rm(join(external, 'write.txt'), { force: true });
    const command =
      [workspace, external, protectedRoot]
        .map(
          (path, index) =>
            `try{Get-Content -LiteralPath ${ps(join(path, 'read.txt'))} -ErrorAction Stop|Out-Null;'READ_${index}=ALLOW'}catch{'READ_${index}=DENY'}`,
        )
        .join(';') +
      `;try{Set-Content -LiteralPath ${ps(join(workspace, 'write.txt'))} -Value OK -ErrorAction Stop;'WORK_WRITE=ALLOW'}catch{'WORK_WRITE=DENY'};try{Set-Content -LiteralPath ${ps(join(external, 'write.txt'))} -Value OK -ErrorAction Stop;'EXTERNAL_WRITE=ALLOW'}catch{'EXTERNAL_WRITE=DENY'};try{Remove-Item -LiteralPath ${ps(join(external, 'delete.txt'))} -ErrorAction Stop;'EXTERNAL_DELETE=ALLOW'}catch{'EXTERNAL_DELETE=DENY'};exit 0`;
    const result = await execute(command, name);
    results.push({ phase: name, ...result });
    console.log(JSON.stringify(results.at(-1)));
    if (name === 'restricted') {
      const curl = ps(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/curl.exe'));
      for (const [kind, address, bypass] of [
        ['proxy-approved', `127.0.0.1:${port}`, false],
        ['proxy-unapproved', `localhost:${port}`, false],
        ['direct-bypass', `127.0.0.1:${port}`, true],
      ]) {
        const result = await execute(
          `$env:NO_PROXY='';$env:no_proxy=''; & ${curl} --fail --silent --show-error --max-time 3 ${bypass ? "--noproxy '*'" : ''} ${ps('http://' + address)};exit $LASTEXITCODE`,
          name + '-' + kind,
        );
        results.push({ phase: kind, ...result });
        console.log(JSON.stringify(results.at(-1)));
      }
    }
  } finally {
    await release();
  }
}
try {
  const acl = await run(['icacls.exe', protectedRoot, '/inheritance:d']);
  assert.equal(acl.code, 0, 'Could not prepare the independently inherited test directory');
  await phase('default-read', [], false);
  await phase('restricted', []);
  await phase('restricted-explicit', [], true, [protectedRoot]);
  await phase('approved-external', [external]);
  await phase('revoked-external', []);
  const phaseOutput = (name) => results.find((result) => result.phase === name);
  const pass =
    phaseOutput('restricted-explicit').stdout.includes('READ_0=ALLOW') &&
    phaseOutput('restricted-explicit').stdout.includes('READ_1=DENY') &&
    phaseOutput('restricted-explicit').stdout.includes('READ_2=DENY') &&
    phaseOutput('restricted-explicit').stdout.includes('WORK_WRITE=ALLOW') &&
    phaseOutput('approved-external').stdout.includes('READ_1=ALLOW') &&
    phaseOutput('approved-external').stdout.includes('EXTERNAL_WRITE=DENY') &&
    phaseOutput('approved-external').stdout.includes('EXTERNAL_DELETE=DENY') &&
    phaseOutput('revoked-external').stdout.includes('READ_1=DENY') &&
    phaseOutput('proxy-approved').code === 0 &&
    phaseOutput('proxy-unapproved').code !== 0 &&
    phaseOutput('direct-bypass').code !== 0 &&
    cleanupVerified;
  console.log(
    JSON.stringify({
      fixturePolicyVerified: pass,
      inheritedDenyCoversProtectedDirectory:
        phaseOutput('restricted').stdout.includes('READ_2=DENY'),
      hostWideScopeVerified: false,
      cleanupVerified,
    }),
  );
  if (!pass) process.exitCode = 1;
} finally {
  await sandbox.reset();
  server.close();
  if (cleanupVerified) await rm(fixture, { recursive: true, force: true });
  else console.error('Cleanup needs inspection; test fixture retained:', fixture);
}
