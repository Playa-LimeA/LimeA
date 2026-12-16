import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import type { ElectronApplication } from 'playwright';
import { _electron as electron } from 'playwright';
import yazl from 'yazl';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { TEST_SCRIPT_RAW } from '../src/application/games/mystery-script/test-script.ts';

const electronPath: string = createRequire(import.meta.url)('electron');
const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');

declare const window: Window & { limea: DesktopApi };

/** 4×4 的 WebP。 */
const WEBP = Buffer.from('UklGRiQAAABXRUJQVlA4IBgAAABQAQCdASoEAAQAAUAmJaQABYwAAP6igAA=', 'base64');

function zip(files: Record<string, Buffer | string>): Promise<Buffer> {
  return new Promise((resolveZip, reject) => {
    const archive = new yazl.ZipFile();
    for (const [path, content] of Object.entries(files))
      archive.addBuffer(Buffer.isBuffer(content) ? content : Buffer.from(content), path);
    archive.end();
    const chunks: Buffer[] = [];
    archive.outputStream.on('data', (chunk: Buffer) => chunks.push(chunk));
    archive.outputStream.on('end', () => resolveZip(Buffer.concat(chunks)));
    archive.outputStream.on('error', reject);
  });
}

test(
  '剧本杀：经主进程文件框导入剧本包，图片走 limea-script 协议，18+ 提示后进入选角',
  { timeout: 120_000 },
  async () => {
    const userData = await mkdtemp(join(tmpdir(), 'limea-mystery-electron-'));
    const raw = structuredClone(TEST_SCRIPT_RAW) as Record<string, unknown> & {
      roles: { portrait?: string }[];
    };
    raw.rating = 'adult';
    raw.contentWarning = '测试内容提示';
    raw.cover = 'assets/cover.webp';
    raw.roles[0]!.portrait = 'assets/amy.webp';
    const packagePath = join(userData, 'test.limea-script');
    await writeFile(
      packagePath,
      await zip({
        'script.json': JSON.stringify(raw),
        'assets/cover.webp': WEBP,
        'assets/amy.webp': WEBP,
      }),
    );
    const environment: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env))
      if (value !== undefined) environment[key] = value;
    Object.assign(environment, {
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
      LIMEA_USER_DATA_DIR: userData,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
    });
    delete environment.ELECTRON_RUN_AS_NODE;
    delete environment.ELECTRON_RENDERER_URL;
    let application: ElectronApplication | undefined;
    try {
      application = await electron.launch({
        executablePath: electronPath,
        args: [project],
        env: environment,
      });
      const main = await application.firstWindow();
      await main.waitForFunction(
        async () => (await window.limea.getStartupState()).phase === 'shell-ready',
      );
      // 文件选择框由主进程打开：这里替换成直接返回测试包路径。
      await application.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as never;
      }, packagePath);

      const opened = application.waitForEvent('window');
      await main.locator('.workspace-root:visible .sidebar-game-center').click();
      const game = await opened;
      await game.waitForSelector('.game-tile');

      // 窗口不能自己指定导入路径。
      const rejected = await game.evaluate(async () => {
        try {
          await window.limea.gameCenterRequest({
            op: 'game',
            game: 'mystery-script',
            input: { op: 'import-script', path: 'C:/Windows/win.ini' },
          });
          return 'allowed';
        } catch (error) {
          return String((error as { code?: string }).code ?? error);
        }
      });
      assert.match(rejected, /game-invalid-request/);

      await game.locator('.game-tile[data-game-id="mystery-script"]').click();
      const play = game.locator(
        '.gc-splash-play, .gc-splash-start, button:has-text("开始"), button:has-text("Play")',
      );
      if (await play.count()) await play.first().click();
      await game.waitForSelector('.ms-library');
      await game.locator('.ms-library .ms-ghost', { hasText: /导入|Import/ }).click();
      const card = game.locator('.ms-card-open', { hasText: '测试本' });
      await card.waitFor();

      // 封面经 limea-script 协议加载成功。
      const cover = card.locator('img');
      await game.waitForFunction(
        (element) => (element as HTMLImageElement).complete,
        await cover.elementHandle(),
      );
      assert.ok(
        (await cover.evaluate((element) => (element as HTMLImageElement).naturalWidth)) > 0,
      );

      // 其他来源、非图片、越界路径和不存在的文件都被拒绝。
      const digest = ((await cover.getAttribute('src')) ?? '').split('/')[2]!;
      const status = await application.evaluate(
        async ({ session }, base) =>
          Promise.all(
            (
              [
                ['assets/cover.webp', 'https://example.com'],
                ['script.json', null],
                ['assets/%2E%2E/script.json', null],
                ['assets/missing.webp', null],
                ['assets/cover.webp', null],
              ] as const
            ).map(([path, origin]) =>
              session.defaultSession
                .fetch(`${base}/${path}`, origin ? { headers: { Origin: origin } } : {})
                .then((response) => response.status),
            ),
          ),
        `limea-script://${digest}`,
      );
      assert.deepEqual(status, [403, 403, 403, 403, 200]);

      await card.click();
      await game.locator('.ms-warning-sheet', { hasText: '测试内容提示' }).waitFor();
      await game.locator('.ms-warning-sheet .ms-primary').click();
      await game.locator('.ms-roles .ms-role').first().waitFor();
      assert.equal(await game.locator('.ms-roles .ms-role').count(), 4);
      const portrait = game.locator('.ms-roles .ms-role').first().locator('img');
      await game.waitForFunction(
        (element) => (element as HTMLImageElement).complete,
        await portrait.elementHandle(),
      );
      assert.ok(
        (await portrait.evaluate((element) => (element as HTMLImageElement).naturalWidth)) > 0,
      );
    } finally {
      await application?.close().catch(() => undefined);
      await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);
