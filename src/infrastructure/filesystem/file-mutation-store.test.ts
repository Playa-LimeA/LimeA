import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createFileMutationStore } from '../../../out/execution/infrastructure/filesystem/file-mutation-store.js';

const fixture = async (run) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-file-delete-'));
  try {
    await run({ root });
  } finally {
    assert.ok(resolve(root).startsWith(resolve(join(tmpdir(), 'limea-file-delete-'))));
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
};

const scopeFor = (root) => ({ workspaceRoot: root, signal: new AbortController().signal });
const digestOf = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const leftovers = async (root) =>
  (await readdir(root)).filter((entry) => entry.includes('.limea-'));
const rejection = (promise) =>
  promise.then(
    () => null,
    (error) => error,
  );
const eperm = () => Object.assign(new Error('EPERM'), { code: 'EPERM' });

test('删除：成功后文件消失且不留临时文件', async () =>
  fixture(async ({ root }) => {
    await writeFile(join(root, 'gone.txt'), 'body\n');
    const files = createFileMutationStore();
    const scope = scopeFor(root);
    const target = await files.resolve('gone.txt', scope);
    await files.delete(
      { path: 'gone.txt', expectedSha: digestOf('body\n'), resolvedPath: target.path },
      scope,
    );
    assert.deepEqual(await leftovers(root), []);
    const error = await rejection(readFile(join(root, 'gone.txt'), 'utf8'));
    assert.equal(error.code, 'ENOENT');
  }));

test('删除：临时文件清理失败时把原文件放回，磁盘回到撤销前', async () =>
  fixture(async ({ root }) => {
    await writeFile(join(root, 'busy.txt'), 'body\n');
    let unlinkCalls = 0;
    const files = createFileMutationStore({
      unlink: async (path) => {
        unlinkCalls += 1;
        // 第一次清理临时文件失败，回滚时的清理正常。
        if (unlinkCalls === 1 && path.includes('.limea-')) throw eperm();
        return unlink(path);
      },
    });
    const scope = scopeFor(root);
    const target = await files.resolve('busy.txt', scope);
    const error = await rejection(
      files.delete(
        { path: 'busy.txt', expectedSha: digestOf('body\n'), resolvedPath: target.path },
        scope,
      ),
    );
    assert.equal(error.code, 'external_modified');
    assert.equal(await readFile(join(root, 'busy.txt'), 'utf8'), 'body\n');
    assert.deepEqual(await leftovers(root), []);
  }));

test('删除：放不回原路径时报未知并保留临时文件', async () =>
  fixture(async ({ root }) => {
    await writeFile(join(root, 'lost.txt'), 'body\n');
    const files = createFileMutationStore({
      link: async () => {
        throw eperm();
      },
      unlink: async () => {
        throw eperm();
      },
    });
    const scope = scopeFor(root);
    const target = await files.resolve('lost.txt', scope);
    const error = await rejection(
      files.delete(
        { path: 'lost.txt', expectedSha: digestOf('body\n'), resolvedPath: target.path },
        scope,
      ),
    );
    assert.equal(error.code, 'file-delete-orphan');
    const [temporary] = await leftovers(root);
    assert.ok(temporary);
    assert.equal(error.detail, join(root, temporary));
    assert.equal(await readFile(error.detail, 'utf8'), 'body\n');
  }));

test('删除：原路径被外部重建时保留两边内容，绝不覆盖', async () =>
  fixture(async ({ root }) => {
    await writeFile(join(root, 'raced.txt'), 'body\n');
    const files = createFileMutationStore({
      link: async (_existing, target) => {
        // 模拟回滚前外部程序抢先重建了同名文件。
        await writeFile(target, 'external\n');
        throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
      },
      unlink: async () => {
        throw eperm();
      },
    });
    const scope = scopeFor(root);
    const target = await files.resolve('raced.txt', scope);
    const error = await rejection(
      files.delete(
        { path: 'raced.txt', expectedSha: digestOf('body\n'), resolvedPath: target.path },
        scope,
      ),
    );
    assert.equal(error.code, 'file-delete-orphan');
    assert.equal(await readFile(join(root, 'raced.txt'), 'utf8'), 'external\n');
    const [temporary] = await leftovers(root);
    assert.ok(temporary);
    assert.equal(await readFile(join(root, temporary), 'utf8'), 'body\n');
  }));
