import assert from 'node:assert/strict';
import test from 'node:test';
import { inferPaths } from './path-inference.ts';

const cwd = 'E:\\work\\project';
const environment = {
  USERPROFILE: 'C:\\Users\\a',
  APPDATA: 'C:\\Users\\a\\AppData\\Roaming',
  LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local',
};
const infer = (dialect: 'pwsh' | 'cmd', command: string) =>
  inferPaths({ command, dialect, cwd, environment }).map(({ path, mode }) => `${mode}:${path}`);

test('PowerShell：盘符、UNC、引号与参数内嵌', () => {
  assert.deepEqual(infer('pwsh', "Get-Content 'C:\\Users\\a\\x.txt'"), [
    'read:C:\\Users\\a\\x.txt',
  ]);
  assert.deepEqual(infer('pwsh', 'Get-Content "D:/data/a b.txt"'), ['read:D:\\data\\a b.txt']);
  assert.deepEqual(infer('pwsh', 'Get-ChildItem \\\\server\\share\\dir'), [
    'read:\\\\server\\share\\dir',
  ]);
  assert.deepEqual(infer('pwsh', 'Get-Content -Path:C:\\x.txt'), ['read:C:\\x.txt']);
});

test('PowerShell：环境变量、~ 与单引号字面量', () => {
  assert.deepEqual(infer('pwsh', 'Get-Content "$env:APPDATA\\tool\\cfg.json"'), [
    'read:C:\\Users\\a\\AppData\\Roaming\\tool\\cfg.json',
  ]);
  assert.deepEqual(infer('pwsh', 'Get-Content ${env:LOCALAPPDATA}\\x'), [
    'read:C:\\Users\\a\\AppData\\Local\\x',
  ]);
  assert.deepEqual(infer('pwsh', 'Get-ChildItem ~\\.config'), ['read:C:\\Users\\a\\.config']);
  assert.deepEqual(infer('pwsh', 'Get-Content $HOME\\notes.txt'), ['read:C:\\Users\\a\\notes.txt']);
  // 单引号不展开变量；未知变量整体放弃。
  assert.deepEqual(infer('pwsh', "Write-Output '$env:APPDATA\\x'"), []);
  assert.deepEqual(infer('pwsh', 'Get-Content $env:NOPE\\x'), []);
});

test('PowerShell：越出工作区的相对路径、通配符与 URL', () => {
  assert.deepEqual(infer('pwsh', 'Get-Content ..\\other\\x.txt'), ['read:E:\\work\\other\\x.txt']);
  assert.deepEqual(infer('pwsh', 'Get-Content ..\\..\\other\\x.txt'), ['read:E:\\other\\x.txt']);
  assert.deepEqual(infer('pwsh', 'Get-ChildItem C:\\logs\\*.log'), ['read:C:\\logs']);
  assert.deepEqual(infer('pwsh', 'Get-ChildItem C:\\logs\\app*\\x'), ['read:C:\\logs']);
  assert.deepEqual(infer('pwsh', 'Invoke-WebRequest https://example.com/C:/x'), []);
  assert.deepEqual(infer('pwsh', 'Get-Content .\\src\\main.ts'), []);
});

test('PowerShell：写命令、别名、重定向与复制目标', () => {
  assert.deepEqual(infer('pwsh', 'Set-Content -Path C:\\out\\a.txt -Value x'), [
    'write:C:\\out\\a.txt',
  ]);
  assert.deepEqual(infer('pwsh', 'ni C:\\out\\dir -ItemType Directory'), ['write:C:\\out\\dir']);
  assert.deepEqual(infer('pwsh', 'Get-Process > C:\\out\\p.txt'), ['write:C:\\out\\p.txt']);
  assert.deepEqual(infer('pwsh', 'Get-Process 2>C:\\out\\err.txt'), ['write:C:\\out\\err.txt']);
  assert.deepEqual(infer('pwsh', 'echo x> "C:\\t\\new.txt"'), ['read:C:\\t\\new.txt']);
  assert.deepEqual(infer('pwsh', 'echo x > "C:\\t\\new.txt"'), ['write:C:\\t\\new.txt']);
  assert.deepEqual(infer('pwsh', 'echo x 2> "C:\\t\\err.txt"'), ['write:C:\\t\\err.txt']);
  // 引号或括号之后紧贴的 > 仍是重定向（实测会写文件）。
  assert.deepEqual(infer('pwsh', 'echo "x">"C:\\t\\q.txt"'), ['write:C:\\t\\q.txt']);
  assert.deepEqual(infer('pwsh', 'echo (1)>C:\\t\\p.txt'), ['write:C:\\t\\p.txt']);
  assert.deepEqual(infer('pwsh', 'Copy-Item C:\\src\\a.txt D:\\dst\\'), [
    'read:C:\\src\\a.txt',
    'write:D:\\dst',
  ]);
  assert.deepEqual(infer('pwsh', 'Copy-Item -Destination D:\\dst C:\\src\\a.txt'), [
    'write:D:\\dst',
    'read:C:\\src\\a.txt',
  ]);
});

test('PowerShell：语句分隔、管道与反引号转义', () => {
  assert.deepEqual(infer('pwsh', 'Get-Content C:\\a.txt | Set-Content D:\\b.txt; Get-Item C:\\c'), [
    'read:C:\\a.txt',
    'write:D:\\b.txt',
    'read:C:\\c',
  ]);
  assert.deepEqual(infer('pwsh', 'Get-Content "C:\\x`"y.txt"'), ['read:C:\\x"y.txt']);
  assert.deepEqual(infer('pwsh', "& 'C:\\tools\\run.exe' --in=C:\\in.txt"), [
    'read:C:\\tools\\run.exe',
    'read:C:\\in.txt',
  ]);
});

test('PowerShell：拼接或变量间接引用的路径推断不到', () => {
  assert.deepEqual(infer('pwsh', "$p = 'C:' + '\\Users\\a\\x.txt'; Get-Content $p"), []);
  // 整段字面量赋值仍能从字面量中取到。
  assert.deepEqual(infer('pwsh', "$p = 'C:\\Users\\a\\x.txt'; Get-Content $p"), [
    'read:C:\\Users\\a\\x.txt',
  ]);
});

test('CMD：%VAR%、重定向、写命令与复制目标', () => {
  assert.deepEqual(infer('cmd', 'type "%USERPROFILE%\\x.txt"'), ['read:C:\\Users\\a\\x.txt']);
  assert.deepEqual(infer('cmd', 'type %NOPE%\\x.txt'), []);
  assert.deepEqual(infer('cmd', 'echo hi> C:\\out\\a.txt && type C:\\out\\a.txt'), [
    'write:C:\\out\\a.txt',
    'read:C:\\out\\a.txt',
  ]);
  assert.deepEqual(infer('cmd', 'echo x> "C:\\t\\new.txt"'), ['write:C:\\t\\new.txt']);
  assert.deepEqual(infer('cmd', 'del /q C:\\tmp\\x.txt'), ['write:C:\\tmp\\x.txt']);
  assert.deepEqual(infer('cmd', 'copy C:\\a.txt D:\\b.txt'), ['read:C:\\a.txt', 'write:D:\\b.txt']);
  assert.deepEqual(infer('cmd', 'dir 2>nul C:\\x'), ['read:C:\\x']);
  assert.deepEqual(infer('cmd', 'link /OUT:C:\\bin\\a.exe a.obj'), ['read:C:\\bin\\a.exe']);
  // CMD 中 ^ 为转义符，单引号不是引号。
  assert.deepEqual(infer('cmd', 'type C:\\a^&b.txt'), ['read:C:\\a&b.txt']);
});

test('bash/zsh 交给 POSIX 推断，不按 Windows 路径规则解析', () => {
  // 详细用例见 path-inference-posix.test.ts。
  assert.deepEqual(
    inferPaths({ command: 'cat /etc/passwd', dialect: 'bash', cwd: '/w', environment }).map(
      (p) => p.path,
    ),
    ['/etc/passwd'],
  );
});
