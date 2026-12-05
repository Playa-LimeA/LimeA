import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { CommandProcess } from '../../../application/ports/command-process.ts';
import type { CommandRecord, CommandScope } from '../../../shared/contracts/commands.ts';
import { CommandError } from '../../../shared/contracts/commands.ts';
import { EnvironmentFrame } from '../environment-frame.ts';
import {
  createWindowsAclPlan,
  windowsAclFailureSchema,
  type WindowsAclFailure,
} from './windows-acl-plan.ts';

const windowsAclReceiptSchema = z
  .object({
    executionId: z.string().min(1).max(192),
    logVersion: z.string().min(1).max(192),
    phase: z.enum(['ready', 'running', 'finished', 'failed']),
    pid: z.number().int().nonnegative(),
    startedAt: z.number().int().nonnegative(),
    started: z.boolean().optional(),
    verified: z.boolean().optional(),
    exitCode: z.number().int().nullable().optional(),
    reason: z.string().max(128).optional(),
    code: z.string().max(128).optional(),
    diagnostic: windowsAclFailureSchema.optional(),
    cleanupDiagnostic: windowsAclFailureSchema.optional(),
  })
  .strict();

export type WindowsAclReceipt = z.infer<typeof windowsAclReceiptSchema>;

function describeFailure(value: WindowsAclFailure | undefined): string {
  return value
    ? `（阶段 ${value.stage}，类别 ${value.category}${value.operation ? `，${value.operation}` : ''}${value.nativeCode ? `，系统错误 ${value.nativeCode}` : ''}）`
    : '';
}

export async function readWindowsAclReceipt(
  controlDirectory: string,
  record: CommandRecord,
): Promise<WindowsAclReceipt | null> {
  try {
    const value = windowsAclReceiptSchema.parse(
      JSON.parse(await readFile(join(controlDirectory, `${record.executionId}.json`), 'utf8')),
    );
    if (value.executionId !== record.executionId || value.logVersion !== record.logVersion)
      return null;
    if (record.pid !== null && (value.pid !== record.pid || value.startedAt !== record.startedAt))
      return null;
    return value;
  } catch {
    return null;
  }
}

export async function startWindowsAclProcess(
  record: CommandRecord,
  scope: CommandScope,
  options: {
    controlDirectory: string;
    hostPath: string;
    environment: NodeJS.ProcessEnv;
  },
): Promise<CommandProcess> {
  const nonce = randomBytes(16).toString('hex');
  const plan = await createWindowsAclPlan(record, scope, {
    controlDirectory: options.controlDirectory,
    nonce,
  });
  const skillResources = plan.awaitSkillStart ? scope.skillResources : undefined;
  if (scope.signal.aborted) throw new CommandError('COMMAND_CANCELLED');
  const planPath = join(options.controlDirectory, `${record.executionId}.plan.json`);
  await writeFile(planPath, JSON.stringify(plan), { flag: 'wx', mode: 0o600 });
  if (skillResources && scope.signal.aborted) {
    await unlink(planPath).catch(() => {});
    throw new CommandError('COMMAND_CANCELLED');
  }

  let observedEnvironment: CommandRecord['environment'] = {
    path: null,
    account: 'windows-acl:current-user',
    profile:
      plan.shell.dialect === 'cmd' || plan.shell.args.includes('-NoProfile')
        ? 'disabled'
        : 'enabled',
    profileObserved: 'unknown',
  };

  const env = { ...options.environment, ELECTRON_RUN_AS_NODE: '1' };
  const child = spawn(process.execPath, [options.hostPath, planPath], {
    cwd: plan.cwd,
    env,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.on('error', () => {});

  const stdout = new PassThrough();
  const filter = new EnvironmentFrame(nonce, (value) => {
    observedEnvironment = {
      ...observedEnvironment,
      path: value.path,
      account: `windows-acl:${value.account}`,
    };
  });
  child.stdout.pipe(filter).pipe(stdout);
  filter.on('error', () => {
    stdout.end();
  });

  const ended = Promise.withResolvers<{
    exitCode: number | null;
    treeExited: boolean;
    reason?: string;
  }>();
  let receipt: WindowsAclReceipt | null = null;
  let closed = false;

  child.once('error', () => {
    closed = true;
    ended.resolve({ exitCode: null, treeExited: false });
  });
  child.once('close', () => {
    closed = true;
    void readWindowsAclReceipt(options.controlDirectory, record).then((value) => {
      ended.resolve({
        exitCode: value?.exitCode ?? null,
        treeExited: value?.verified === true,
        ...(value?.reason ? { reason: value.reason } : {}),
      });
    });
  });

  const stop = async () => {
    if (closed) return;
    if (!child.stdin.writableEnded) child.stdin.end('stop\n');
    if (
      !(await Promise.race([ended.promise.then(() => true), delay(10000, false, { ref: false })]))
    )
      child.kill();
  };
  const abort = () => {
    void stop();
  };
  scope.signal.addEventListener('abort', abort, { once: true });

  try {
    let released = false;
    for (let attempt = 0; attempt < 600; attempt++) {
      receipt = await readWindowsAclReceipt(options.controlDirectory, record);
      if (receipt?.phase === 'failed' || (receipt && receipt.pid > 0 && receipt.startedAt > 0))
        break;
      if (closed) break;
      if (scope.signal.aborted) abort();
      if (receipt?.phase === 'ready' && skillResources && !released) {
        try {
          await skillResources.recheck();
          if (scope.signal.aborted) throw new CommandError('COMMAND_CANCELLED');
        } catch (error) {
          await stop();
          const stopped = await readWindowsAclReceipt(options.controlDirectory, record);
          if (stopped?.phase === 'failed' && stopped.started === false && stopped.verified)
            throw error;
          throw new CommandError('SPAWN_UNCONFIRMED', '无法确认技能命令未启动或沙箱已经清理');
        }
        released = true;
        child.stdin.write('start\n');
      }
      await delay(25);
    }
    if (receipt?.phase === 'failed' && receipt.started === false && receipt.verified) {
      await stop();
      throw new CommandError(
        receipt.code ?? 'SPAWN_FAILED',
        '沙箱在创建命令前拒绝执行，请查看沙箱状态或命令行设置' +
          describeFailure(receipt.diagnostic),
      );
    }
    if (!receipt || receipt.pid <= 0 || receipt.startedAt <= 0 || receipt.phase === 'failed') {
      await stop();
      throw new CommandError(
        'SPAWN_UNCONFIRMED',
        '无法确认受限命令的启动或清理状态，命令不会自动重放' +
          describeFailure(receipt?.diagnostic ?? receipt?.cleanupDiagnostic),
      );
    }
    return {
      pid: receipt.pid,
      startedAt: receipt.startedAt,
      identity: `windows-acl:${receipt.pid}:${receipt.startedAt}:${record.logVersion}`,
      get environment() {
        return observedEnvironment;
      },
      stdout,
      stderr: child.stderr,
      ended: ended.promise,
      stop,
      cleanup: async () =>
        (await readWindowsAclReceipt(options.controlDirectory, record))?.verified === true,
    };
  } finally {
    scope.signal.removeEventListener('abort', abort);
  }
}
