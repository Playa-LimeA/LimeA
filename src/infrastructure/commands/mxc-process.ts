import { spawn } from 'node:child_process';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { CommandProcess } from '../../application/ports/command-process.ts';
import type { CommandRecord, CommandScope } from '../../shared/contracts/commands.ts';
import { CommandError } from '../../shared/contracts/commands.ts';
import { createMxcPlan } from './mxc-plan.ts';
import { z } from 'zod';
import { mxcFailureSchema, mxcFailureDescription } from './mxc-failure.ts';

const receiptSchema = z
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
    diagnostic: mxcFailureSchema.optional(),
    cleanupDiagnostic: mxcFailureSchema.optional(),
    environment: z
      .object({
        path: z.string().max(32768).nullable(),
        account: z.string().max(512),
        profile: z.enum(['enabled', 'disabled', 'unknown']),
        profileObserved: z.literal('unknown'),
      })
      .strict()
      .optional(),
  })
  .strict();
export type MxcReceipt = z.infer<typeof receiptSchema>;
export async function readMxcReceipt(
  control: string,
  record: CommandRecord,
): Promise<MxcReceipt | null> {
  try {
    const value = receiptSchema.parse(
      JSON.parse(await readFile(join(control, record.executionId + '.json'), 'utf8')),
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
export async function startMxcProcess(
  record: CommandRecord,
  scope: CommandScope,
  options: {
    controlDirectory: string;
    hostPath: string;
    resources: string;
    srtHelper: string;
    environment: NodeJS.ProcessEnv;
  },
): Promise<CommandProcess> {
  const plan = await createMxcPlan(record, scope, options);
  const skillResources = plan.awaitSkillStart ? scope.skillResources : undefined;
  if (scope.signal.aborted) throw new CommandError('COMMAND_CANCELLED');
  const planPath = join(options.controlDirectory, record.executionId + '.plan.json');
  await writeFile(planPath, JSON.stringify(plan), { flag: 'wx', mode: 0o600 });
  if (skillResources && scope.signal.aborted) {
    await unlink(planPath).catch(() => {});
    throw new CommandError('COMMAND_CANCELLED');
  }
  const env = { ...options.environment, ELECTRON_RUN_AS_NODE: '1' };
  const child = spawn(process.execPath, [options.hostPath, planPath], {
    cwd: plan.cwd,
    env,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.on('error', () => {});
  const ended = Promise.withResolvers<{
    exitCode: number | null;
    treeExited: boolean;
    reason?: string;
  }>();
  let receipt: MxcReceipt | null = null;
  let finalReceipt: MxcReceipt | null = null;
  let closed = false;
  child.once('error', () => {
    closed = true;
    ended.resolve({ exitCode: null, treeExited: false });
  });
  child.once('close', () => {
    closed = true;
    void readMxcReceipt(options.controlDirectory, record).then((value) => {
      finalReceipt = value;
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
      receipt = await readMxcReceipt(options.controlDirectory, record);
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
          const stopped = await readMxcReceipt(options.controlDirectory, record);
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
          mxcFailureDescription(receipt.diagnostic),
      );
    }
    if (!receipt || receipt.pid <= 0 || receipt.startedAt <= 0 || receipt.phase === 'failed') {
      await stop();
      throw new CommandError(
        'SPAWN_UNCONFIRMED',
        '无法确认受限命令的启动或清理状态，命令不会自动重放' +
          mxcFailureDescription(receipt?.diagnostic ?? receipt?.cleanupDiagnostic),
      );
    }
    return {
      pid: receipt.pid,
      startedAt: receipt.startedAt,
      identity: `mxc:${receipt.pid}:${receipt.startedAt}:${record.logVersion}`,
      get environment() {
        // 宽松空值检查下 zod 推断会把 receipt 的可空字段标成可选，断言回端口契约类型。
        return (finalReceipt?.environment ?? receipt?.environment) as CommandRecord['environment'];
      },
      stdout: child.stdout,
      stderr: child.stderr,
      ended: ended.promise,
      stop,
      cleanup: async () =>
        (await readMxcReceipt(options.controlDirectory, record))?.verified === true,
    };
  } finally {
    scope.signal.removeEventListener('abort', abort);
  }
}
