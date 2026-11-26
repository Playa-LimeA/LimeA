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

test(
  'reads image bytes from the approved file and rejects a replaced identity',
  options,
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'limea-local-read-image-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const path = join(root, 'fixture.png');
    const data = Buffer.from([137, 80, 78, 71, 0, 255]);
    await writeFile(path, data);
    const files = createWindowsTeamReadFiles();
    const directory = await files.directory(root);
    const signal = new AbortController().signal;
    const target = await files.inspect(path, directory, signal);
    assert.deepEqual(await files.readImageBytes(target, directory, signal), data);
    await rename(path, join(root, 'previous.png'));
    await writeFile(path, data);
    await assert.rejects(files.readImageBytes(target, directory, signal), {
      code: 'read-file-changed',
    });
  },
);

test(
  'Glob lists only the approved root by handle, returning paths relative to the project',
  options,
  async (t) => {
    const sandbox = await mkdtemp(join(tmpdir(), 'limea-local-glob-'));
    t.after(() => rm(sandbox, { recursive: true, force: true }));
    const root = join(sandbox, 'project');
    const nested = join(root, 'nested');
    const neighbor = join(sandbox, 'unapproved');
    await mkdir(nested, { recursive: true });
    await mkdir(neighbor);
    await mkdir(join(nested, '.git'));
    await Promise.all([
      writeFile(join(nested, '项目.txt'), 'inside'),
      writeFile(join(nested, '.hidden.txt'), 'inside'),
      writeFile(join(nested, '.git', 'excluded.txt'), 'metadata'),
      writeFile(join(neighbor, 'outside.txt'), 'outside'),
    ]);
    await symlink(neighbor, join(nested, 'escape'), 'junction');
    const files = createWindowsTeamReadFiles();
    const grant = await files.directory(root);
    const signal = new AbortController().signal;
    const scope = await files.searchRoot(nested, grant, signal);
    const result = await files.glob({ pattern: '**/*.txt' }, scope, grant, signal);
    assert.deepEqual(result.files.sort(), ['nested/.hidden.txt', 'nested/项目.txt']);
    assert.equal(result.scanComplete, true);
    await assert.rejects(files.searchRoot(neighbor, grant, signal), { code: 'search-path-denied' });
    await assert.rejects(files.searchRoot(join(nested, 'escape'), grant, signal), {
      code: 'read-path-denied',
    });
    await rename(nested, join(root, 'old-nested'));
    await mkdir(nested);
    await assert.rejects(files.glob({ pattern: '**/*' }, scope, grant, signal), {
      code: 'workspace-changed',
    });
  },
);
