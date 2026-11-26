import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWindowsTeamReadFiles } from './team-read-windows.ts';

const options = { skip: process.platform !== 'win32' || process.arch !== 'x64' };

test(
  'uses the approved local directory and refuses links, alternate streams and remote paths',
  options,
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-local-read-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const root = join(directory, 'approved');
    const neighbor = join(directory, 'approved-other');
    await mkdir(root);
    await mkdir(neighbor);
    await writeFile(join(root, 'note.txt'), '第一行\n第二行\n');
    await writeFile(join(neighbor, 'note.txt'), 'outside');
    await symlink(neighbor, join(root, 'outside'), 'junction');
    const files = createWindowsTeamReadFiles();
    const grant = await files.directory(root);
    const signal = new AbortController().signal;
    const path = files.resolve('note.txt', grant);
    const target = await files.inspect(path, grant, signal);
    assert.equal(target.insideDirectory, true);
    const result = await files.read({ file_path: path, limit: 1 }, target, grant, signal);
    assert.equal(result.content, '1\t第一行');
    assert.equal(result.nextOffset, 2);
    assert.equal(
      (await files.inspect(join(neighbor, 'note.txt'), grant, signal)).insideDirectory,
      false,
    );
    await assert.rejects(files.inspect(join(root, 'outside', 'note.txt'), grant, signal), {
      code: 'read-path-denied',
    });
    for (const invalid of [
      '\\\\example.invalid\\share\\note.txt',
      'C:\\note.txt:hidden',
      '..\\note.txt',
    ])
      assert.throws(() => files.resolve(invalid, grant), { code: 'read-path-denied' });
  },
);

test('rejects an approved file or directory replaced at the same path', options, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-local-read-replaced-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = join(directory, 'role');
  await mkdir(root);
  const path = join(root, 'note.txt');
  await writeFile(path, 'first');
  const files = createWindowsTeamReadFiles();
  const grant = await files.directory(root);
  const signal = new AbortController().signal;
  const target = await files.inspect(path, grant, signal);
  await rename(path, join(root, 'old.txt'));
  await writeFile(path, 'replacement');
  await assert.rejects(files.read({ file_path: path }, target, grant, signal), {
    code: 'read-file-changed',
  });
  await rename(root, join(directory, 'old-role'));
  await mkdir(root);
  await writeFile(path, 'new directory');
  await assert.rejects(files.inspect(path, grant, signal), { code: 'workspace-changed' });
});
