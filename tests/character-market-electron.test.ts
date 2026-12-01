import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import electronPath from 'electron';
import { _electron as electron, type ElectronApplication } from 'playwright';
import { writeCharacterArchive } from '../src/infrastructure/filesystem/character-card.ts';
import type { CharacterLibraryApi } from '../src/shared/contracts/character-library';

test('角色商店展示封面、组合筛选并保留详情返回与安装状态', { timeout: 90_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-market-ui-'));
  const env = {
    ...process.env,
    LIMEA_USER_DATA_DIR: directory,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env['ELECTRON_RUN_AS_NODE'];
  delete env['ELECTRON_RENDERER_URL'];
  let app: ElectronApplication | undefined;
  const errors: string[] = [];
  try {
    app = await electron.launch({
      executablePath: electronPath as unknown as string,
      args: [resolve(process.env['LIMEA_TEST_APP_DIR'] ?? '.')],
      env: Object.fromEntries(
        Object.entries(env).filter((item): item is [string, string] => item[1] !== undefined),
      ),
    });
    const catalogRead = await app.evaluateHandle(({ ipcMain, BrowserWindow, shell }) => {
      shell.openExternal = async (url) => {
        Reflect.set(globalThis, '__marketOpenedUrl', url);
      };
      BrowserWindow.getAllWindows()[0]!.setBounds({ width: 1280, height: 960 });
      ipcMain.removeHandler('limea:characters:work:icon');
      ipcMain.handle('limea:characters:work:icon', (_event, input) => {
        if (input.workId !== 'new-community-work') throw new Error('wrong work icon');
        return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
      });
      ipcMain.removeHandler('limea:characters:market:list');
      ipcMain.removeHandler('limea:characters:market:install');
      const catalog = [
        { id: 'empty-work', name: '空作品', characters: [] },
        {
          id: 'new-community-work',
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
        {
          id: 'another-work',
          name: '另一个作品',
          characters: [
            {
              id: 'test.installed',
              name: '已收藏角色',
              description: '没有封面的角色',
              sha256: 'c'.repeat(64),
              installed: true,
            },
          ],
        },
      ];
      const pending = Promise.withResolvers<void>();
      const coverPending = Promise.withResolvers<void>();
      ipcMain.handle('limea:characters:market:list', async () => {
        await pending.promise;
        return catalog;
      });
      ipcMain.removeHandler('limea:characters:market:cover');
      ipcMain.handle('limea:characters:market:cover', async (_event, input) => {
        if (
          input.workId !== 'new-community-work' ||
          input.characterId !== 'test.cyrene' ||
          input.sha256 !== 'b'.repeat(64)
        )
          throw new Error('wrong cover');
        await coverPending.promise;
        return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
      });
      ipcMain.removeHandler('limea:characters:market:detail');
      let detailRequests = 0;
      ipcMain.handle('limea:characters:market:detail', (_event, input) => {
        if (detailRequests++ === 0) throw new Error('temporary network error');
        if (
          input.workId !== 'new-community-work' ||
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
          communitySource: 'github',
          avatar: null,
          cover: null,
        };
      });
      ipcMain.removeHandler('limea:characters:market:likes');
      ipcMain.handle('limea:characters:market:likes', (_event, input) => {
        if (
          input.workId !== 'new-community-work' ||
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
          input.workId !== 'new-community-work' ||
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
        if (input.workId !== 'new-community-work' || input.characterId !== 'test.cyrene')
          throw new Error('wrong character');
        return {};
      });
      return { release: pending.resolve, releaseCover: coverPending.resolve };
    });
    const page = await app.firstWindow();
    page.on('pageerror', (error) => errors.push(error.message));
    await page.locator('.sidebar-settings').click();
    const nav = page.locator('.settings-navigation');
    const labels = await nav.locator('button').allTextContents();
    assert(labels.indexOf('角色管理') < labels.indexOf('角色商店'));
    assert(labels.indexOf('角色商店') < labels.indexOf('偏好设置'));
    await page.getByRole('button', { name: '角色商店', exact: true }).click();
    const search = page.getByRole('searchbox', { name: '搜索角色、作品或简介' });
    const placeholders = page.locator('.character-market-skeletons .character-market-character');
    const placeholderCover = placeholders.first().locator('.character-market-avatar');
    let placeholderBounds: Awaited<ReturnType<typeof placeholderCover.boundingBox>>;
    try {
      await placeholders.first().waitFor();
      assert.equal(await placeholders.count(), 5);
      assert.equal(await search.isVisible(), true);
      assert.equal(
        await page.getByRole('button', { name: '只看已安装', exact: true }).isVisible(),
        true,
      );
      assert.equal(
        await page.getByRole('button', { name: '全部作品', exact: true }).isVisible(),
        true,
      );
      assert.equal(
        await page.getByRole('heading', { name: '全部角色', exact: true }).isVisible(),
        true,
      );
      placeholderBounds = await placeholderCover.boundingBox();
      await page.screenshot({ path: resolve('artifacts', 'character-market-loading.png') });
    } finally {
      await catalogRead.evaluate((gate) => gate.release());
    }
    await page.getByRole('button', { name: /崩坏：星穹铁道/ }).waitFor();
    assert.equal(await placeholders.count(), 0);
    const covers = page.locator('.character-market-avatar');
    const cover = covers.first();
    const coverSkeleton = cover.locator('span[data-slot="skeleton"]');
    let waitingHeight: number;
    try {
      await coverSkeleton.waitFor();
      assert.deepEqual(await cover.boundingBox(), placeholderBounds);
      waitingHeight = await cover.evaluate((element) => element.getBoundingClientRect().height);
      assert.equal(await cover.locator('svg').count(), 0);
      await covers.nth(1).locator('svg').waitFor();
      assert.equal(await covers.nth(1).locator('[data-slot="skeleton"]').count(), 0);
      await page.screenshot({ path: resolve('artifacts', 'character-market-cover-loading.png') });
    } finally {
      await catalogRead.evaluate((gate) => gate.releaseCover());
      await catalogRead.dispose();
    }
    const coverImage = cover.locator('img:not(.opacity-0)');
    await coverImage.waitFor();
    await coverSkeleton.waitFor({ state: 'hidden' });
    assert.equal(
      await cover.evaluate((element) => element.getBoundingClientRect().height),
      waitingHeight,
    );
    await coverImage.evaluate((image) => image.setAttribute('src', 'data:image/png;base64,broken'));
    await cover.locator('svg').waitFor();
    assert.equal(await coverSkeleton.count(), 0);
    await page.locator('.character-market-work-icon img').waitFor();
    assert.equal(await page.getByText('空作品').count(), 0);
    assert.equal(await page.locator('.character-market-character').count(), 2);
    await page.getByRole('button', { name: '只看已安装', exact: true }).click();
    assert.deepEqual(
      await page.locator('.character-market-card-heading strong').allTextContents(),
      ['已收藏角色'],
    );
    await search.fill('昔涟');
    await page.getByText('没有找到符合条件的角色').waitFor();
    await page.getByRole('button', { name: '清除筛选' }).click();
    assert.equal(await search.inputValue(), '');
    assert.equal(await page.locator('.character-market-character').count(), 2);
    await search.fill('角色简介');
    assert.equal(await page.locator('.character-market-character').count(), 1);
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
    await page.getByRole('alert').getByText('评论加载失败，请稍后重试。').waitFor();
    const link = page.getByRole('link', { name: '前往评论' });
    assert.equal(
      await link.getAttribute('href'),
      'https://github.com/Playa-LimeA/LimeA-Characters/issues/42',
    );
    await app.evaluate(() => Reflect.set(globalThis, '__marketOpenedUrl', undefined));
    await link.click();
    let opened: unknown;
    for (let attempt = 0; attempt < 40; attempt++) {
      opened = await app.evaluate(() => Reflect.get(globalThis, '__marketOpenedUrl'));
      if (opened) break;
      await delay(25);
    }
    assert.equal(opened, 'https://github.com/Playa-LimeA/LimeA-Characters/issues/42');
    const likeLink = page.getByRole('link', { name: /前往点赞/ });
    await likeLink.locator('.character-market-like-count').getByText('8').waitFor();
    assert.equal(
      await likeLink.getAttribute('href'),
      'https://github.com/Playa-LimeA/LimeA-Characters/issues/42',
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
    await app.evaluate(({ ipcMain }) => {
      const retryAt = Date.now() + 3000;
      Reflect.set(globalThis, '__limitedCommentRequests', 0);
      ipcMain.removeHandler('limea:characters:market:comments');
      ipcMain.handle('limea:characters:market:comments', () => {
        const requests = Number(Reflect.get(globalThis, '__limitedCommentRequests')) + 1;
        Reflect.set(globalThis, '__limitedCommentRequests', requests);
        return {
          configured: true,
          issueNumber: 42,
          hasNext: false,
          comments: [
            {
              id: 1,
              author: 'reader',
              text: requests === 1 ? '缓存中的评论' : '恢复后的评论',
              createdAt: '2026-10-29T12:00:00Z',
            },
          ],
          ...(requests === 1
            ? { problem: { kind: 'rate-limit', retryAt }, cachedAt: Date.now() - 600_000 }
            : {}),
        };
      });
      ipcMain.removeHandler('limea:characters:market:likes');
      ipcMain.handle('limea:characters:market:likes', () => ({
        issueNumber: 42,
        count: 9,
        problem: { kind: 'rate-limit', retryAt },
        cachedAt: Date.now() - 600_000,
      }));
    });
    await page.getByRole('button', { name: '返回角色' }).click();
    await page.getByRole('button', { name: '查看详情' }).click();
    await page.getByText('缓存中的评论').waitFor();
    const limitedComments = page.locator('.character-market-comments');
    assert.match(
      await limitedComments.getByRole('alert').innerText(),
      /暂时显示上次读取的内容。议题服务请求已限流/,
    );
    assert.equal(await limitedComments.getByRole('button', { name: '重试' }).isDisabled(), true);
    assert.match(
      await page.locator('.character-market-like-notice').innerText(),
      /议题服务请求已限流/,
    );
    assert.equal(await page.locator('.character-market-like-count').innerText(), '9');
    assert.equal(await limitedComments.getByText('还没有评论。').count(), 0);
    await page.waitForFunction(
      () =>
        !document.querySelector<HTMLButtonElement>('.character-market-comments-error button')
          ?.disabled,
    );
    assert.equal(await app.evaluate(() => Reflect.get(globalThis, '__limitedCommentRequests')), 1);
    await limitedComments.getByRole('button', { name: '重试' }).click();
    await page.getByText('恢复后的评论').waitFor();
    assert.equal(await limitedComments.getByRole('alert').count(), 0);
    await page.screenshot({ path: join(directory, 'character-market.png') });
    await page.getByRole('button', { name: '返回角色' }).click();
    assert.equal(await search.inputValue(), '角色简介');
    assert.equal(
      await page.getByRole('button', { name: /崩坏：星穹铁道/ }).getAttribute('aria-pressed'),
      'true',
    );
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
        communitySource: 'github',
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
    await page.getByRole('button', { name: '全部作品', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: /崩坏：星穹铁道/ }).count(), 1);
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('limea:characters:market:list');
      ipcMain.handle('limea:characters:market:list', () => {
        throw new Error('offline with existing results');
      });
    });
    await page.getByRole('button', { name: '刷新' }).click();
    await page.getByRole('alert').getByText('角色商店加载失败，请检查网络后重试。').waitFor();
    assert.equal(await page.locator('.character-market-character').count(), 1);
    assert.equal(await search.inputValue(), '角色简介');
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
    await page
      .locator('.settings-navigation:visible')
      .getByRole('button', { name: '常规', exact: true })
      .click();
    const source = page.getByRole('combobox', { name: '商店下载源', exact: true });
    await source.getByText('GitHub').waitFor();
    await source.click();
    await page.getByRole('option', { name: 'GitCode（国内）', exact: true }).click();
    await page.getByText('下载源已保存。').waitFor();
    assert.equal(
      (
        await page.evaluate(() =>
          (window.limea as unknown as CharacterLibraryApi).getCharacterMarketPreferences(),
        )
      ).source,
      'gitcode',
    );
    assert.deepEqual(errors, []);
  } finally {
    await app?.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test(
  '本地导入的未知作品保持归属，重启后从角色修订恢复并显示共享图标',
  { timeout: 90_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-work-library-'));
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: directory,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    const card = join(directory, 'new-character.limea');
    await writeFile(
      card,
      await writeCharacterArchive(
        new Map([
          [
            'character.json',
            Buffer.from(
              JSON.stringify({
                format: 'limea-character',
                formatVersion: 1,
                id: 'test.unknown-work',
                name: '作品归属测试',
                version: '1.0.0',
                extensions: { 'limea.work': { id: 'future-work', name: '未来作品' } },
              }),
            ),
          ],
        ]),
      ),
    );
    let app: ElectronApplication | undefined;
    try {
      async function launch() {
        app = await electron.launch({
          executablePath: electronPath as unknown as string,
          args: [resolve(process.env['LIMEA_TEST_APP_DIR'] ?? '.')],
          env,
        });
        await app.evaluate(({ ipcMain, dialog, BrowserWindow }, card) => {
          BrowserWindow.getAllWindows()[0]!.setBounds({ width: 1280, height: 960 });
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [card] });
          ipcMain.removeHandler('limea:characters:work:icon');
          ipcMain.handle('limea:characters:work:icon', (_event, input) => {
            assertWork(input);
            return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
          });
          function assertWork(input: { workId: string }) {
            if (input.workId !== 'future-work') throw new Error('wrong work');
          }
        }, card);
        const page = await app.firstWindow();
        await page.waitForFunction(
          async () => (await window.limea.getStartupState()).phase === 'shell-ready',
        );
        return page;
      }
      let page = await launch();
      const imported = await page.evaluate(() =>
        (window.limea as unknown as CharacterLibraryApi).importCharacterCard(),
      );
      assert.deepEqual(imported?.work, { id: 'future-work', name: '未来作品' });
      await app!.close();
      app = undefined;
      page = await launch();
      const list = await page.evaluate(() =>
        (window.limea as unknown as CharacterLibraryApi).characterLibrary({ type: 'list' }),
      );
      assert.deepEqual(list.find((item) => item.name === '作品归属测试')?.work, {
        id: 'future-work',
        name: '未来作品',
      });
      await page.locator('.sidebar-settings').click();
      await page
        .locator('.settings-navigation:visible')
        .getByRole('button', { name: '角色管理', exact: true })
        .click();
      const tile = page.locator('.character-tile').filter({ hasText: '作品归属测试' });
      await tile.getByText('未来作品').waitFor();
      await tile.locator('.character-tile-work img').waitFor();
      await mkdir(resolve('artifacts'), { recursive: true });
      await page.screenshot({ path: resolve('artifacts/character-work-library.png') });
    } finally {
      await app?.close();
      assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-work-library-'))));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);
