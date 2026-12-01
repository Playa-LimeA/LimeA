import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { verifyWindowsInstaller, type VerifiedUpdate } from './windows-updater.ts';

test('revalidates the actual cached file and rejects a missing or altered installer', async (context) => {
  const dir = await mkdtemp(join(tmpdir(), 'limea-update-integrity-'));
  context.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'LimeA-Setup.exe');
  const otherPath = join(dir, 'LimeA-Other-Setup.exe');
  const contents = Buffer.from('test installer');
  const update: VerifiedUpdate = {
    schemaVersion: 1,
    source: 'github',
    channel: 'stable',
    platform: 'win32',
    arch: 'x64',
    version: '0.2.9',
    artifactUrl:
      'https://github.com/LimeA-Desktop/LimeA-Releases/releases/download/v0.2.9/LimeA-Setup.exe',
    size: contents.byteLength,
    sha512: createHash('sha512').update(contents).digest('base64'),
    releaseDate: '2026-12-01T04:45:07.000Z',
    notes: '',
  };
  await assert.rejects(verifyWindowsInstaller(path, update), { code: 'invalid-installer' });
  await writeFile(path, contents);
  await writeFile(otherPath, contents);
  await verifyWindowsInstaller(path, update);

  await writeFile(path, Buffer.from('evil installer'));
  await assert.rejects(verifyWindowsInstaller(path, update), { code: 'invalid-installer' });
  await assert.rejects(readFile(path), { code: 'ENOENT' });
  await writeFile(path, Buffer.concat([contents, Buffer.from('!')]));
  await assert.rejects(verifyWindowsInstaller(path, update), { code: 'invalid-installer' });
  await assert.rejects(readFile(path), { code: 'ENOENT' });
  assert.deepEqual(await readFile(otherPath), contents);

  await writeFile(path, contents);
  await verifyWindowsInstaller(path, update);
});
