import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { toStatusGitInfo } from '../../ui/default/features/chat/status-panel/status-git-info.ts';
import { commitChanges, pushChanges } from './git-actions.ts';
import { resolveGitBinary } from './git-environment.ts';
import { readGitStatus } from './git-status.ts';

/**
 * 真仓库集成测试。
 *
 * 前面几个 test 文件测的是纯函数，测不到「git commit 提交整个索引」这类 git 语义，
 * 而 F1/F2/F3 三条缺陷恰好全在这一层。这里在临时目录里跑真 git：
 * 先建一份带基线提交的模板仓库，每个用例复制一份，互不干扰。
 * 环境里没有 git 就整组跳过。
 */

const binary = await resolveGitBinary();

function git(cwd: string, args: string[]): string {
  return execFileSync(binary as string, args, {
    cwd,
    encoding: 'utf8',
    // 关掉终端交互，否则凭据提示会让子进程挂住。
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
}

/** 基线仓库：a.txt / b.txt 各一行，multi.txt 三行，已经提交成 base。 */
function createTemplate(): string {
  const dir = mkdtempSync(join(tmpdir(), 'limea-git-template-'));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'LimeA Test']);
  // 行尾不随机器变化，断言才能写死内容。
  git(dir, ['config', 'core.autocrlf', 'false']);
  writeFileSync(join(dir, 'a.txt'), 'a1\n');
  writeFileSync(join(dir, 'b.txt'), 'b1\n');
  writeFileSync(join(dir, 'multi.txt'), 'l1\nl2\nl3\n');
  git(dir, ['add', '.']);
  git(dir, ['commit', '-q', '-m', 'base']);
  return dir;
}

const template = binary ? createTemplate() : null;

after(() => {
  if (template) rmSync(template, { recursive: true, force: true });
});

/** 没有 git 时跳过而不是失败：这条链在缺 git 的机器上本来就不该跑。 */
const withGit = binary ? test : test.skip;

function write(dir: string, name: string, content: string): void {
  writeFileSync(join(dir, name), content);
}

function committedFiles(dir: string): string[] {
  return git(dir, ['show', '--name-only', '--pretty=format:', 'HEAD'])
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .sort();
}

function committedContent(dir: string, name: string): string {
  return git(dir, ['show', `HEAD:${name}`]).replace(/\r\n/g, '\n');
}

async function withRepo(run: (dir: string) => Promise<void>): Promise<void> {
  const parent = mkdtempSync(join(tmpdir(), 'limea-git-'));
  const dir = join(parent, 'repo');
  try {
    cpSync(template as string, dir, { recursive: true });
    await run(dir);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}

withGit('F1：已暂存的文件在面板里必须标成 staged，提交会一并带走它', async () => {
  await withRepo(async (dir) => {
    write(dir, 'a.txt', 'a2\n');
    write(dir, 'b.txt', 'b2\n');
    git(dir, ['add', 'b.txt']);

    const info = toStatusGitInfo(await readGitStatus(dir));
    // 渲染侧靠这个字段把「已在暂存区」的行锁死，否则用户以为取消勾选就不提交了。
    assert.equal(info?.changedFiles.find((file) => file.path === 'b.txt')?.staged, true);

    // 清单只勾 a.txt，但索引里的 b.txt 必然跟着走——这正是 UI 要如实展示的原因。
    const result = await commitChanges({
      workspaceRoot: dir,
      message: 'only a',
      includeUnstaged: true,
      paths: ['a.txt'],
    });
    assert.equal(result.ok, true, JSON.stringify(result.error));
    assert.deepEqual(committedFiles(dir), ['a.txt', 'b.txt']);
  });
});

withGit('F2：空白名单一个都不暂存，落到 nothing-to-commit 而不是全量提交', async () => {
  await withRepo(async (dir) => {
    write(dir, 'a.txt', 'a2\n');
    write(dir, 'b.txt', 'b2\n');

    const result = await commitChanges({
      workspaceRoot: dir,
      message: 'nothing selected',
      includeUnstaged: true,
      paths: [],
    });

    assert.equal(result.ok, false);
    assert.equal(result.errorCode, 'nothing-to-commit');
    // HEAD 还是 base，工作区改动一个都没进仓库。
    assert.deepEqual(committedFiles(dir), ['a.txt', 'b.txt', 'multi.txt']);
    assert.equal(committedContent(dir, 'a.txt'), 'a1\n');
  });
});

withGit('F3：部分暂存的文件不再 add，未暂存的那部分不会被卷进提交，也不会被冲掉', async () => {
  await withRepo(async (dir) => {
    // 索引里放第一版，工作区再叠一层还没暂存的改动。
    write(dir, 'multi.txt', 'l1\nl2\nl3\nMODIFIED\n');
    git(dir, ['add', 'multi.txt']);
    write(dir, 'multi.txt', 'l1\nl2\nl3\nMODIFIED\nEXTRA\n');

    const result = await commitChanges({
      workspaceRoot: dir,
      message: 'commit staged version',
      includeUnstaged: true,
      paths: ['multi.txt'],
    });

    assert.equal(result.ok, true, JSON.stringify(result.error));
    // 提交的是索引那一版：没有 EXTRA（`git add -A` 会把它一起带走）。
    assert.equal(committedContent(dir, 'multi.txt'), 'l1\nl2\nl3\nMODIFIED\n');
    // EXTRA 还在工作区，用户的部分暂存没有被冲掉。
    assert.equal(readFileSync(join(dir, 'multi.txt'), 'utf8'), 'l1\nl2\nl3\nMODIFIED\nEXTRA\n');
  });
});

withGit('S5：清单上每个文件的增删行数等于这次提交带走的改动', async () => {
  await withRepo(async (dir) => {
    write(dir, 'multi.txt', 'l1\nl2\nl3\nSTAGED\n');
    git(dir, ['add', 'multi.txt']);
    write(dir, 'multi.txt', 'l1\nl2\nl3\nSTAGED\nEXTRA\n');

    const status = await readGitStatus(dir);
    const file = toStatusGitInfo(status)?.changedFiles.find((item) => item.path === 'multi.txt');
    const raw = status.files.find((item) => item.path === 'multi.txt');

    // 工作区相对 HEAD 是 +2，但这次提交只带走索引里的 +1。
    assert.equal(raw?.added, 2);
    assert.equal(raw?.stagedAdded, 1);
    assert.equal(file?.added, 1);
    assert.equal(file?.staged, true);
  });
});

withGit('关掉「包含未暂存的更改」时只提交索引里的内容，未暂存的留在工作区', async () => {
  await withRepo(async (dir) => {
    write(dir, 'b.txt', 'b2\n');
    git(dir, ['add', 'b.txt']);
    write(dir, 'a.txt', 'a2\n');

    const result = await commitChanges({
      workspaceRoot: dir,
      message: 'staged only',
      // 白名单里故意放了没暂存的 a.txt：这个模式下它不该被 add。
      includeUnstaged: false,
      paths: ['a.txt'],
    });

    assert.equal(result.ok, true, JSON.stringify(result.error));
    assert.deepEqual(committedFiles(dir), ['b.txt']);
    assert.equal(committedContent(dir, 'b.txt'), 'b2\n');
    assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'a2\n');
  });
});

withGit('未跟踪文件仍然要 includeUntracked 才放行，即使它在白名单里', async () => {
  await withRepo(async (dir) => {
    write(dir, '.env', 'SECRET=1\n');

    const blocked = await commitChanges({
      workspaceRoot: dir,
      message: 'try env',
      includeUnstaged: true,
      paths: ['.env'],
    });
    assert.equal(blocked.ok, false);
    // 只剩未跟踪文件时 git 的说法是 “nothing added to commit but untracked files present”，
    // 和“nothing to commit” 措辞不同，错误码必须一样。
    assert.equal(blocked.errorCode, 'nothing-to-commit');

    const allowed = await commitChanges({
      workspaceRoot: dir,
      message: 'add env',
      includeUnstaged: true,
      includeUntracked: true,
      paths: ['.env'],
    });
    assert.equal(allowed.ok, true, JSON.stringify(allowed.error));
    assert.deepEqual(committedFiles(dir), ['.env']);
  });
});

withGit('S4：远端要求认证时立刻失败，错误码是 auth-failed 而不是一直等提示', async () => {
  // 一个永远 401 的远端：git 会试图向用户要账号密码。
  const server = createServer((_request, response) => {
    response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="limea-test"' });
    response.end('auth required');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;

  try {
    await withRepo(async (dir) => {
      git(dir, ['remote', 'add', 'origin', `http://127.0.0.1:${port}/repo.git`]);
      // 本机可能配了 http 代理，localhost 走代理会得到 502，这里强制直连。
      git(dir, ['config', 'http.proxy', '']);
      // 关掉凭据助手：Windows 上默认的 GCM 会弹图形窗口等用户输入，测试就会挂住。
      git(dir, ['config', 'credential.helper', '']);
      const result = await pushChanges({ workspaceRoot: dir });
      // 没有 GIT_TERMINAL_PROMPT=0 时这里会挂着等输入，直到 120 秒超时才返回。
      assert.equal(result.ok, false);
      assert.equal(result.errorCode, 'auth-failed', result.error ?? '');
    });
  } finally {
    server.close();
  }
});
