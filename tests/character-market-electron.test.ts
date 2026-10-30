import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import electronPath from 'electron';
import { _electron as electron, type ElectronApplication } from 'playwright';

test('角色商店在设置中按作品展示并安装角色', { timeout: 90_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-market-ui-'));
  const env = { ...process.env, LIMEA_USER_DATA_DIR: directory, LIMEA_DISABLE_SANDBOX_SETUP: '1' };
  delete env['ELECTRON_RUN_AS_NODE'];
  delete env['ELECTRON_RENDERER_URL'];
  let app: ElectronApplication | undefined;
  const errors: string[] = [];
  try {
    app = await electron.launch({
      executablePath: electronPath as unknown as string,
      args: [resolve('.')],
      env: Object.fromEntries(
        Object.entries(env).filter((item): item is [string, string] => item[1] !== undefined),
      ),
    });
    await app.evaluate(({ ipcMain, BrowserWindow, shell }) => {
      shell.openExternal = async (url) => {
        Reflect.set(globalThis, '__marketOpenedUrl', url);
      };
      BrowserWindow.getAllWindows()[0]!.setBounds({ width: 1280, height: 960 });
      ipcMain.removeHandler('limea:characters:market:list');
      ipcMain.removeHandler('limea:characters:market:install');
      ipcMain.handle('limea:characters:market:list', () => [
        { id: 'empty-work', name: '空作品', characters: [] },
        {
          id: 'honkai-star-rail',
          name: '崩坏：星穹铁道',
          characters: [
            {
              id: 'test.cyrene',
              name: '昔涟',
              description: '角色简介',
              sha256: 'a'.repeat(64),
              coverSha256: 'b'.repeat(64),
              installed: false,
            },
          ],
        },
      ]);
      ipcMain.removeHandler('limea:characters:market:cover');
      ipcMain.handle('limea:characters:market:cover', (_event, input) => {
        if (
          input.workId !== 'honkai-star-rail' ||
          input.characterId !== 'test.cyrene' ||
          input.sha256 !== 'b'.repeat(64)
        )
          throw new Error('wrong cover');
        return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
      });
      ipcMain.removeHandler('limea:characters:market:detail');
      let detailRequests = 0;
      ipcMain.handle('limea:characters:market:detail', (_event, input) => {
        if (detailRequests++ === 0) throw new Error('temporary network error');
        if (
          input.workId !== 'honkai-star-rail' ||
          input.characterId !== 'test.cyrene' ||
          input.sha256 !== 'a'.repeat(64)
        )
          throw new Error('wrong detail');
        return {
          name: '昔涟',
          description: '角色详情',
          version: '1.0.0',
          author: 'Playa',
          authorUrl: 'https://github.com/Playa-0v0',
          tags: [],
          worldbookEntryCount: 46,
          worldbookFileCount: 4,
          exampleFileCount: 1,
          issueNumber: 42,
          avatar: null,
          cover: null,
        };
      });
      ipcMain.removeHandler('limea:characters:market:likes');
      ipcMain.handle('limea:characters:market:likes', (_event, input) => {
        if (
          input.workId !== 'honkai-star-rail' ||
          input.characterId !== 'test.cyrene' ||
          input.sha256 !== 'a'.repeat(64)
        )
          throw new Error('wrong likes');
        return { issueNumber: 42, count: input.refresh ? 9 : 8 };
      });
      ipcMain.removeHandler('limea:characters:market:comments');
      let commentRequests = 0;
      ipcMain.handle('limea:characters:market:comments', (_event, input) => {
        if (commentRequests++ === 0) throw new Error('rate limited');
        if (
          input.workId !== 'honkai-star-rail' ||
          input.characterId !== 'test.cyrene' ||
          input.sha256 !== 'a'.repeat(64)
        )
          throw new Error('wrong comments');
        return input.page === 1
          ? {
              configured: true,
              issueNumber: 42,
              comments: [
                {
                  id: 1,
                  author: 'reader',
                  text: '喜欢昔涟 <script>bad()</script>',
                  createdAt: '2026-10-29T12:00:00Z',
                },
              ],
              hasNext: true,
            }
          : {
              configured: true,
              issueNumber: 42,
              comments: [
                { id: 2, author: null, text: '第二条评论', createdAt: '2026-10-30T12:00:00Z' },
              ],
              hasNext: false,
            };
      });
      ipcMain.handle('limea:characters:market:install', (_event, input) => {
        if (input.workId !== 'honkai-star-rail' || input.characterId !== 'test.cyrene')
          throw new Error('wrong character');
        return {};
      });
    });
    const page = await app.firstWindow();
    page.on('pageerror', (error) => errors.push(error.message));
    await page.locator('.sidebar-settings').click();
    const nav = page.locator('.settings-navigation');
    const labels = await nav.locator('button').allTextContents();
    assert(labels.indexOf('角色管理') < labels.indexOf('角色商店'));
    assert(labels.indexOf('角色商店') < labels.indexOf('偏好设置'));
    await page.getByRole('button', { name: '角色商店', exact: true }).click();
    await page.getByRole('button', { name: /崩坏：星穹铁道/ }).waitFor();
    assert.equal(await page.getByText('空作品').count(), 0);
    await page.screenshot({ path: join(directory, 'character-market-works.png') });
    await page.getByRole('button', { name: /崩坏：星穹铁道/ }).click();
    await page.locator('.character-market-avatar img').waitFor();
    await page.getByRole('button', { name: '查看详情' }).click();
    await page.getByRole('alert').getByText('角色详情加载失败，请检查网络后重试。').waitFor();
    await page.getByRole('button', { name: '重试' }).click();
    await page.getByText('角色详情').waitFor();
    assert.equal(await page.getByText('46 个条目').count(), 1);
    assert.equal(await page.getByText('1.0.0').count(), 1);
    const authorLink = page.getByRole('link', { name: '作者：Playa' });
    assert.equal(await authorLink.getAttribute('href'), 'https://github.com/Playa-0v0');
    await authorLink.click();
    let openedAuthor: unknown;
    for (let attempt = 0; attempt < 40; attempt++) {
      openedAuthor = await app.evaluate(() => Reflect.get(globalThis, '__marketOpenedUrl'));
      if (openedAuthor) break;
      await delay(25);
    }
    assert.equal(openedAuthor, 'https://github.com/Playa-0v0');
    await page.getByRole('alert').getByText('评论加载失败，请检查网络后重试。').waitFor();
    const link = page.getByRole('link', { name: '前往评论' });
    assert.equal(
      await link.getAttribute('href'),
      'https://github.com/Playa-0v0/LimeA-Characters/issues/42',
    );
    await app.evaluate(() => Reflect.set(globalThis, '__marketOpenedUrl', undefined));
    await link.click();
    let opened: unknown;
    for (let attempt = 0; attempt < 40; attempt++) {
      opened = await app.evaluate(() => Reflect.get(globalThis, '__marketOpenedUrl'));
      if (opened) break;
      await delay(25);
    }
    assert.equal(opened, 'https://github.com/Playa-0v0/LimeA-Characters/issues/42');
    const likeLink = page.getByRole('link', { name: /前往点赞/ });
    await likeLink.locator('.character-market-like-count').getByText('8').waitFor();
    assert.equal(
      await likeLink.getAttribute('href'),
      'https://github.com/Playa-0v0/LimeA-Characters/issues/42',
    );
    await likeLink.click();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await likeLink.locator('.character-market-like-count').getByText('9').waitFor();
    await page.getByRole('button', { name: '重试' }).click();
    await page.getByText('喜欢昔涟 <script>bad()</script>').waitFor();
    assert.equal(await page.locator('.character-market-comments script').count(), 0);
    assert.equal(await page.locator('.character-market-comments textarea').count(), 0);
    await page.getByRole('button', { name: '加载更多' }).click();
    await page.getByText('第二条评论').waitFor();
    await page.getByText('已注销用户').waitFor();
    await page.getByRole('button', { name: '安装', exact: true }).click();
    await page.getByText('已安装到角色管理').waitFor();
    assert.equal(
      await page.getByRole('button', { name: '已安装', exact: true }).isDisabled(),
      true,
    );
    await page.screenshot({ path: join(directory, 'character-market.png') });
    await page.getByRole('button', { name: '返回角色' }).click();
    assert.equal(
      await page.getByRole('button', { name: '已安装', exact: true }).isDisabled(),
      true,
    );
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('limea:characters:market:detail');
      ipcMain.handle('limea:characters:market:detail', () => ({
        name: '昔涟',
        description: '无关联角色',
        version: '1.0.0',
        author: null,
        authorUrl: null,
        tags: [],
        worldbookEntryCount: 0,
        worldbookFileCount: 0,
        exampleFileCount: 0,
        issueNumber: null,
        avatar: null,
        cover: null,
      }));
      ipcMain.removeHandler('limea:characters:market:comments');
      ipcMain.handle('limea:characters:market:comments', () => ({
        configured: false,
        issueNumber: null,
        comments: [],
        hasNext: false,
      }));
    });
    await page.getByRole('button', { name: '查看详情' }).click();
    await page.getByText('此角色尚未关联议题。').waitFor();
    assert.equal(await page.getByRole('link', { name: '前往评论' }).count(), 0);
    assert.equal(await page.getByRole('link', { name: /前往点赞/ }).count(), 0);
    await page.getByRole('button', { name: '返回角色' }).click();
    await page.getByRole('button', { name: '返回作品' }).click();
    assert.equal(await page.getByRole('button', { name: /崩坏：星穹铁道/ }).count(), 1);
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('limea:characters:market:list');
      ipcMain.handle('limea:characters:market:list', () => []);
    });
    await page.getByRole('button', { name: '刷新' }).click();
    await page.getByText('暂时没有可安装的角色').waitFor();
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('limea:characters:market:list');
      ipcMain.handle('limea:characters:market:list', () => {
        throw new Error('offline');
      });
    });
    await page.getByRole('button', { name: '刷新' }).click();
    await page.getByRole('alert').getByText('角色商店加载失败，请检查网络后重试。').waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await app?.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
