import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access, realpath, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, join, basename } from 'node:path';
import { createHash } from 'node:crypto';
import {
  CommandError,
  type ShellDialect,
  type ShellSnapshot,
  type ShellCatalogCache,
} from '../../shared/contracts/commands.ts';
const exec = promisify(execFile);
const argsFor = (dialect: ShellDialect) =>
  dialect === 'pwsh'
    ? ['-NoLogo', '-NonInteractive', '-Command']
    : dialect === 'cmd'
      ? ['/d', '/s', '/c']
      : ['-l', '-c'];
/** 应用执行别名（含带包名子目录的别名）不是普通程序，解析和执行都会被系统拒绝。 */
export const isAppExecutionAlias = (file: string) =>
  /[\\/]Microsoft[\\/]WindowsApps[\\/]/i.test(file);
// 不存在或当前用户无权解析的候选无法用于执行，跳过它继续核实其他安装。
const unusableCandidate = new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM']);
export async function discoverShells(): Promise<ShellCatalogCache> {
  const candidates: { file: string; dialect: ShellDialect; name: string }[] = [];
  const add = (file: string | undefined, dialect: ShellDialect, name: string) => {
    if (file) candidates.push({ file, dialect, name });
  };
  const find = (name: string) =>
    (process.env['PATH'] ?? '')
      .split(delimiter)
      .filter(Boolean)
      .map((path) => join(path, name));
  if (process.platform === 'win32') {
    for (const root of [
      process.env['ProgramFiles'],
      process.env['ProgramFiles(x86)'],
      process.env['LOCALAPPDATA'] && join(process.env['LOCALAPPDATA'], 'Programs'),
    ])
      if (root) add(join(root, 'Git', 'bin', 'bash.exe'), 'bash', 'Git Bash');
    for (const file of find('bash.exe'))
      if (!file.toLowerCase().includes('windowsapps') && !file.toLowerCase().includes('system32'))
        add(file, 'bash', 'Bash');
    for (const file of [
      join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe'),
      ...find('pwsh.exe'),
    ])
      if (!isAppExecutionAlias(file)) add(file, 'pwsh', 'PowerShell 7');
    // Microsoft Store 的应用执行别名不是普通 exe；通过系统包接口取得真实安装位置。
    try {
      const windowsPowerShell = join(
        process.env['SystemRoot'] ?? 'C:\\Windows',
        'System32',
        'WindowsPowerShell',
        'v1.0',
        'powershell.exe',
      );
      const result = await exec(
        windowsPowerShell,
        [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "[Console]::OutputEncoding=New-Object Text.UTF8Encoding($false); @(Get-AppxPackage -Name Microsoft.PowerShell | ForEach-Object { Join-Path $_.InstallLocation 'pwsh.exe' }) | ConvertTo-Json -Compress",
        ],
        { windowsHide: true, timeout: 4000, maxBuffer: 32768, encoding: 'utf8' },
      );
      const paths: unknown = JSON.parse(result.stdout.trim());
      for (const file of (Array.isArray(paths) ? paths : [paths]).slice(0, 8)) {
        if (typeof file === 'string') add(file, 'pwsh', 'PowerShell 7');
      }
    } catch {
      /* 未安装商店包或系统包接口不可用时继续检查其他安装。 */
    }
    add(
      join(
        process.env['SystemRoot'] ?? 'C:\\Windows',
        'System32',
        'WindowsPowerShell',
        'v1.0',
        'powershell.exe',
      ),
      'pwsh',
      'Windows PowerShell',
    );
    add(
      join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'cmd.exe'),
      'cmd',
      'Command Prompt',
    );
  } else {
    const user = process.env['SHELL'];
    if (user && ['bash', 'zsh'].includes(basename(user)))
      add(user, basename(user) as ShellDialect, basename(user));
    for (const dialect of ['bash', 'zsh'] as const)
      for (const file of find(dialect)) add(file, dialect, dialect);
  }
  const entries: ShellCatalogCache['entries'] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    try {
      const file = await realpath(candidate.file);
      const key = process.platform === 'win32' ? file.toLowerCase() : file;
      if (seen.has(key)) continue;
      seen.add(key);
      await access(file, constants.X_OK);
      const command =
        candidate.dialect === 'pwsh'
          ? '$PSVersionTable.PSVersion.ToString()'
          : candidate.dialect === 'cmd'
            ? 'ver'
            : '--version';
      const args =
        candidate.dialect === 'pwsh'
          ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command]
          : candidate.dialect === 'cmd'
            ? ['/d', '/c', command]
            : [command];
      const result = await exec(file, args, {
        windowsHide: true,
        timeout: 4000,
        maxBuffer: 8192,
        encoding: 'utf8',
      });
      const line = result.stdout.trim().split(/\r?\n/)[0]?.slice(0, 128) ?? '';
      const version =
        candidate.dialect === 'cmd' ? (line.match(/\d+(?:\.\d+){1,3}/)?.[0] ?? '') : line;
      const installation: ShellSnapshot = {
        id: `shell-${createHash('sha256')
          .update(key + '\0' + version)
          .digest('hex')
          .slice(0, 40)}`,
        file,
        dialect: candidate.dialect,
        name: candidate.name,
        version,
        platform: process.platform,
        args: argsFor(candidate.dialect),
      };
      const info = await stat(file);
      entries.push({ shell: installation, size: info.size, modifiedAt: info.mtimeMs });
    } catch (error) {
      if (!unusableCandidate.has(String((error as NodeJS.ErrnoException).code)))
        throw new CommandError(
          'SHELL_DISCOVERY_FAILED',
          `无法完成终端检测（${basename(candidate.file)}，${String((error as NodeJS.ErrnoException).code ?? 'probe')}），请重试`,
        );
    }
  }
  return { version: 1, platform: process.platform, detectedAt: Date.now(), entries };
}
