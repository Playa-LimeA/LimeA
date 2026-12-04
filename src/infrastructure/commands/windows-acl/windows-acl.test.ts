import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSandboxSetupDriver } from '../../sandbox/setup-driver.ts';
import { createCommandProcessDriver } from '../process-driver.ts';
import {
  CommandError,
  type CommandRecord,
  type CommandScope,
} from '../../../shared/contracts/commands.ts';
import { createWindowsAclPlan, windowsAclCommandLine } from './windows-acl-plan.ts';
import { normalizeAclKeyPath, workspaceWriteSid } from './win32-acl.ts';

test(
  'setup-driver：MXC 平台不支持时回退 windows-acl，资源损坏时严禁降级',
  {
    skip: process.platform !== 'win32',
  },
  async () => {
    const fallback = createSandboxSetupDriver(
      false,
      undefined,
      'C:\\fake-mxc',
      undefined,
      undefined,
      {
        loadMxc: async () => {
          throw new CommandError('SANDBOX_PLATFORM_UNSUPPORTED');
        },
        probeWindowsAcl: () => true,
      },
    );
    assert.equal(fallback.getWindowsBackend(), null);
    assert.equal(await fallback.inspect(), 'ready');
    assert.equal(fallback.getWindowsBackend(), 'windows-acl');
    // windows-acl 模式下 recover 不调用 srt-win，应直接返回。
    await fallback.recover();

    const broken = createSandboxSetupDriver(
      false,
      undefined,
      'C:\\fake-mxc',
      undefined,
      undefined,
      {
        loadMxc: async () => {
          throw new CommandError('SANDBOX_RESOURCES_INVALID');
        },
        probeWindowsAcl: () => true,
      },
    );
    await assert.rejects(broken.inspect(), { message: 'sandbox-mxc-unavailable' });
    assert.equal(broken.getWindowsBackend(), null);

    const unsupported = createSandboxSetupDriver(
      false,
      undefined,
      'C:\\fake-mxc',
      undefined,
      undefined,
      {
        loadMxc: async () => {
          throw new CommandError('SANDBOX_PLATFORM_UNSUPPORTED');
        },
        probeWindowsAcl: () => false,
      },
    );
    await assert.rejects(unsupported.inspect(), { message: 'sandbox-platform-unsupported' });
    assert.equal(unsupported.getWindowsBackend(), null);
  },
);

test('workspaceWriteSid 对大小写和尾部反斜杠规范化保持一致', () => {
  assert.equal(normalizeAclKeyPath('C:/Work/Demo/'), 'c:\\work\\demo');
  assert.equal(normalizeAclKeyPath('C:\\'), 'c:\\');
  assert.equal(workspaceWriteSid('C:\\Work\\Demo'), workspaceWriteSid('c:/work/demo\\'));
  assert.notEqual(workspaceWriteSid('C:\\Work\\A'), workspaceWriteSid('C:\\Work\\B'));
});

test('windows-acl-plan：去重常驻覆盖路径、校验技能挂载与 CMD 不调用 whoami', async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-winacl-plan-'));
  const workspace = join(root, 'workspace');
  const sub = join(workspace, 'sub');
  const extra = join(root, 'extra');
  const control = join(root, 'control');
  const skillReserved = join(root, 'skills-reserved');
  const skillCopy = join(skillReserved, 'run-1');
  for (const dir of [workspace, sub, extra, control, skillReserved, skillCopy])
    await mkdir(dir, { recursive: true });
  try {
    const record = {
      executionId: 'exec-1',
      logVersion: 'log-1',
      cwd: workspace,
      command: 'echo hi',
      shell: {
        id: 'cmd',
        dialect: 'cmd' as const,
        file: 'C:\\Windows\\System32\\cmd.exe',
        args: ['/d', '/s', '/c'],
        name: 'Command Prompt',
        version: '10.0',
        platform: 'win32',
      },
      startedAt: 1000,
      deadlineAt: 61000,
    } as CommandRecord;
    const scope: CommandScope = {
      sessionId: 's1',
      runId: 'r1',
      executionId: 'exec-1',
      workspaceRoot: workspace,
      permissionMode: 'auto',
      signal: new AbortController().signal,
      writePaths: [sub, extra],
      skillResources: {
        reservedRoot: skillReserved,
        readRoots: [skillCopy],
        async recheck() {},
      },
    };
    const plan = await createWindowsAclPlan(record, scope, {
      controlDirectory: control,
      nonce: '0123456789abcdef0123456789abcdef',
    });
    assert.equal(plan.standingWritePaths.length, 1);
    assert.equal(plan.ephemeralWritePaths.length, 1);
    assert.ok(plan.ephemeralWritePaths[0]!.endsWith('extra'));
    assert.equal(plan.awaitSkillStart, true);

    const { commandLine } = windowsAclCommandLine(plan);
    assert.match(commandLine, /chcp 65001>nul 2>nul/);
    assert.match(commandLine, /echo %USERNAME%/);
    assert.doesNotMatch(commandLine, /whoami/i);

    await assert.rejects(
      createWindowsAclPlan(
        record,
        { ...scope, writePaths: [skillReserved] },
        {
          controlDirectory: control,
          nonce: '0123456789abcdef0123456789abcdef',
        },
      ),
      { code: 'INVALID_SCOPE' },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test(
  'process-driver：windows-acl 描述、域名提示与未就绪拒绝',
  {
    skip: process.platform !== 'win32' || process.arch !== 'x64',
  },
  () => {
    let backend: 'mxc' | 'windows-acl' | null = 'windows-acl';
    const driver = createCommandProcessDriver({
      controlDirectory: tmpdir(),
      windowsAcl: { hostPath: 'C:\\missing-host.cjs', ready: () => true },
      windowsBackend: () => backend,
    });
    assert.deepEqual(driver.describe?.('auto'), {
      policyVersion: 'windows-acl:v1',
      environment: {
        path: null,
        account: 'windows-acl:current-user',
        profile: 'enabled',
        profileObserved: 'unknown',
      },
    });
    assert.match(driver.domainAvailability?.('auto') ?? '', /无需声明 access\.domains/);
    assert.equal(driver.domainAvailability?.('full'), null);

    backend = null;
    assert.match(driver.availability?.('auto') ?? '', /尚未就绪/);
  },
);
