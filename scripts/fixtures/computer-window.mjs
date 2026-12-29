import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
export async function withComputerWindow(test, visual = false, inactive = false, desktop = false) {
  const dir = await mkdtemp(join(tmpdir(), 'limea-fixture-'));
  const exe = join(dir, 'LimeFixture.exe');
  const signal = AbortSignal.timeout(35000);
  try {
    execFileSync(
      join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
      [
        '/nologo',
        '/target:winexe',
        '/out:' + exe,
        resolve(
          visual ? 'scripts/fixtures/computer-canvas.cs' : 'scripts/fixtures/computer-window.cs',
        ),
      ],
      { windowsHide: true },
    );
    const child = spawn(exe, desktop ? ['desktop'] : inactive ? ['inactive'] : [], {
      cwd: dir,
      windowsHide: !visual,
    });
    const done = new Promise((resolve) => child.once('exit', resolve));
    try {
      let id;
      while (!id) {
        await delay(150, null, { signal });
        id = await readFile(join(dir, 'ready.txt'), 'utf8').catch(() => null);
      }
      await test({ dir, exe, id, signal, pid: child.pid });
    } finally {
      await writeFile(join(dir, 'close.txt'), '');
      await done;
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}
