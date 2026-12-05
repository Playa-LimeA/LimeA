import { z } from 'zod';
import { join } from 'node:path';
import { mkdir, realpath, stat } from 'node:fs/promises';
import type { CommandRecord, CommandScope } from '../../../shared/contracts/commands.ts';
import { CommandError, shellSnapshotSchema } from '../../../shared/contracts/commands.ts';
import { isWithinGrant } from '../../../application/files/workspace-rules.ts';
import { windowsCommandLine } from '../windows-job.ts';
import { restrictedShellReason } from '../shell-support.ts';
import { assertSkillResourceMounts } from '../skill-resource-mounts.ts';

const pathSchema = z.string().min(1).max(4096);

export const windowsAclPlanSchema = z
  .object({
    executionId: z.string().min(1).max(192),
    logVersion: z.string().min(1).max(192),
    nonce: z.string().regex(/^[0-9a-f]{32}$/),
    command: z.string().min(1).max(12000),
    cwd: pathSchema,
    shell: shellSnapshotSchema,
    standingWritePaths: z.array(pathSchema).min(1).max(32),
    ephemeralWritePaths: z.array(pathSchema).max(32),
    tempRoot: pathSchema,
    lockDirectory: pathSchema,
    timeoutMs: z.number().int().min(1000).max(1800000).nullable(),
    awaitSkillStart: z.literal(true).optional(),
  })
  .strict();

export type WindowsAclPlan = z.infer<typeof windowsAclPlanSchema>;

export const windowsAclFailureSchema = z
  .object({
    stage: z.enum(['runtime', 'acl', 'token', 'job', 'spawn', 'execution', 'cleanup']),
    category: z.string().regex(/^[a-zA-Z_]{1,64}$/),
    operation: z
      .string()
      .regex(/^[a-zA-Z][a-zA-Z0-9_.]{0,127}$/)
      .optional(),
    nativeCode: z
      .string()
      .regex(/^(?:0x[0-9a-fA-F]{1,16}|-?\d{1,20})$/)
      .optional(),
  })
  .strict();

export type WindowsAclFailure = z.infer<typeof windowsAclFailureSchema>;

const overlaps = (a: string, b: string) => isWithinGrant(a, b) || isWithinGrant(b, a);

export async function createWindowsAclPlan(
  record: CommandRecord,
  scope: CommandScope,
  options: { controlDirectory: string; nonce: string },
): Promise<WindowsAclPlan> {
  const reason = restrictedShellReason(record.shell);
  if (reason) throw new CommandError('SANDBOX_SHELL_UNSUPPORTED', reason);
  const directory = async (path: string) => {
    const value = await realpath(path);
    if (!(await stat(value)).isDirectory()) throw new CommandError('INVALID_SCOPE');
    return value;
  };
  const workspace = await directory(scope.workspaceRoot);
  const projectRoots = scope.projectRoots ?? [];
  if (projectRoots.length && projectRoots[0] !== workspace)
    throw new CommandError('INVALID_SCOPE', '主要文件夹已改变');
  for (const folder of projectRoots)
    if ((await directory(folder)) !== folder)
      throw new CommandError('INVALID_SCOPE', '项目文件夹已改变');
  const standingWritePaths = [...new Set([workspace, ...projectRoots])];
  const extraWritePaths = [...new Set(await Promise.all((scope.writePaths ?? []).map(directory)))];
  // 剔除已被常驻工作区覆盖的路径，避免对工作区误走临时授权与撤销。
  const ephemeralWritePaths = extraWritePaths.filter(
    (target) => !standingWritePaths.some((root) => isWithinGrant(root, target)),
  );
  if (standingWritePaths.length + ephemeralWritePaths.length > 32)
    throw new CommandError('INVALID_SCOPE', '命令的可写目录超过 Windows 沙箱上限（32 个）');
  const rawTempRoot = join(options.controlDirectory, 'acl-temp');
  const rawLockDir = join(options.controlDirectory, 'acl-locks');
  await mkdir(rawTempRoot, { recursive: true });
  await mkdir(rawLockDir, { recursive: true });
  const tempRoot = await directory(rawTempRoot);
  const lockDirectory = await directory(rawLockDir);
  const allWritePaths = [...standingWritePaths, ...ephemeralWritePaths];
  if (allWritePaths.some((root) => overlaps(root, tempRoot)))
    throw new CommandError('INVALID_SCOPE', '沙箱私有临时目录不能与可写目录重叠');
  const cwd = scope.skillResources ? await directory(record.cwd) : record.cwd;
  if (scope.skillResources) {
    assertSkillResourceMounts(
      scope.skillResources,
      [
        ...scope.skillResources.readRoots.map((source) => ({
          source,
          target: source,
          mode: 'ro' as const,
        })),
        ...allWritePaths.map((source) => ({ source, target: source, mode: 'rw' as const })),
        { source: tempRoot, target: tempRoot, mode: 'rw' as const },
      ],
      cwd,
    );
  }
  return windowsAclPlanSchema.parse({
    executionId: record.executionId,
    logVersion: record.logVersion,
    nonce: options.nonce,
    command: record.command,
    cwd,
    shell: record.shell,
    standingWritePaths,
    ephemeralWritePaths,
    tempRoot,
    lockDirectory,
    timeoutMs: record.deadlineAt === null ? null : record.deadlineAt - record.startedAt,
    ...(scope.skillResources?.readRoots.length ? { awaitSkillStart: true } : {}),
  });
}

/** 构造受限子进程命令行：CMD 不调用 whoami 且不走 CREATE_NEW_CONSOLE 包装器。 */
export function windowsAclCommandLine(plan: WindowsAclPlan): {
  applicationName: string;
  commandLine: string;
} {
  const cmd = plan.shell.dialect === 'cmd';
  const command = cmd
    ? `chcp 65001>nul 2>nul& echo \x1eLIMEA_${plan.nonce}:CMD& set PATH& echo %USERNAME%& echo \x1f& ${plan.command}`
    : `[Console]::OutputEncoding=New-Object Text.UTF8Encoding($false);$OutputEncoding=[Console]::OutputEncoding;[Console]::Out.Write([char]30+'LIMEA_${plan.nonce}:'+[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((@{path=$env:PATH;account=[Environment]::UserName}|ConvertTo-Json -Compress)))+[char]31);${plan.command}`;
  return {
    applicationName: plan.shell.file,
    commandLine: windowsCommandLine(plan.shell.file, [...plan.shell.args, command], cmd),
  };
}
