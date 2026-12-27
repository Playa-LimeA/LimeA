import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import electronPath from 'electron';
import { _electron as electron, type ElectronApplication } from 'playwright';
import sharp from 'sharp';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

async function cleanupProfile(profile: string) {
  if (
    resolve(dirname(profile)) !== resolve(tmpdir()) ||
    !basename(profile).startsWith('limea-carousel-ui-')
  ) {
    throw new Error('Unexpected test profile path');
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
}

test(
  '角色选卡：吸附自动选择、拖动途中保持选择、昵称、键盘与窄布局',
  { timeout: 60_000 },
  async () => {
    const profile = await mkdtemp(join(tmpdir(), 'limea-carousel-ui-'));
    const env = {
      ...process.env,
      LIMEA_USER_DATA_DIR: profile,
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
        args: [resolve('.')],
        env: Object.fromEntries(
          Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined),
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
      await page.locator('.character-carousel').waitFor();
      for (const [hour, message] of [
        [4, '夜深啦，别忘了照顾好自己哦'],
        [5, '早上好呀，新的一天开始啦'],
        [9, '上午好呀，有什么想让我帮忙的吗'],
        [11, '上午好呀，有什么想让我帮忙的吗'],
        [12, '中午好呀，要不要先休息一下'],
        [14, '下午好呀，接下来交给我吧'],
        [17, '下午好呀，接下来交给我吧'],
        [18, '晚上好呀，今天辛苦啦'],
        [23, '夜深啦，别忘了照顾好自己哦'],
      ] as const) {
        await page.clock.setFixedTime(new Date(2026, 9, 25, hour));
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await page.waitForFunction(
          (text) => document.querySelector('.conversation-greeting')?.textContent === text,
          message,
        );
      }
      await page.clock.setFixedTime(new Date(2026, 9, 25, 19));
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      async function saveNickname(nickname: string) {
        await page.locator('.sidebar-profile').click();
        await page.getByRole('menuitem', { name: '我的信息', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: '我的信息', exact: true });
        await dialog.getByLabel('昵称', { exact: true }).fill(nickname);
        await dialog.getByRole('button', { name: '保存', exact: true }).click();
        await dialog.waitFor({ state: 'hidden' });
      }
      await saveNickname('Playa');
      assert.equal(
        await page.locator('.conversation-greeting').textContent(),
        '晚上好呀  Playa  今天辛苦啦',
      );
      const longNickname = '昵称<svg> & ' + '很长的昵称'.repeat(7);
      await saveNickname(longNickname);
      const nicknameLabel = page.locator('.conversation-greeting-nickname');
      assert.equal(await nicknameLabel.textContent(), longNickname);
      assert.equal(await nicknameLabel.getAttribute('title'), longNickname);
      assert.equal(
        await page.locator('.conversation-greeting svg, .conversation-greeting img').count(),
        0,
      );
      assert.ok(
        await nicknameLabel.evaluate((el) => el.scrollWidth > el.clientWidth),
        'long names must be visually truncated',
      );
      await saveNickname('');
      assert.equal(await nicknameLabel.count(), 0);
      assert.equal(
        await page.locator('.conversation-greeting').textContent(),
        '晚上好呀，今天辛苦啦',
      );
      await saveNickname('Playa');
      await page.clock.setFixedTime(new Date());
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      const greetingBetween = await page.locator('.conversation-greeting').evaluate((greeting) => {
        const carousel = document.querySelector('.character-carousel')!.getBoundingClientRect();
        const composer = document.querySelector('.cy-composer-shell')!.getBoundingClientRect();
        const box = greeting.getBoundingClientRect();
        return box.top >= carousel.bottom && box.bottom <= composer.top;
      });
      assert.ok(greetingBetween, 'time greeting must sit between the selector and composer');
      assert.equal(
        await page.locator('.character-carousel-slide').count(),
        1,
        'few characters must not be cloned to fill the track',
      );

      const image = join(profile, 'cover.png');
      await writeFile(
        image,
        await sharp({ create: { width: 450, height: 600, channels: 3, background: '#5b7164' } })
          .png()
          .toBuffer(),
      );
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
      }, image);
      await page.evaluate(async () => {
        const api = (window as unknown as { limea: DesktopApi }).limea;
        for (let i = 1; i <= 7; i++) {
          const card = await api.characterLibrary({ type: 'create', name: `选卡测试 ${i}` });
          const saved = await api.characterLibrary({
            type: 'save',
            characterId: card.characterId,
            expectedRevision: card.revision,
            name: card.name,
            description: i === 2 ? '很长的角色简介。'.repeat(80) : `角色 ${i} 的预览简介`,
            texts: card.texts,
          });
          if (i === 3)
            await api.chooseCharacterImage({
              characterId: saved.characterId,
              expectedRevision: saved.revision,
              role: 'cover',
            });
        }
      });
      await page.reload();
      await page.locator('.character-carousel').waitFor();
      await page.waitForFunction(
        () => document.querySelector('.conversation-greeting-nickname')?.textContent === 'Playa',
      );
      await page.getByRole('button', { name: '展开右侧栏', exact: true }).waitFor();
      const region = page.locator('.character-carousel');
      const cards = region.locator('.character-tile');
      assert.equal(await cards.count(), 8);

      async function waitCentered(index: number) {
        await page.waitForFunction((index) => {
          const viewport = document
            .querySelector('.character-carousel-viewport')!
            .getBoundingClientRect();
          const card = document.querySelectorAll('.character-carousel .character-tile')[
            index
          ] as HTMLElement;
          const box = card.getBoundingClientRect();
          return (
            Math.abs(box.left + box.width / 2 - viewport.left - viewport.width / 2) < 1 &&
            getComputedStyle(card).visibility === 'visible'
          );
        }, index);
      }
      async function waitSelected(index: number) {
        await page.waitForFunction(
          (index) =>
            document
              .querySelectorAll('.character-carousel .character-tile')
              [index]?.getAttribute('aria-pressed') === 'true',
          index,
        );
      }
      await waitCentered(0);
      const frame = await region.boundingBox();
      await page.getByRole('button', { name: '下一个角色', exact: true }).click();
      await page.getByRole('button', { name: '下一个角色', exact: true }).click();
      await page.getByRole('button', { name: '下一个角色', exact: true }).click();
      await waitCentered(3);
      await waitSelected(3);
      assert.equal(await region.isVisible(), true);
      const composition = await region.evaluate((root) => {
        const cards = Array.from(root.querySelectorAll<HTMLElement>('.character-tile'));
        return {
          visible: cards.filter((card) => getComputedStyle(card).visibility === 'visible').length,
          scales: cards.map((card) => Number(card.style.getPropertyValue('--character-scale'))),
          clip: getComputedStyle(root.querySelector('.character-carousel-viewport')!).maskImage,
        };
      });
      assert.equal(composition.visible, 5);
      assert.ok(
        composition.scales[3] > composition.scales[2] &&
          composition.scales[2] > composition.scales[1],
      );
      assert.match(composition.clip, /linear-gradient/);
      await mkdir(resolve('artifacts'), { recursive: true });
      await page.screenshot({ path: resolve('artifacts/character-carousel-wide.png') });
      await region.screenshot({ path: resolve('artifacts/character-carousel-cards.png') });

      // Crossing cards while held must keep the old selection; releasing selects the centered card.
      const box = (await cards.nth(3).boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x - box.width * 0.8, box.y + box.height / 2, { steps: 16 });
      assert.equal(await cards.nth(3).getAttribute('aria-pressed'), 'true');
      await page.mouse.up();
      await page.waitForFunction(
        () =>
          document.querySelector('.character-carousel-navigation > span')?.textContent !== '4 / 8',
      );
      const draggedIndex = await region
        .locator('.character-tile[tabindex="0"]')
        .evaluate((el) =>
          Array.from(document.querySelectorAll('.character-carousel .character-tile')).indexOf(el),
        );
      assert.notEqual(draggedIndex, 3);
      await waitCentered(draggedIndex);
      await waitSelected(draggedIndex);
      assert.equal(await region.locator('[aria-pressed="true"]').count(), 1);
      const centeredBox = (await cards.nth(draggedIndex).boundingBox())!;
      await page.mouse.move(
        centeredBox.x + centeredBox.width / 2,
        centeredBox.y + centeredBox.height / 2,
      );
      await page.mouse.down();
      await page.mouse.move(
        centeredBox.x + centeredBox.width / 2 - 3,
        centeredBox.y + centeredBox.height / 2,
        { steps: 3 },
      );
      await page.mouse.up();
      await waitCentered(draggedIndex);
      await waitSelected(draggedIndex);
      assert.ok(
        Math.abs((await region.boundingBox())!.height - frame!.height) < 1,
        'browsing must not move the composer',
      );

      await region.locator('.character-tile[tabindex="0"]').focus();
      await page.keyboard.press('Home');
      await waitCentered(0);
      await waitSelected(0);
      await page.keyboard.press('End');
      await waitCentered(7);
      await waitSelected(7);
      await page.keyboard.press('ArrowLeft');
      await waitCentered(6);
      await waitSelected(6);
      assert.equal(await cards.nth(6).evaluate((el) => document.activeElement === el), true);
      await cards.nth(5).click();
      await waitCentered(5);
      await waitSelected(5);
      await page.keyboard.press('ArrowRight');
      await waitCentered(6);
      await waitSelected(6);
      const chosenName = await cards.nth(6).locator('.character-tile-name').textContent();
      await page.keyboard.press('Enter');
      await page.waitForFunction(
        (name) =>
          document.querySelector('.character-carousel [aria-pressed="true"] .character-tile-name')
            ?.textContent === name,
        chosenName,
      );
      assert.equal(await region.isVisible(), true);
      assert.equal(await cards.nth(6).getAttribute('aria-pressed'), 'true');
      assert.equal(await cards.nth(6).evaluate((el) => document.activeElement === el), true);
      await waitCentered(6);
      await page.keyboard.press('Escape');
      assert.equal(await region.isVisible(), true);
      assert.equal(
        (await page.locator('.character-carousel-details').textContent())?.trim(),
        chosenName,
      );
      await page.locator('.character-carousel-name').click();
      assert.equal(await region.isVisible(), true);
      await waitCentered(6);

      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.getByRole('button', { name: '上一个角色', exact: true }).click();
      await waitCentered(5);
      await waitSelected(5);
      assert.equal(await cards.nth(5).evaluate((el) => getComputedStyle(el).transform), 'none');
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setBounds({ width: 1000, height: 850 }),
      );
      await page.locator('.cy-sidebar-toggle[data-side="right"][data-collapsed="true"]').click();
      await page.getByRole('button', { name: '收起右侧栏', exact: true }).waitFor();
      await waitCentered(5);
      const fits = await region.evaluate((root) => {
        const box = root.getBoundingClientRect();
        const pane = root.closest('.workspace-chat')!.getBoundingClientRect();
        return (
          box.left >= pane.left &&
          box.right <= pane.right + 1 &&
          root.scrollWidth <= root.clientWidth
        );
      });
      assert.ok(fits, 'narrow carousel must stay within the chat pane');
      await page.screenshot({ path: resolve('artifacts/character-carousel-narrow.png') });
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setBounds({ width: 1000, height: 640 }),
      );
      await waitCentered(5);
      const topReachable = await region.evaluate((root) => {
        const welcome = root.closest('.chat-welcome')!;
        welcome.scrollTop = 0;
        return root.getBoundingClientRect().top >= welcome.getBoundingClientRect().top;
      });
      assert.ok(topReachable, 'short windows must allow scrolling to the top of the selector');
      assert.deepEqual(errors, []);
    } catch (cause) {
      if (app) {
        const page = await app.firstWindow();
        await page
          .screenshot({ path: resolve('artifacts/character-carousel-failure.png') })
          .catch(() => {});
        console.error(
          await page
            .locator('.character-carousel')
            .evaluate((root) => ({
              count: root.querySelector('.character-carousel-navigation')?.textContent,
              cards: Array.from(root.querySelectorAll<HTMLElement>('.character-tile'), (card) => ({
                name: card.textContent,
                rect: card.getBoundingClientRect().toJSON(),
                scale: card.style.getPropertyValue('--character-scale'),
                visibility: getComputedStyle(card).visibility,
                transform: getComputedStyle(card).transform,
              })),
              viewport: root
                .querySelector('.character-carousel-viewport')
                ?.getBoundingClientRect()
                .toJSON(),
            }))
            .catch(() => null),
        );
      }
      throw cause;
    } finally {
      await app?.close();
      await cleanupProfile(profile);
    }
  },
);
