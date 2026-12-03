import { z } from 'zod';
import { dirname, join, relative, isAbsolute } from 'node:path';
import { realpath, stat } from 'node:fs/promises';
import type { CommandRecord, CommandScope } from '../../shared/contracts/commands.ts';
import { CommandError, shellSnapshotSchema } from '../../shared/contracts/commands.ts';
import type { MxcRequest } from '../sandbox/mxc-runtime.ts';
import { windowsCommandLine } from './windows-job.ts';
import { restrictedShellReason } from './shell-support.ts';
import { consoleLauncher } from './console-launcher.ts';
import { assertSkillResourceMounts } from './skill-resource-mounts.ts';

const path = z.string().min(1).max(4096);
export const mxcPlanSchema = z
  .object({
    executionId: z.string().min(1).max(192),
    logVersion: z.string().min(1).max(192),
    command: z.string().min(1).max(12000),
    cwd: path,
    shell: shellSnapshotSchema,
    readonlyPaths: z.array(path).max(64),
    readwritePaths: z.array(path).max(32),
    domains: z.array(z.string().max(253)).max(64),
    environment: z.record(z.string(), z.string()),
    timeoutMs: z.number().int().min(1000).max(1800000).nullable(),
    resources: path,
    srtHelper: path,
    consoleLauncher: path.optional(),
    awaitSkillStart: z.literal(true).optional(),
  })
  .strict();
export type MxcPlan = z.infer<typeof mxcPlanSchema>;
export async function createMxcPlan(
  record: CommandRecord,
  scope: CommandScope,
  options: { resources: string; srtHelper: string; environment: NodeJS.ProcessEnv },
): Promise<MxcPlan> {
  const reason = restrictedShellReason(record.shell);
  if (reason) throw new CommandError('SANDBOX_SHELL_UNSUPPORTED', reason);
  const directory = async (path: string) => {
    const value = await realpath(path);
    if (!(await stat(value)).isDirectory()) throw new CommandError('INVALID_SCOPE');
    return value;
  };
  const workspace = await directory(scope.workspaceRoot);
  const windows = process.env['SystemRoot'] ?? 'C:\\Windows';
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(options.environment))
    if (value !== undefined) environment[key] = value;
  // 运行依赖仅给只读；不使用上游便利策略中整盘只读的 PowerShell 兼容项。
  const readonlyPaths = await Promise.all(
    [
      join(windows, 'System32'),
      join(windows, 'Microsoft.NET'),
      join(windows, 'WinSxS'),
      dirname(record.shell.file),
    ].map(directory),
  );
  const launcher =
    record.shell.dialect === 'cmd'
      ? await consoleLauncher(join(options.resources, '..', 'command-native'))
      : undefined;
  if (launcher) readonlyPaths.push(dirname(launcher));
  readonlyPaths.push(...(await Promise.all((scope.readPaths ?? []).map((path) => realpath(path)))));
  const projectRoots = scope.projectRoots ?? [];
  if (projectRoots.length && projectRoots[0] !== workspace)
    throw new CommandError('INVALID_SCOPE', '主要文件夹已改变');
  for (const folder of projectRoots)
    if ((await directory(folder)) !== folder)
      throw new CommandError('INVALID_SCOPE', '项目文件夹已改变');
  const readwritePaths = [
    ...new Set([
      workspace,
      ...projectRoots,
      ...(await Promise.all((scope.writePaths ?? []).map(directory))),
    ]),
  ];
  if (readwritePaths.length > 32)
    throw new CommandError('INVALID_SCOPE', '命令的可写目录超过 Windows 沙箱上限（32 个）');
  const readonly = readonlyPaths.filter(
    (path) =>
      !readwritePaths.some((root) => {
        const child = relative(root, path);
        return child === '' || (!isAbsolute(child) && child !== '..' && !child.startsWith('..\\'));
      }),
  );
  const cwd = scope.skillResources ? await directory(record.cwd) : record.cwd;
  if (scope.skillResources)
    assertSkillResourceMounts(
      scope.skillResources,
      [
        ...readonly.map((path) => ({ source: path, target: path, mode: 'ro' as const })),
        ...readwritePaths.map((path) => ({ source: path, target: path, mode: 'rw' as const })),
      ],
      cwd,
    );
  return mxcPlanSchema.parse({
    executionId: record.executionId,
    logVersion: record.logVersion,
    command: record.command,
    cwd,
    shell: record.shell,
    readonlyPaths: [...new Set(readonly)],
    readwritePaths: [...new Set(readwritePaths)],
    domains: [...new Set(scope.domains ?? [])],
    environment,
    timeoutMs: record.deadlineAt === null ? null : record.deadlineAt - record.startedAt,
    resources: options.resources,
    srtHelper: options.srtHelper,
    ...(launcher ? { consoleLauncher: launcher } : {}),
    ...(scope.skillResources?.readRoots.length ? { awaitSkillStart: true } : {}),
  });
}
export function mxcRequest(plan: MxcPlan, proxyUrl: string, nonce?: string): MxcRequest {
  const environment = nonce
    ? `[Console]::Out.Write([char]30+'LIMEA_${nonce}:'+ [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((@{path=$env:PATH;account=[Environment]::UserName}|ConvertTo-Json -Compress)))+[char]31);`
    : '';
  const cmd = plan.shell.dialect === 'cmd';
  const command = cmd
    ? `${nonce ? `echo \x1eLIMEA_${nonce}:CMD& set PATH& whoami& echo \x1f& ` : ''}${plan.command}`
    : `[Console]::OutputEncoding=New-Object Text.UTF8Encoding($false);$OutputEncoding=[Console]::OutputEncoding;${environment}${plan.command}`;
  const line = windowsCommandLine(plan.shell.file, [...plan.shell.args, command], cmd);
  if (cmd && !plan.consoleLauncher) throw new CommandError('COMMAND_NATIVE_RESOURCES_INVALID');
  return {
    command: plan.consoleLauncher
      ? windowsCommandLine(plan.consoleLauncher, [plan.shell.file, line])
      : line,
    workingDirectory: plan.cwd,
    filesystem: {
      readonlyPaths: plan.readonlyPaths,
      readwritePaths: plan.readwritePaths,
      clearPolicyOnExit: true,
    },
    network: {
      egress: { default: 'deny' },
      ingress: { default: 'allow', hostLoopback: 'allow' },
      runtimeConfig: { networkProxy: proxyUrl },
    },
    environment: {
      ...plan.environment,
      HTTP_PROXY: proxyUrl,
      HTTPS_PROXY: proxyUrl,
      ALL_PROXY: proxyUrl,
      http_proxy: proxyUrl,
      https_proxy: proxyUrl,
      all_proxy: proxyUrl,
      NO_PROXY: '',
      no_proxy: '',
    },
    inheritDefaultEnvironment: false,
    ...(plan.timeoutMs === null ? {} : { timeoutMs: plan.timeoutMs }),
    ui: { disable: false, clipboard: 'none', allowInputInjection: false },
  };
}
