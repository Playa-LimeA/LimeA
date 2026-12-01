import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import electronPath from 'electron';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

async function cleanupProfile(profile: string) {
  if (
    resolve(dirname(profile)) !== resolve(tmpdir()) ||
    !basename(profile).startsWith('limea-character-regression-')
  ) {
    throw new Error('Unexpected regression profile path');
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
}

async function launchWorkspace(t: TestContext) {
  const profile = await mkdtemp(join(tmpdir(), 'limea-character-regression-'));
  let app: ElectronApplication | undefined = undefined;
  const errors: string[] = [];
  t.after(async () => {
    try {
      await app?.close();
    } finally {
      await cleanupProfile(profile);
    }
    assert.deepEqual(errors, []);
  });
  const env = {
    ...process.env,
    LIMEA_USER_DATA_DIR: profile,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env['ELECTRON_RUN_AS_NODE'];
  delete env['ELECTRON_RENDERER_URL'];
  app = await electron.launch({
    executablePath: electronPath as unknown as string,
    args: [resolve('.')],
    env: Object.fromEntries(
      Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
    ),
  });
  const page = await app.firstWindow();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForFunction(
    async () =>
      (await (window as unknown as { limea: DesktopApi }).limea?.getStartupState())?.phase ===
      'shell-ready',
  );
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setBounds({ width: 1440, height: 1000 }),
  );
  await page.evaluate(() =>
    (window as unknown as { limea: DesktopApi }).limea.characterLibrary({
      type: 'create',
      name: '选卡回归测试角色',
    }),
  );
  await page.reload();
  await page.locator('.character-carousel').waitFor();
  await page.locator('.cy-sidebar-toggle[data-side="right"][data-collapsed="false"]').click();
  await waitSelected(page, 0);
  return { app, page };
}

async function waitSelected(page: Page, index: number) {
  await page.waitForFunction(
    (index) => {
      const card = document.querySelectorAll<HTMLElement>('.character-carousel .character-tile')[
        index
      ];
      const viewport = document.querySelector('.character-carousel-viewport');
      if (!card || !viewport) return false;
      const box = card.getBoundingClientRect(),
        frame = viewport.getBoundingClientRect();
      return (
        card.getAttribute('aria-pressed') === 'true' &&
        Math.abs(box.left + box.width / 2 - frame.left - frame.width / 2) < 1
      );
    },
    index,
    { timeout: 8_000 },
  );
}

test('拖动中缩放窗口后，自动选角仍可继续使用', { timeout: 40_000 }, async (t) => {
  const { app, page } = await launchWorkspace(t);
  const card = page.locator('.character-carousel .character-tile').first();
  const box = (await card.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x - box.width / 3, box.y + box.height / 2, { steps: 12 });
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setBounds({ width: 1080, height: 1000 }),
  );
  await page.waitForFunction(
    () =>
      document.querySelector('.character-carousel-viewport')!.getBoundingClientRect().width < 900,
  );
  await waitSelected(page, 0);
  await page.mouse.up();
  await page.getByRole('button', { name: '下一个角色', exact: true }).click();
  await waitSelected(page, 1);
});

test('窗口缩放打断吸附动画时，居中角色仍自动选中', { timeout: 40_000 }, async (t) => {
  const { app, page } = await launchWorkspace(t);
  await page.getByRole('button', { name: '下一个角色', exact: true }).click();
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setBounds({ width: 1080, height: 1000 }),
  );
  await waitSelected(page, 1);
  assert.equal(await page.locator('.character-carousel [aria-pressed="true"]').count(), 1);
});

test('停留在新会话时，午间问候随计时器自动更新', { timeout: 40_000 }, async (t) => {
  const { page } = await launchWorkspace(t);
  await page.clock.install({ time: new Date(2026, 9, 25, 11, 59) });
  await page.reload();
  await page.getByText('上午好呀，有什么想让我帮忙的吗', { exact: true }).waitFor();
  await page.clock.fastForward(60_000);
  await page.getByText('中午好呀，要不要先休息一下', { exact: true }).waitFor();
});

test('跨过午夜与清晨边界，问候无需重新聚焦窗口也会刷新', { timeout: 40_000 }, async (t) => {
  const { page } = await launchWorkspace(t);
  await page.clock.install({ time: new Date(2026, 9, 25, 23, 59) });
  await page.reload();
  await page.getByText('夜深啦，别忘了照顾好自己哦', { exact: true }).waitFor();
  await page.clock.fastForward(60_000);
  assert.equal(
    await page.locator('.conversation-greeting').textContent(),
    '夜深啦，别忘了照顾好自己哦',
  );
  await page.clock.fastForward(5 * 60 * 60_000);
  await page.getByText('早上好呀，新的一天开始啦', { exact: true }).waitFor();
});
