import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  loadProjectInstructions,
  type ProjectInstructionsReadSkipReason,
} from './project-instructions.ts';
import { canonicalWorkspace } from './workspace-path.ts';

async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(join(tmpdir(), 'limea-project-instructions-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }));
  const root = join(directory, 'project');
  await fs.mkdir(root);
  const workspaceRoot = await canonicalWorkspace(root);
  const controller = new AbortController();
  const reasons: ProjectInstructionsReadSkipReason[] = [];
  return {
    directory,
    root: workspaceRoot,
    file: join(workspaceRoot, 'AGENTS.md'),
    controller,
    reasons,
    load: () =>
      loadProjectInstructions(workspaceRoot, controller.signal, (reason) => reasons.push(reason)),
  };
}

test('只读取主目录中的 AGENTS.md，保留文本和换行，缺失和空白时安静跳过', async (t) => {
  const { directory, root, file, load, reasons } = await fixture(t);
  await fs.writeFile(join(directory, 'AGENTS.md'), '父目录');
  await fs.mkdir(join(root, 'subdirectory'));
  await fs.writeFile(join(root, 'subdirectory', 'AGENTS.md'), '子目录');
  assert.equal(await load(), undefined);
  await fs.writeFile(file, '\r\n \t\r\n');
  assert.equal(await load(), undefined);
  const text = '# 项目约定\r\n\r\n保留换行与空格  \r\n';
  await fs.writeFile(file, text);
  assert.equal(await load(), text);
  assert.deepEqual(reasons, []);
});

test('按原始字节限制文件大小，上限内接受多字节文本，拒绝非法编码、空字节与目录', async (t) => {
  const { file, load, reasons } = await fixture(t);
  const limit = 16 * 1024;
  const text = '约'.repeat((limit - 1) / 3) + '\n';
  assert.equal(Buffer.byteLength(text), limit);
  await fs.writeFile(file, text);
  assert.equal(await load(), text);
  await fs.writeFile(file, text + '\n');
  assert.equal(await load(), undefined);
  await fs.writeFile(file, Buffer.from([0xc3, 0x28]));
  assert.equal(await load(), undefined);
  await fs.writeFile(file, '文本\0数据');
  assert.equal(await load(), undefined);
  await fs.unlink(file);
  await fs.mkdir(file);
  assert.equal(await load(), undefined);
  assert.deepEqual(reasons, ['too-large', 'invalid-text', 'invalid-text', 'not-regular-file']);
});

test('拒绝主目录内外的链接文件', async (t) => {
  const { directory, root, file, load, reasons } = await fixture(t);
  for (const target of [join(root, 'other.md'), join(directory, 'outside.md')]) {
    await fs.writeFile(target, '其他文件');
    try {
      await fs.symlink(target, file, 'file');
    } catch (error) {
      if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM')
        throw error;
      t.skip('当前 Windows 账户不能创建文件符号链接');
      return;
    }
    assert.equal(await load(), undefined);
    await fs.unlink(file);
  }
  assert.deepEqual(reasons, ['path-denied', 'path-denied']);
});

test('拒绝把主目录替换为指向其他目录的链接或目录联接', async (t) => {
  const { directory, root, load, reasons } = await fixture(t);
  const outside = join(directory, 'outside');
  await fs.mkdir(outside);
  await fs.writeFile(join(outside, 'AGENTS.md'), '外部文件');
  await fs.rename(root, join(directory, 'original'));
  await fs.symlink(outside, root, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(await load(), undefined);
  assert.deepEqual(reasons, ['workspace-changed']);
});

test('拒绝硬链接到项目外文件的 AGENTS.md', async (t) => {
  const { directory, file, load, reasons } = await fixture(t);
  const sibling = join(directory, 'sibling');
  const target = join(sibling, 'private.md');
  await fs.mkdir(sibling);
  await fs.writeFile(target, '项目范围之外的文本');
  await fs.link(target, file);
  assert.equal((await fs.lstat(file)).nlink, 2);
  assert.equal(await load(), undefined);
  assert.deepEqual(reasons, ['path-denied']);
});

test('发现打开前替换的文件，拒绝发送新内容', async (t) => {
  const { directory, file, load, reasons } = await fixture(t);
  await fs.writeFile(file, '原内容');
  const backup = join(directory, 'original.md');
  const originalOpen = fs.open;
  t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
    await fs.rename(file, backup);
    await fs.writeFile(file, '新内容');
    return originalOpen(...args);
  });
  assert.equal(await load(), undefined);
  assert.deepEqual(reasons, ['file-changed']);
});

test('读取期间内容发生变化时丢弃整份约定', async (t) => {
  const { file, load, reasons } = await fixture(t);
  await fs.writeFile(file, '读取前');
  const originalOpen = fs.open;
  t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
    const handle = await originalOpen(...args);
    const originalRead = handle.read.bind(handle);
    t.mock.method(handle, 'read', async (...readArgs: [Buffer, number, number, number]) => {
      const result = await originalRead(...readArgs);
      if (result.bytesRead > 0) {
        await fs.writeFile(file, '修改后');
        await fs.utimes(file, new Date(0), new Date(0));
      }
      return result;
    });
    return handle;
  });
  assert.equal(await load(), undefined);
  assert.deepEqual(reasons, ['file-changed']);
});

test('读取期间新增硬链接时丢弃整份约定', async (t) => {
  const { directory, file, load, reasons } = await fixture(t);
  await fs.writeFile(file, '原内容');
  const originalOpen = fs.open;
  t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
    const handle = await originalOpen(...args);
    const originalRead = handle.read.bind(handle);
    t.mock.method(handle, 'read', async (...readArgs: [Buffer, number, number, number]) => {
      const result = await originalRead(...readArgs);
      if (result.bytesRead > 0) await fs.link(file, join(directory, 'new-link.md'));
      return result;
    });
    return handle;
  });
  assert.equal(await load(), undefined);
  assert.deepEqual(reasons, ['path-denied']);
});

test('发现打开前替换的同名主目录，即使文件仍是同一个文件', async (t) => {
  const { directory, root, file, load, reasons } = await fixture(t);
  const originalDirectory = join(directory, 'original');
  await fs.writeFile(file, '原规则文件');
  const originalFile = await fs.lstat(file);
  const originalOpen = fs.open;
  t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
    await fs.rename(root, originalDirectory);
    await fs.mkdir(root);
    await fs.rename(join(originalDirectory, 'AGENTS.md'), file);
    return originalOpen(...args);
  });
  assert.equal(await load(), undefined);
  assert.deepEqual(reasons, ['workspace-changed']);
  const movedFile = await fs.lstat(file);
  assert.equal(movedFile.ino, originalFile.ino);
  assert.equal(movedFile.nlink, 1);
});

test('超时丢弃未完成的读取并关闭迟到的句柄', async (t) => {
  const { file, load, reasons } = await fixture(t);
  await fs.writeFile(file, '正文不得返回');
  const release = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const originalOpen = fs.open;
  t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
    await release.promise;
    const handle = await originalOpen(...args);
    const originalClose = handle.close;
    t.mock.method(handle, 'close', async () => {
      await originalClose.call(handle);
      closed.resolve();
    });
    return handle;
  });
  assert.equal(await load(), undefined);
  assert.deepEqual(reasons, ['timeout']);
  release.resolve();
  await closed.promise;
  assert.deepEqual(reasons, ['timeout']);
});

test('调用者取消时立即退出，并沿用原来的取消原因', async (t) => {
  const { file, controller, load, reasons } = await fixture(t);
  await fs.writeFile(file, '正文不得返回');
  const opened = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const originalOpen = fs.open;
  t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
    const handle = await originalOpen(...args);
    const originalClose = handle.close;
    t.mock.method(handle, 'close', async () => {
      await originalClose.call(handle);
      closed.resolve();
    });
    opened.resolve();
    await release.promise;
    return handle;
  });
  const pending = load();
  await opened.promise;
  const cancelled = new Error('user cancelled');
  controller.abort(cancelled);
  await assert.rejects(pending, (error) => error === cancelled);
  release.resolve();
  await closed.promise;
  assert.deepEqual(reasons, []);
});
