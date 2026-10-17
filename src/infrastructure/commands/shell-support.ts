import type { ShellSnapshot } from '../../shared/contracts/commands.ts';

export function restrictedShellReason(shell: ShellSnapshot): string | null {
  const major = Number(shell.version.split('.')[0]);
  if (shell.dialect !== 'pwsh' || !Number.isInteger(major) || major < 7)
    return 'Windows 受限命令需要常规版 PowerShell 7，请在设置→常规→集成终端Shell 中选择它；不会改用其他方言执行';
  // 商店包由 WindowsApps 下的部署目录赋予包身份，MXC 的安全环境创建接口不支持它。
  if (shell.platform === 'win32' && /[\\/]WindowsApps[\\/]/i.test(shell.file))
    return '商店版 PowerShell 不支持受限命令，请安装官方 MSI 常规版 PowerShell 7 后重新选择；完全访问仍可使用商店版';
  return null;
}
