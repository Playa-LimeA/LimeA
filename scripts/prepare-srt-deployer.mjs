import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { windowsBuildEnvironment } from './windows-build-environment.mjs';

if (process.platform === 'win32' && process.arch === 'x64') {
  const run = promisify(execFile);
  const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const source = resolve('src/infrastructure/sandbox/native/srt-deploy.cpp');
  const payload = await readFile(
    resolve('node_modules/@anthropic-ai/sandbox-runtime/vendor/srt-win/x64/srt-win.exe'),
  );
  const digest = hash(payload);
  const directory = resolve('node_modules/.cache/limea-srt-deploy');
  const output = join(directory, 'srt-deploy.exe');
  const manifest = join(directory, 'manifest.json');
  const inputHash = hash(
    Buffer.concat([await readFile(source), await readFile(new URL(import.meta.url)), payload]),
  );
  let verified = false;
  try {
    const stamp = JSON.parse(await readFile(manifest, 'utf8'));
    verified = stamp.inputHash === inputHash && stamp.outputHash === hash(await readFile(output));
  } catch {}
  if (!verified) {
    await mkdir(directory, { recursive: true });
    await Promise.all([
      writeFile(
        join(directory, 'srt-payload.h'),
        `inline constexpr wchar_t kSrtSha256[] = L"${digest}";\n`,
      ),
      writeFile(join(directory, 'srt-payload.rc'), '101 RCDATA "srt-win.payload"\n'),
      writeFile(join(directory, 'srt-win.payload'), payload),
    ]);
    const env = await windowsBuildEnvironment();
    const options = { env, cwd: directory, windowsHide: true };
    await run('rc.exe', ['/nologo', '/fo', 'srt-payload.res', 'srt-payload.rc'], options);
    await run(
      env.CC,
      [
        '/nologo',
        '/W4',
        '/WX',
        '/EHsc',
        '/std:c++17',
        '/MT',
        '/O2',
        '/I' + directory,
        '/Fe:' + output,
        '/Fo:' + join(directory, 'srt-deploy.obj'),
        source,
        'srt-payload.res',
        '/link',
        '/DEPENDENTLOADFLAG:0x800',
        '/MANIFESTUAC:level=asInvoker',
        'shell32.lib',
        'ole32.lib',
        'advapi32.lib',
        'bcrypt.lib',
        'uuid.lib',
      ],
      options,
    );
    await writeFile(
      manifest,
      JSON.stringify({ inputHash, outputHash: hash(await readFile(output)) }),
    );
  }
  console.log('Windows sandbox deployer resources verified');
}
