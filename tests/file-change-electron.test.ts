import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
declare const window: Window & { limea: DesktopApi };

test('真实桌面文件撤销通道：卡片空轮次、缺失轮次与未知撤销记录', { timeout: 90_000 }, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'limea-file-changes-electron-'));
  let application: ElectronApplication | undefined;
  try {
    const env: Record<string, string> = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      ),
      LIMEA_USER_DATA_DIR: profile,
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    application = await electron.launch({
      executablePath:
        process.env['LIMEA_FILE_TEST_EXECUTABLE'] ??
        (createRequire(import.meta.url)('electron') as string),
      args: process.env['LIMEA_FILE_TEST_EXECUTABLE']
        ? [`--user-data-dir=${profile}`]
        : [resolve(process.env['LIMEA_FILE_TEST_APP'] ?? '.')],
      env,
    });
    const page = await application.firstWindow();
    await page.waitForFunction(
      async () => (await window.limea.getStartupState()).phase === 'shell-ready',
    );
    // 后台进程在 shell-ready 之后才接上数据库，反复探到通路可用为止。
    let online = false;
    for (let attempt = 0; attempt < 60 && !online; attempt++) {
      online = await page.evaluate(async () => {
        try {
          await window.limea.getFileChanges({ sessionId: 'probe', runId: 'probe' });
          return true;
        } catch {
          return false;
        }
      });
      if (!online) await new Promise((resolve) => setTimeout(resolve, 500));
    }
    assert.equal(online, true, '聊天后台始终未就绪');

    const empty = await page.evaluate(() =>
      window.limea.getFileChanges({ sessionId: 'missing-session', runId: 'missing-run' }),
    );
    assert.equal(empty.total, 0);
    assert.deepEqual(empty.files, []);
    assert.equal(empty.netAdded, 0);
    assert.equal(empty.netDeleted, 0);

    const preview = await page.evaluate(() =>
      window.limea.previewFileChangesRewind({
        sessionId: 'missing-session',
        runId: 'missing-run',
      }),
    );
    assert.equal(preview.canApply, false);
    assert.equal(preview.reason, 'run_missing');
    assert.deepEqual(preview.files, []);

    const rejection = await page.evaluate(async () => {
      try {
        await window.limea.rewindFileChanges({
          sessionId: 'missing-session',
          runId: 'missing-run',
          rewindId: 'missing-rewind',
        });
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    });
    assert.match(rejection ?? '', /run_missing|run-missing/);
  } finally {
    await application?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true });
  }
});
