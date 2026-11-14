import type { ShellSnapshot } from '../../shared/contracts/commands.ts';

export function restrictedShellReason(shell: ShellSnapshot): string | null {
  if (shell.dialect === 'bash')
    return 'Git Bash 仅在完全访问模式下可用；受限模式自动回退到 PowerShell 7、CMD 或 PowerShell 5.1';
  if (shell.dialect === 'cmd') return null;
  const major = Number(shell.version.split('.')[0]);
  if (
    shell.dialect !== 'pwsh' ||
    !Number.isInteger(major) ||
    (major < 7 && !shell.version.startsWith('5.1'))
  )
    return '此解释器尚未通过 Windows 受限命令验收，请在设置→常规→集成终端Shell 中选择受支持的安装';
  // 商店包由 WindowsApps 下的部署目录赋予包身份，MXC 的安全环境创建接口不支持它。
  if (shell.platform === 'win32' && /[\\/]WindowsApps[\\/]/i.test(shell.file))
    return '商店版 PowerShell 不支持受限命令，请安装官方 MSI 版或解压 zip 版 PowerShell 7 并加入 PATH 后重新选择；完全访问仍可使用商店版';
  return null;
}
