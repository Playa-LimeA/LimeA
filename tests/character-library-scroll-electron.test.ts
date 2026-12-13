import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

test('角色管理在卡片列表与编辑区域都能用滚轮上下滚动', { timeout: 60_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-character-scroll-'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: directory,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const app = await electron.launch({
    executablePath: electronPath as unknown as string,
    args: [resolve('.')],
    env,
  });
  try {
    // 启动返回时主窗口可能尚未创建，先等到窗口再调整尺寸。
    const page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1000, 700));
    page.setDefaultTimeout(15_000);
    await page.waitForFunction(() => Boolean(window.limea));
    await page.evaluate(async () => {
      const ready = Promise.withResolvers<void>();
      const accept = (state: { phase: string }) => {
        if (state.phase === 'shell-ready') ready.resolve();
        if (state.phase === 'failed') ready.reject(new Error('startup failed'));
      };
      const unsubscribe = window.limea.onStartupStateChanged(accept);
      try {
        accept(await window.limea.getStartupState());
        await ready.promise;
      } finally {
        unsubscribe();
      }
    });
    await page.evaluate(async () => {
      const api = window.limea as unknown as DesktopApi;
      for (let i = 0; i < 12; i++)
        await api.characterLibrary({ type: 'create', name: `滚动角色 ${i}` });
    });
    await page.locator('.sidebar-settings').click();
    await page.getByRole('button', { name: '角色管理', exact: true }).click();
    const panel = page.locator('.settings-page.character-library-page:visible');
    await panel.getByRole('heading', { name: '角色卡', exact: true }).waitFor();
    await panel.locator('.character-tile').filter({ hasText: '滚动角色 0' }).waitFor();
    const geometry = await panel.evaluate((el) => ({
      height: el.clientHeight,
      content: el.scrollHeight,
    }));
    assert.ok(
      geometry.content > geometry.height,
      `角色页应有可滚动内容: ${JSON.stringify(geometry)}`,
    );
    const box = await panel.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 600);
    await page.waitForFunction(
      () => document.querySelector('.character-library-page')!.scrollTop > 0,
    );
    await page.mouse.wheel(0, -3000);
    await page.waitForFunction(
      () => document.querySelector('.character-library-page')!.scrollTop === 0,
    );
    await panel.locator('.character-tile').filter({ hasText: '滚动角色 0' }).click();
    await panel.locator('.character-document').waitFor();
    await panel.getByRole('tab', { name: '设定', exact: true }).click();
    await panel
      .getByRole('region', { name: '固定提示词' })
      .getByRole('button', { name: '新建文件' })
      .click();
    await panel.getByLabel('固定提示词文件名').fill('人设');
    await panel.getByRole('button', { name: '创建', exact: true }).click();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 2500);
    await page.waitForFunction(() => {
      const el = document.querySelector('.character-library-page')!;
      return el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
    });
    assert.ok(await panel.locator('.character-document-editor').isVisible());
    await page.mouse.wheel(0, -3000);
    await page.waitForFunction(
      () => document.querySelector('.character-library-page')!.scrollTop === 0,
    );
  } finally {
    await app.close().catch(() => {});
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-character-scroll-'))));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
