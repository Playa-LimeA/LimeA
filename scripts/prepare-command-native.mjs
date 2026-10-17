import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { windowsBuildEnvironment } from './windows-build-environment.mjs';

if (process.platform === 'win32') {
  if (process.arch !== 'x64')
    throw new Error('Command native helper requires validated Windows x64');
  const source = resolve('src/infrastructure/commands/native/console-launch.cpp');
  const directory = resolve('node_modules/.cache/limea-command-native/win32-x64');
  const output = join(directory, 'console-launch.exe');
  const manifestPath = join(directory, 'manifest.json');
  const hash = (buffer) => createHash('sha256').update(buffer).digest('hex');
  const sourceSha256 = hash(
    Buffer.concat([await readFile(source), await readFile(new URL(import.meta.url))]),
  );
  let verified = false;
  try {
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    verified =
      manifest.version === 1 &&
      manifest.sourceSha256 === sourceSha256 &&
      manifest.sha256 === hash(await readFile(output));
  } catch {}
  if (!verified) {
    await mkdir(directory, { recursive: true });
    const env = await windowsBuildEnvironment();
    await promisify(execFile)(
      env.CC,
      [
        '/nologo',
        '/W4',
        '/WX',
        '/EHsc',
        '/std:c++17',
        '/MT',
        '/O2',
        source,
        '/Fe:' + output,
        '/Fo:' + join(directory, 'console-launch.obj'),
      ],
      { env, windowsHide: true, cwd: directory },
    );
    await writeFile(
      manifestPath,
      JSON.stringify({ version: 1, sourceSha256, sha256: hash(await readFile(output)) }, null, 2) +
        '\n',
    );
  }
  console.log('Command native resources verified');
}
