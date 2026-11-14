import type {
  BlockedAccessOutcome,
  BlockedAccessTarget,
  ShellDialect,
} from '../../shared/contracts/commands.ts';

// PowerShell 完整错误视图带不随语言变化的错误类别与异常名；PowerShell 7 默认简洁视图只有
// .NET 异常文本，与 CMD 一样首批覆盖中文与英文。
const POWERSHELL_BLOCK =
  /\b(?:PermissionDenied|UnauthorizedAccess)|Access to the path .+ is denied|对路径.+的访问被拒绝/;
const CMD_BLOCK = /拒绝访问|Access is denied/i;
// Linux 白名单挂载下，未授权路径在沙箱里不存在，写只读挂载报只读文件系统；与普通失败共用文本，
// 因此 POSIX 方言还需按推断路径在宿主侧核对（见 blockedAccessTargets），这里只做第一道筛选。
const POSIX_DENIED = /Read-only file system|Permission denied|Operation not permitted/;
const POSIX_BLOCK = new RegExp(`No such file or directory|${POSIX_DENIED.source}`);

/** 受限命令的结果是否呈现沙箱拦截特征；只决定是否进入出卡流程，不是安全判断。 */
export function isSandboxBlock(input: {
  dialect: ShellDialect;
  exitCode: number | null;
  stderr: string;
}): boolean {
  if (input.exitCode === null || input.exitCode === 0) return false;
  if (input.dialect === 'pwsh') return POWERSHELL_BLOCK.test(input.stderr);
  if (input.dialect === 'cmd') return CMD_BLOCK.test(input.stderr);
  return POSIX_BLOCK.test(input.stderr);
}

const describe = (targets: readonly BlockedAccessTarget[]) =>
  targets.map((t) => `${t.path}（${t.mode === 'write' ? '读写' : '只读'}）`).join('、');
const DECLARE =
  '如需访问工作区外的目录，请在 access.directories 中声明具体目录后重新执行，不要换用其他方式绕开。';

/**
 * 未能推断出目录时是否仍提示“可能被拦截”。POSIX 方言里“文件不存在”多半是普通失败，
 * 只有权限类报错才提示，避免每次找不到文件都让模型去声明授权。
 */
export function hintsWhenUnresolved(dialect: ShellDialect, stderr: string): boolean {
  return (dialect !== 'bash' && dialect !== 'zsh') || POSIX_DENIED.test(stderr);
}

/** 给模型的拦截说明；取消时不追加，沿用现有取消处理。 */
export function blockedAccessNotice(
  outcome: BlockedAccessOutcome,
  options: { hintWhenUnresolved?: boolean } = {},
): string | null {
  switch (outcome.status) {
    case 'approved':
      return `命令被受限档位的沙箱拦截。用户已批准访问：${describe(outcome.approved)}，授权对本轮后续命令生效。首次运行中未被拦截的部分可能已经生效，请根据上面的输出只补做需要的部分，按需重新执行。`;
    case 'denied':
      return `命令被受限档位的沙箱拦截，用户拒绝访问：${describe(outcome.denied)}${
        outcome.approved.length ? `（已批准：${describe(outcome.approved)}）` : ''
      }。不要换用其他方式绕开。`;
    case 'none':
      if (options.hintWhenUnresolved === false) return null;
      return `命令可能被受限档位的沙箱拦截，未能从命令文本确定所需目录。${DECLARE}`;
    case 'too-many':
      return `命令被受限档位的沙箱拦截，涉及的目录超过 8 个。请拆分命令，或在 access.directories 中声明更上层的具体目录后重新执行。`;
    case 'cancelled':
      return null;
  }
}
