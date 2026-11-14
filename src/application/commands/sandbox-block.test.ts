import assert from 'node:assert/strict';
import test from 'node:test';
import { isSandboxBlock } from './sandbox-block.ts';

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

test('受限档位未支持的方言不触发', () => {
  assert.equal(
    isSandboxBlock({ dialect: 'bash', exitCode: 1, stderr: 'Permission denied' }),
    false,
  );
});
