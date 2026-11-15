import assert from 'node:assert/strict';
import test from 'node:test';
import { blockedAccessNotice, hintsWhenUnresolved, isSandboxBlock } from './sandbox-block.ts';

// 标准错误样本取自 Windows 能力原型（PR #37）在真实沙箱中的输出。
const powershellDenied = [
  "Get-Content : Access to the path 'C:\\Users\\a\\secret.txt' is denied.",
  '    + CategoryInfo          : PermissionDenied: (C:\\Users\\a\\secret.txt:String) [Get-Content], UnauthorizedAccessException',
  '    + FullyQualifiedErrorId : GetContentReaderUnauthorizedAccessError,Microsoft.PowerShell.Commands.GetContentCommand',
].join('\r\n');
const powershellMissing = [
  "Get-Content : Cannot find path 'E:\\ws\\missing.txt' because it does not exist.",
  '    + CategoryInfo          : ObjectNotFound: (E:\\ws\\missing.txt:String) [Get-Content], ItemNotFoundException',
].join('\r\n');

test('PowerShell 以错误类别识别拦截，与系统语言无关', () => {
  assert.equal(isSandboxBlock({ dialect: 'pwsh', exitCode: 1, stderr: powershellDenied }), true);
  const localized = powershellDenied
    .replace('Access to the path', '对路径')
    .replace('is denied.', '的访问被拒绝。');
  assert.equal(isSandboxBlock({ dialect: 'pwsh', exitCode: 1, stderr: localized }), true);
});

test('CMD 识别中文与英文的拒绝访问', () => {
  assert.equal(isSandboxBlock({ dialect: 'cmd', exitCode: 1, stderr: '拒绝访问。\r\n' }), true);
  assert.equal(
    isSandboxBlock({ dialect: 'cmd', exitCode: 1, stderr: 'Access is denied.\r\n' }),
    true,
  );
});

test('正常失败与成功不判为拦截', () => {
  assert.equal(isSandboxBlock({ dialect: 'pwsh', exitCode: 1, stderr: powershellMissing }), false);
  assert.equal(
    isSandboxBlock({ dialect: 'cmd', exitCode: 1, stderr: '系统找不到指定的文件。\r\n' }),
    false,
  );
  assert.equal(
    isSandboxBlock({
      dialect: 'cmd',
      exitCode: 1,
      stderr: 'The system cannot find the file specified.',
    }),
    false,
  );
  assert.equal(isSandboxBlock({ dialect: 'pwsh', exitCode: 0, stderr: powershellDenied }), false);
  assert.equal(
    isSandboxBlock({ dialect: 'pwsh', exitCode: null, stderr: powershellDenied }),
    false,
  );
});

test('受限档位按方言识别：CMD 文本不用于 PowerShell，PowerShell 文本不用于 POSIX', () => {
  // Windows 的 Git Bash 只在完全访问档位可用，命令服务对完全访问不做拦截识别。
  assert.equal(isSandboxBlock({ dialect: 'pwsh', exitCode: 1, stderr: '拒绝访问。' }), false);
  assert.equal(isSandboxBlock({ dialect: 'bash', exitCode: 1, stderr: 'PermissionDenied' }), false);
});

test('PowerShell 7 简洁错误视图只有异常文本，也识别为拦截', () => {
  // 实测 PowerShell 7.7 在 MXC 沙箱中读取工作区外文件时的标准错误。
  const concise = "Get-Content: Access to the path 'C:\\Users\\a\\secret.txt' is denied.\r\n";
  assert.equal(isSandboxBlock({ dialect: 'pwsh', exitCode: 1, stderr: concise }), true);
  const chinese = 'Get-Content: 对路径“C:\\Users\\a\\secret.txt”的访问被拒绝。\r\n';
  assert.equal(isSandboxBlock({ dialect: 'pwsh', exitCode: 1, stderr: chinese }), true);
});

test('POSIX 方言：不存在、只读文件系统与权限报错进入出卡流程，正常失败不进入', () => {
  for (const stderr of [
    'cat: /home/u/secret: No such file or directory\n',
    "touch: cannot touch '/srv/a': Read-only file system\n",
    'bash: /srv/a: Permission denied\n',
    "rm: cannot remove '/x': Operation not permitted\n",
  ])
    assert.equal(isSandboxBlock({ dialect: 'bash', exitCode: 1, stderr }), true);
  assert.equal(isSandboxBlock({ dialect: 'zsh', exitCode: 2, stderr: 'syntax error' }), false);
  assert.equal(
    isSandboxBlock({ dialect: 'bash', exitCode: 0, stderr: 'No such file or directory' }),
    false,
  );
});

test('POSIX 方言推断不出目录时，只有权限类报错才提示可能被拦截', () => {
  const none = { status: 'none', approved: [], denied: [] } as const;
  assert.equal(hintsWhenUnresolved('bash', 'cat: /x: No such file or directory'), false);
  assert.equal(
    blockedAccessNotice(none, { hintWhenUnresolved: hintsWhenUnresolved('bash', 'No such file') }),
    null,
  );
  assert.equal(hintsWhenUnresolved('bash', 'touch: /x: Read-only file system'), true);
  assert.equal(hintsWhenUnresolved('pwsh', 'anything'), true);
  assert.match(blockedAccessNotice(none)!, /access\.directories/);
});
