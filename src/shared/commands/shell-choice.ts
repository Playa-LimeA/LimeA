import type { ShellSnapshot } from '../contracts/commands.ts';

export function shellPriority(shell: ShellSnapshot): number {
  if (shell.dialect === 'bash') return 0;
  if (shell.dialect === 'pwsh' && Number.parseInt(shell.version, 10) >= 7) return 1;
  if (shell.dialect === 'cmd') return 2;
  if (shell.dialect === 'pwsh') return 3;
  return 4;
}

export function shellLabel(shell: ShellSnapshot): string {
  if (shell.dialect === 'pwsh')
    return Number.parseInt(shell.version, 10) >= 7 ? 'PowerShell 7' : 'PowerShell 5.1';
  return { bash: 'Bash', cmd: 'CMD', zsh: 'Zsh' }[shell.dialect];
}
