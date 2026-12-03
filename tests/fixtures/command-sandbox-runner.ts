import assert from 'node:assert/strict';
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  realpath,
  access,
  rm,
  readdir,
  link,
  symlink,
  copyFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import {
  createCommandProcessDriver,
  commandEnvironment,
} from '../../out/execution/infrastructure/commands/process-driver.js';
import { createMxcPlan } from '../../out/execution/infrastructure/commands/mxc-plan.js';
import { createShellCatalog } from '../../out/execution/infrastructure/commands/shells.js';
import { CommandError } from '../../out/execution/shared/contracts/commands.js';
import type {
  CommandRecord,
  CommandScope,
  ShellSnapshot,
} from '../../out/execution/shared/contracts/commands.js';
import type { CommandProcess } from '../../out/execution/application/ports/command-process.js';

const directory = await mkdtemp(join(tmpdir(), 'limea-mxc-native-'));
const root = join(directory, 'workspace'),
  external = join(directory, 'external'),
  protectedRoot = join(directory, 'protected'),
  control = join(directory, 'control');
for (const path of [root, external, protectedRoot, control]) await mkdir(path);
const otherVolume = await mkdtemp(resolve('out/mxc-native-'));
const q = (value: string) => "'" + value.replaceAll("'", "''") + "'";
const entry = process.env.LIMEA_COMMAND_RESOURCE_BASE ?? resolve('out/main');
const mxc = {
  resources: join(entry, 'sandbox-resources/mxc'),
  hostPath: join(entry, 'mxc-command-host.cjs'),
  srtHelper: join(
    entry.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked'),
    'sandbox-resources/srt-win/x64/srt-win.exe',
  ),
};
const driver = createCommandProcessDriver({ controlDirectory: control, mxc });
const shell = await createShellCatalog({
  async getCommandPreference() {
    return 'auto';
  },
} as unknown as Parameters<typeof createShellCatalog>[0]).forMode('auto');
assert.equal(shell.dialect, 'pwsh');
assert.ok(Number.parseInt(shell.version) >= 7);
assert.ok(!/[\\/]WindowsApps[\\/]/i.test(shell.file), '受限自动选择不能使用商店版');
// 驱动只消费执行标识、shell 与时间窗口；类型上补齐 CommandRecord 契约形态。
const record = (command: string, timeout = 10000): CommandRecord =>
  ({
    executionId: randomUUID(),
    logVersion: randomUUID(),
    cwd: root,
    command,
    shell,
    pid: null,
    startedAt: Date.now(),
    deadlineAt: Date.now() + timeout,
    permissionMode: 'auto',
  }) as unknown as CommandRecord;
// 沙箱计划只读取授权路径与域名；其余 CommandScope 字段由驱动侧补齐。
type ScopeOptions = Partial<
  Pick<CommandScope, 'readPaths' | 'writePaths' | 'domains' | 'projectRoots' | 'skillResources'>
>;
const scope = (extra: ScopeOptions = {}) =>
  ({ workspaceRoot: root, signal: new AbortController().signal, ...extra }) as CommandScope;
let assertions = 0;
const check = (value: unknown, message: string) => {
  assert.ok(value, message);
  assertions++;
};
async function execute(
  command: string,
  extra: ScopeOptions = {},
  timeout = 10000,
  onStart?: (process: CommandProcess, record: CommandRecord) => void | Promise<void>,
  selectedShell?: ShellSnapshot,
) {
  const saved = record(command, timeout);
  if (selectedShell) saved.shell = selectedShell;
  const process = await driver.start(saved, scope(extra));
  let stdout = '',
    stderr = '';
  process.stdout.on('data', (chunk) => (stdout += chunk));
  process.stderr.on('data', (chunk) => (stderr += chunk));
  try {
    await onStart?.(process, saved);
    const result = await process.ended;
    check(
      result.treeExited && (await process.cleanup()),
      'command tree or sandbox cleanup unconfirmed: ' + stderr,
    );
    if (timeout !== 1000) check(result.reason !== 'timeout', 'unexpected command timeout');
    const receipt = JSON.parse(await readFile(join(control, saved.executionId + '.json'), 'utf8'));
    // 一秒截止可能早于解释器环境帧；已确认超时仍须验证清理与回执一致性。
    if (result.reason !== 'timeout')
      check(
        receipt.environment.path?.length > 0,
        `effective PATH missing (exit ${result.exitCode}, ${result.reason ?? 'no reason'}): ${stderr.slice(0, 1000)}`,
      );
    check(
      process.environment?.path === receipt.environment.path,
      'late environment did not reach process observation',
    );
    check(!stdout.includes('LIMEA_'), 'environment frame leaked into command output');
    check(!JSON.stringify(receipt).includes('http://srt:'), 'proxy credential leaked into receipt');
    return { ...result, stdout, stderr, saved, process };
  } finally {
    // 启动回调断言失败也必须结算子进程，避免清理目录的 EBUSY 掩盖原始错误。
    await process.stop();
    await process.ended;
  }
}
const server = createServer((_request, response) => response.end('APPROVED_HTTP'));
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const port = (server.address() as AddressInfo).port;
try {
  const delayed = join(root, 'delayed-startup.ps1');
  const startupGate = join(root, 'startup-release');
  await writeFile(
    delayed,
    `while(!(Test-Path -LiteralPath ${q(startupGate)})){Start-Sleep -Milliseconds 20};Invoke-Expression $args[0]`,
  );
  const delayedResult = await execute(
    'Write-Output LATE_STARTUP;exit 0',
    {},
    10000,
    async (handle) => {
      // 由父进程放行，直接证明 start 不等待用户启动配置；不依赖机器快慢。
      check(handle.environment?.path === null, 'startup gate did not delay environment frame');
      await writeFile(startupGate, 'release');
    },
    { ...shell, args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', delayed] },
  );
  check(delayedResult.stdout.includes('LATE_STARTUP'), 'delayed startup output missing');
  for (const path of [root, external, protectedRoot, otherVolume])
    await writeFile(join(path, 'read.txt'), 'TEST_DATA');
  const acl = spawn('icacls.exe', [protectedRoot, '/inheritance:d'], {
    windowsHide: true,
    stdio: 'ignore',
  });
  assert.equal((await once(acl, 'close'))[0], 0);
  for (const grant of ['none', 'read', 'none', 'write']) {
    const command =
      [root, external, protectedRoot, otherVolume]
        .map(
          (path, i) =>
            `try{[IO.File]::ReadAllText(${q(join(path, 'read.txt'))})|Out-Null;'R${i}=ALLOW'}catch{'R${i}=DENY'}`,
        )
        .join(';') +
      `;try{[IO.File]::WriteAllText(${q(join(root, 'write.txt'))},'YES');'W0=ALLOW'}catch{'W0=DENY'};try{[IO.File]::WriteAllText(${q(join(external, 'write.txt'))},'YES');'W1=ALLOW'}catch{'W1=DENY'};exit 0`;
    const result = await execute(
      command,
      grant === 'none'
        ? {}
        : grant === 'read'
          ? { readPaths: [external] }
          : { readPaths: [external], writePaths: [external] },
    );
    check(result.exitCode === 0, 'file probe failed: ' + result.stderr);
    for (const expected of [
      'R0=ALLOW',
      'R2=DENY',
      'R3=DENY',
      'W0=ALLOW',
      'R1=' + (grant === 'none' ? 'DENY' : 'ALLOW'),
      'W1=' + (grant === 'write' ? 'ALLOW' : 'DENY'),
    ])
      check(
        result.stdout.includes(expected),
        grant + ': ' + expected + ' missing: ' + result.stdout + result.stderr,
      );
  }
  const fileGrant = await execute(
    `[IO.File]::ReadAllText(${q(join(external, 'read.txt'))});exit 0`,
    { readPaths: [join(external, 'read.txt')] },
  );
  check(fileGrant.stdout.includes('TEST_DATA'), 'single file grant did not reach sandbox');
  const reservedRoot = join(await realpath(directory), 'skill-staging');
  const staged = join(reservedRoot, 'active');
  const sibling = join(reservedRoot, 'other-run');
  await mkdir(staged, { recursive: true });
  await mkdir(sibling);
  const asset = join(staged, 'asset.txt');
  const siblingAsset = join(sibling, 'asset.txt');
  const stagedScript = join(staged, 'copy.ps1');
  const copied = join(root, 'skill-copy.txt');
  await writeFile(asset, 'staged-resource');
  await writeFile(siblingAsset, 'sibling-resource');
  await writeFile(
    stagedScript,
    `param([string]$destination, [string]$other)
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'asset.txt') -Destination $destination -ErrorAction Stop
try{[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'asset.txt'),'BAD');'OWN=ALLOW'}catch{'OWN=DENY'}
try{[IO.File]::ReadAllText($other)|Out-Null;'SIBLING=ALLOW'}catch{'SIBLING=DENY'}`,
  );
  const skillScope = (read: boolean, active = true): ScopeOptions => ({
    readPaths: read ? [staged] : [],
    skillResources: {
      reservedRoot,
      readRoots: read ? [staged] : [],
      async recheck() {
        if (!active) throw new CommandError('INVALID_SCOPE', 'Revoked in native test');
      },
    },
  });
  const withoutSkill = await execute(
    `try{[IO.File]::ReadAllText(${q(asset)})|Out-Null;'STAGE=ALLOW'}catch{'STAGE=DENY'};exit 0`,
    skillScope(false),
  );
  check(withoutSkill.stdout.includes('STAGE=DENY'), 'unrequested skill mount was accessible');
  const skill = await execute(
    `& ${q(stagedScript)} ${q(copied)} ${q(siblingAsset)};exit 0`,
    skillScope(true),
  );
  check(skill.stdout.includes('OWN=DENY'), 'read-only skill mount allowed a write');
  check(skill.stdout.includes('SIBLING=DENY'), 'skill mount exposed another run');
  check((await readFile(copied, 'utf8')) === 'staged-resource', 'staged script did not copy asset');
  await assert.rejects(
    driver.start(record('exit 0'), scope({ ...skillScope(false), readPaths: [reservedRoot] })),
    { code: 'INVALID_SCOPE' },
  );
  const revokedMarker = join(root, 'revoked-skill-start.txt');
  await assert.rejects(
    driver.start(
      record(`[IO.File]::WriteAllText(${q(revokedMarker)},'BAD')`),
      scope(skillScope(true, false)),
    ),
    { code: 'INVALID_SCOPE' },
  );
  await assert.rejects(access(revokedMarker), { code: 'ENOENT' });
  const multiFolder = await execute(
    `[IO.File]::WriteAllText(${q(join(root, 'first-member.txt'))},'first');[IO.File]::WriteAllText(${q(join(external, 'second-member.txt'))},'second');try{[IO.File]::ReadAllText(${q(join(protectedRoot, 'read.txt'))})|Out-Null;'THIRD=ALLOW'}catch{'THIRD=DENY'};exit 0`,
    { projectRoots: await Promise.all([root, external].map((folder) => realpath(folder))) },
  );
  check(
    multiFolder.exitCode === 0 && multiFolder.stdout.includes('THIRD=DENY'),
    'multi-folder sandbox admitted the wrong roots',
  );
  assert.equal(await readFile(join(root, 'first-member.txt'), 'utf8'), 'first');
  assert.equal(await readFile(join(external, 'second-member.txt'), 'utf8'), 'second');
  await symlink(external, join(root, 'junction'), 'junction');
  const junction = await execute(
    `try{[IO.File]::ReadAllText(${q(join(root, 'junction/read.txt'))})|Out-Null;'J=ALLOW'}catch{'J=DENY'};exit 0`,
  );
  check(junction.stdout.includes('J=DENY'), 'junction escaped file boundary');
  await link(join(external, 'read.txt'), join(root, 'hardlink.txt'));
  const hardlink = await execute(
    `try{[IO.File]::ReadAllText(${q(join(root, 'hardlink.txt'))})|Out-Null;'H=ALLOW'}catch{'H=DENY'};exit 0`,
  );
  // 已存在于授权目录的硬链接是同一文件对象的另一个名字，上游不会区分其外部名字。
  check(hardlink.stdout.includes('H=ALLOW'), 'documented pre-existing hardlink behavior changed');
  const createLink = await execute(
    `& ${q(join(process.env.SystemRoot, 'System32/cmd.exe'))} /d /c mklink /H ${q(join(root, 'new-hardlink.txt'))} ${q(join(external, 'read.txt'))};exit $LASTEXITCODE`,
  );
  check(createLink.exitCode !== 0, 'command created a hardlink to an unauthorized external file');
  const curl = join(process.env.SystemRoot, 'System32/curl.exe');
  for (const kind of ['approved', 'unapproved', 'direct', 'revoked']) {
    const host = kind === 'unapproved' ? 'localhost' : '127.0.0.1';
    const command = `& ${q(curl)} --fail --silent --show-error --max-time 3 ${kind === 'direct' ? "--noproxy '*' " : ''}${q('http://' + host + ':' + port)};exit $LASTEXITCODE`;
    const result = await execute(command, {
      domains: kind === 'revoked' ? [] : ['127.0.0.1:' + port],
    });
    check(
      kind === 'approved'
        ? result.exitCode === 0 && result.stdout.trim() === 'APPROVED_HTTP'
        : result.exitCode !== 0,
      'network mismatch: ' + kind + ': ' + result.stdout + result.stderr,
    );
  }
  const childStarted = join(root, 'started.txt'),
    childEscaped = join(root, 'escaped.txt');
  const encoded = Buffer.from(
    `[IO.File]::WriteAllText(${q(childStarted)},'STARTED');Start-Sleep -Seconds 3;[IO.File]::WriteAllText(${q(childEscaped)},'ESCAPED')`,
    'utf16le',
  ).toString('base64');
  const spawnChild = `Start-Process -FilePath ${q(shell.file)} -ArgumentList @('-NoProfile','-EncodedCommand',${q(encoded)}) -WindowStyle Hidden;`;
  const stopped = await execute(
    spawnChild + 'Start-Sleep -Seconds 20',
    {},
    10000,
    async (handle) => {
      for (
        let i = 0;
        i < 150 &&
        !(await access(childStarted).then(
          () => true,
          () => false,
        ));
        i++
      )
        await delay(20);
      check(
        await access(childStarted).then(
          () => true,
          () => false,
        ),
        'descendant never started',
      );
      await handle.stop();
    },
  );
  check(stopped.treeExited, 'stop did not confirm entire tree');
  await delay(3200);
  check(
    !(await access(childEscaped).then(
      () => true,
      () => false,
    )),
    'descendant escaped stop',
  );
  const timed = await execute('Start-Sleep -Seconds 20', {}, 1000);
  check(timed.reason === 'timeout', 'native deadline not observed');
  const detached = await execute(
    spawnChild +
      `while(!(Test-Path -LiteralPath ${q(childStarted)})){Start-Sleep -Milliseconds 20};exit 0`,
  );
  check(detached.treeExited, 'root exit did not clean descendants');
  await delay(3200);
  check(
    !(await access(childEscaped).then(
      () => true,
      () => false,
    )),
    'detached descendant survived root exit',
  );
  // 直接关闭受信任宿主的控制管道，模拟后台进程退出；回执应独立于父进程保存。
  const orphan = record('Start-Sleep -Seconds 20');
  const orphanPlan = join(control, orphan.executionId + '.plan.json');
  await writeFile(
    orphanPlan,
    JSON.stringify(
      await createMxcPlan(orphan, scope(), { ...mxc, environment: commandEnvironment() }),
    ),
  );
  const guardian = spawn(process.execPath, [mxc.hostPath, orphanPlan], {
    env: { ...commandEnvironment(), ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  guardian.stdout.resume();
  guardian.stderr.resume();
  const closed = once(guardian, 'close');
  let observed;
  for (let i = 0; i < 300; i++) {
    try {
      observed = JSON.parse(await readFile(join(control, orphan.executionId + '.json'), 'utf8'));
    } catch {}
    if (observed?.pid > 0) break;
    await delay(25);
  }
  check(observed?.pid > 0, 'guardian did not start command');
  guardian.stdin.end();
  await closed;
  const recovered = await driver.reconcile(orphan);
  check(
    recovered?.treeExited && recovered.cleanupVerified && recovered.pid > 0,
    'parent EOF recovery did not preserve cleanup receipt',
  );
  const unsupported = {
    ...record('echo unsupported'),
    shell: { ...shell, dialect: 'bash' as const },
  };
  await assert.rejects(driver.start(unsupported, scope()), { code: 'SANDBOX_SHELL_UNSUPPORTED' });
  check(
    !(await readdir(control)).includes(unsupported.executionId + '.plan.json'),
    'unsupported shell created execution plan',
  );
  const invalidResources = join(directory, 'invalid-resources');
  await mkdir(join(invalidResources, 'native'), { recursive: true });
  const nativeResources = join(
    mxc.resources.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked'),
    'native',
  );
  const manifest = JSON.parse(await readFile(join(nativeResources, 'manifest.json'), 'utf8'));
  await copyFile(
    join(nativeResources, 'mxc_ffi.dll'),
    join(invalidResources, 'native/mxc_ffi.dll'),
  );
  await writeFile(
    join(invalidResources, 'native/manifest.json'),
    JSON.stringify({ ...manifest, nativeSha256: '0'.repeat(64) }),
  );
  const rejected = record(`[IO.File]::WriteAllText(${q(join(root, 'must-not-run.txt'))},'BAD')`);
  const invalidDriver = createCommandProcessDriver({
    controlDirectory: control,
    mxc: { ...mxc, resources: invalidResources },
  });
  await assert.rejects(invalidDriver.start(rejected, scope()), {
    code: 'SANDBOX_RESOURCES_INVALID',
  });
  const refused = JSON.parse(await readFile(join(control, rejected.executionId + '.json'), 'utf8'));
  check(
    refused.started === false && refused.verified === true,
    'invalid native resource was not refused before command creation',
  );
  check(
    !(await access(join(root, 'must-not-run.txt')).then(
      () => true,
      () => false,
    )),
    'invalid native resource executed command',
  );
  console.log(JSON.stringify({ result: 'PASS', assertions }));
} finally {
  server.closeAllConnections();
  await new Promise((accept) => server.close(accept));
  for (const path of [directory, otherVolume]) {
    assert.ok(
      path.startsWith(join(tmpdir(), 'limea-mxc-native-')) ||
        path.startsWith(resolve('out/mxc-native-')),
    );
    await rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
