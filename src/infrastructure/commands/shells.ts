import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, join, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { restrictedShellReason } from './shell-support.ts';
import type { CommandStore } from '../../harness/ports/command-store.ts';
import {
  CommandError,
  type CommandSettings,
  type ShellDialect,
  type ShellInstallation,
  type ShellSnapshot,
} from '../../shared/contracts/commands.ts';

const exec = promisify(execFile);
const argsFor = (dialect: ShellDialect) =>
  dialect === 'pwsh'
    ? ['-NoLogo', '-NonInteractive', '-Command']
    : dialect === 'cmd'
      ? ['/d', '/s', '/c']
      : ['-l', '-c'];
export function createShellCatalog(
  store: Pick<CommandStore, 'getCommandPreference' | 'saveCommandPreference'>,
) {
  let previous: ShellInstallation[] = [];
  async function discover(): Promise<ShellInstallation[]> {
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
        add(file, 'pwsh', 'PowerShell 7');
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
    const found: ShellInstallation[] = [];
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
        const version = result.stdout.trim().split(/\r?\n/)[0]?.slice(0, 128) ?? '';
        const installation: ShellInstallation = {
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
          available: true,
        };
        const reason = restrictedShellReason(installation);
        if (reason) installation.reason = reason;
        found.push(installation);
      } catch {
        /* 不可执行的候选安装不进入可选项。 */
      }
    }
    previous = found;
    return found;
  }
  const snapshot = (value: ShellInstallation): ShellSnapshot => {
    const { available: _available, reason: _reason, ...result } = value;
    return result;
  };
  async function settings(): Promise<CommandSettings> {
    const [selected, installations] = await Promise.all([store.getCommandPreference(), discover()]);
    const item =
      selected === 'auto'
        ? installations.find((i) => i.dialect !== 'cmd')
        : installations.find((i) => i.id === selected);
    return { selected, installations, resolved: item ? snapshot(item) : null };
  }
  return {
    settings,
    async forMode(mode: 'request' | 'auto' | 'full'): Promise<ShellSnapshot> {
      const value = await settings();
      const item =
        value.selected === 'auto' && process.platform === 'win32' && mode !== 'full'
          ? value.installations.find((i) => restrictedShellReason(i) === null)
          : value.resolved;
      if (!item)
        throw new CommandError(
          'SHELL_UNAVAILABLE',
          '受限命令需要官方 MSI 常规版 PowerShell 7；商店版不受支持，请在设置中检查命令行安装',
        );
      if (process.platform === 'win32' && mode !== 'full') {
        const reason = restrictedShellReason(item);
        if (reason) throw new CommandError('SANDBOX_SHELL_UNSUPPORTED', reason);
      }
      return {
        id: item.id,
        file: item.file,
        dialect: item.dialect,
        name: item.name,
        version: item.version,
        platform: item.platform,
        args: item.args,
      };
    },
    async select(selected: string) {
      const value = await settings();
      if (selected !== 'auto' && !value.installations.some((i) => i.id === selected))
        throw new CommandError('SHELL_UNAVAILABLE', '所选命令行安装已不可用，请重新选择');
      await store.saveCommandPreference(selected);
      return settings();
    },
    async resolve(
      override?: 'auto' | 'bash' | 'pwsh' | 'cmd',
      runSnapshot?: ShellSnapshot,
    ): Promise<ShellSnapshot> {
      if (runSnapshot) {
        if (override && override !== 'auto' && override !== runSnapshot.dialect)
          throw new CommandError(
            'SHELL_SELECTION_MISMATCH',
            `本轮已选择 ${runSnapshot.name}（${runSnapshot.dialect}），不能改用 ${override}；请按所选命令行编写命令并省略 shell 参数`,
          );
        try {
          await access(runSnapshot.file, constants.X_OK);
          return runSnapshot;
        } catch {
          throw new CommandError(
            'SHELL_UNAVAILABLE',
            '本轮命令行安装已不可用，请在设置中选择后开始新运行',
          );
        }
      }
      const settingsValue = await settings();
      const item =
        override && override !== 'auto'
          ? previous.find((i) => i.dialect === override)
          : settingsValue.resolved;
      if (!item)
        throw new CommandError(
          'SHELL_UNAVAILABLE',
          '没有可用的命令行，请在设置→常规→命令行中选择可用安装',
        );
      return {
        id: item.id,
        file: item.file,
        dialect: item.dialect,
        name: item.name,
        version: item.version,
        platform: item.platform,
        args: item.args,
      };
    },
  };
}
export type ShellCatalog = ReturnType<typeof createShellCatalog>;
