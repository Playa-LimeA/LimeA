import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createCommandProcessDriver } from '../../src/infrastructure/commands/process-driver.ts';
import { createShellCatalog } from '../../src/infrastructure/commands/shells.ts';
import type { CommandRecord, CommandScope } from '../../src/shared/contracts/commands.ts';

const base = await mkdtemp(join(tmpdir(), 'limea-winacl-e2e-'));
const workspaceA = join(base, 'workspace-a');
const workspaceB = join(base, 'workspace-b');
const external = join(base, 'external');
const control = join(base, 'control');
for (const dir of [workspaceA, workspaceB, external, control])
  await mkdir(dir, { recursive: true });
await writeFile(join(external, 'keep.txt'), 'KEEP');
await writeFile(join(workspaceB, 'b-secret.txt'), 'B_DATA');

const driver = createCommandProcessDriver({
  controlDirectory: control,
  windowsAcl: {
    hostPath: resolve('out/main/windows-acl-command-host.cjs'),
    ready: () => true,
  },
  windowsBackend: () => 'windows-acl',
});

const catalog = createShellCatalog({
  getCommandPreference: async () => 'auto',
} as unknown as Parameters<typeof createShellCatalog>[0]);
const { installations } = await catalog.settings();
const cmd = installations.find((i) => i.dialect === 'cmd');
const ps51 = installations.find((i) => i.dialect === 'pwsh' && i.version.startsWith('5.1'));
assert.ok(cmd && ps51, '本机必须具备 CMD 与 PowerShell 5.1');

async function runOne(
  shellEntry: NonNullable<typeof cmd>,
  command: string,
  options: {
    workspaceRoot?: string;
    writePaths?: string[];
    timeoutMs?: number | null;
    signal?: AbortSignal;
    onRunning?: (child: Awaited<ReturnType<typeof driver.start>>) => Promise<void>;
  } = {},
) {
  const { available: _a, reason: _r, ...shell } = shellEntry;
  const startedAt = Date.now();
  const root = options.workspaceRoot ?? workspaceA;
  const record = {
    executionId: randomUUID(),
    logVersion: randomUUID(),
    cwd: root,
    command,
    shell,
    pid: null,
    startedAt,
    deadlineAt: options.timeoutMs === null ? null : startedAt + (options.timeoutMs ?? 30000),
    permissionMode: 'auto' as const,
    ...driver.describe!('auto'),
  } as unknown as CommandRecord;
  const child = await driver.start(record, {
    sessionId: 's1',
    runId: 'r1',
    executionId: record.executionId,
    workspaceRoot: root,
    permissionMode: 'auto',
    signal: options.signal ?? new AbortController().signal,
    ...(options.writePaths ? { writePaths: options.writePaths } : {}),
  } as CommandScope);
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += String(chunk);
  });
  child.stderr.on('data', (chunk) => {
    stderr += String(chunk);
  });
  if (options.onRunning) await options.onRunning(child);
  const ended = await child.ended;
  const cleaned = await child.cleanup();
  return { stdout, stderr, ended, cleaned, environment: child.environment };
}

try {
  // 1. CMD：工作区内写成功 + 工作区外写与 del 删除被内核拒绝 + UTF-8 中文 + 环境帧解析。
  const r1 = await runOne(
    cmd,
    `echo HELLO_中文>"${join(workspaceA, 'ok.txt')}" & ` +
      `(echo BAD>"${join(external, 'bad.txt')}" 2>nul && echo EXT_W=ALLOW || echo EXT_W=DENY) & ` +
      `del /f /q "${join(external, 'keep.txt')}" >nul 2>&1 & ` +
      `if exist "${join(external, 'keep.txt')}" (echo EXT_D=DENY) else (echo EXT_D=ALLOW)`,
  );
  assert.equal(r1.ended.exitCode, 0, r1.stderr);
  assert.equal(r1.cleaned, true);
  assert.match(r1.stdout, /EXT_W=DENY/);
  assert.match(r1.stdout, /EXT_D=DENY/);
  assert.match(r1.environment?.account ?? '', /^windows-acl:/);
  assert.match(await readFile(join(workspaceA, 'ok.txt'), 'utf8'), /HELLO_中文/);
  assert.equal(await readFile(join(external, 'keep.txt'), 'utf8'), 'KEEP');

  // 2. 临时外部 writePaths 授权后可写；退出完整撤销后下一次无授权命令重新被拒。
  const granted = await runOne(cmd, `echo GRANTED>"${join(external, 'temp-ok.txt')}"`, {
    writePaths: [external],
  });
  assert.equal(granted.ended.exitCode, 0, granted.stderr);
  assert.equal(granted.cleaned, true);
  assert.match(await readFile(join(external, 'temp-ok.txt'), 'utf8'), /GRANTED/);

  const revoked = await runOne(
    cmd,
    `echo NO>"${join(external, 'after-revoke.txt')}" 2>nul && echo AFTER=ALLOW || echo AFTER=DENY`,
  );
  assert.equal(revoked.ended.exitCode, 0, revoked.stderr);
  assert.match(revoked.stdout, /AFTER=DENY/);

  // 3. 跨工作区隔离：先激活工作区 B（打上 Low 标签），再在工作区 A 尝试写入和删除工作区 B 内文件，均须被拒。
  const initB = await runOne(cmd, `echo B_READY`, { workspaceRoot: workspaceB });
  assert.equal(initB.ended.exitCode, 0, initB.stderr);
  const crossRes = await runOne(
    cmd,
    `(echo NO>"${join(workspaceB, 'cross.txt')}" 2>nul && echo CROSS_W=ALLOW || echo CROSS_W=DENY) & ` +
      `del /f /q "${join(workspaceB, 'b-secret.txt')}" >nul 2>&1 & ` +
      `if exist "${join(workspaceB, 'b-secret.txt')}" (echo CROSS_D=DENY) else (echo CROSS_D=ALLOW)`,
    { workspaceRoot: workspaceA },
  );
  assert.equal(crossRes.ended.exitCode, 0, crossRes.stderr);
  assert.match(crossRes.stdout, /CROSS_W=DENY/);
  assert.match(crossRes.stdout, /CROSS_D=DENY/);
  assert.equal(await readFile(join(workspaceB, 'b-secret.txt'), 'utf8'), 'B_DATA');

  // 4. 停止运行中的受限命令树，验证 Job 清理与回执确认。
  const stopRes = await runOne(cmd, `echo RUNNING & for /L %i in (1,1,1000000) do @rem`, {
    timeoutMs: null,
    async onRunning(child) {
      await new Promise<void>((resolveReady, rejectReady) => {
        const timer = setTimeout(() => rejectReady(new Error('start timeout')), 10000);
        child.stdout.on('data', (chunk) => {
          if (String(chunk).includes('RUNNING')) {
            clearTimeout(timer);
            resolveReady();
          }
        });
      });
      await child.stop();
    },
  });
  assert.equal(stopRes.ended.treeExited, true);
  assert.equal(stopRes.cleaned, true);

  // 5. 交互式桌面会话下补充验证 PowerShell 5.1（无头非交互窗口站下 user32.dll 会返回 0xC0000142）。
  const psProbe = await runOne(
    ps51,
    `try { Set-Content -LiteralPath '${join(external, 'ps-bad.txt')}' -Value 'NO' -ErrorAction Stop; 'PS_EXT=ALLOW' } catch { 'PS_EXT=DENY' }`,
  );
  const psVerified = psProbe.ended.exitCode === 0;
  if (psVerified) assert.match(psProbe.stdout, /PS_EXT=DENY/);

  console.log(JSON.stringify({ checks: 4, psVerified, result: 'PASS' }));
} finally {
  await rm(base, { recursive: true, force: true });
}
