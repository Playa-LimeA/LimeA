import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import {
  APP_ICONS,
  DEFAULT_APPEARANCE_SETTINGS,
  type AppearanceSettings,
} from '../src/shared/contracts/appearance.ts';
import { DESKTOP_IPC } from '../src/shared/protocol/desktop-ipc.ts';

declare const window: Window & { limea: DesktopApi };
const executablePath: string = createRequire(import.meta.url)('electron');
const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');

async function waitForReady(page: Page) {
  await page.evaluate(async () => {
    const ready = Promise.withResolvers<void>();
    const accept = (state: { phase: string }) => {
      if (state.phase === 'shell-ready') ready.resolve();
      else if (['failed', 'quitting'].includes(state.phase)) ready.reject(new Error('宿主未就绪'));
    };
    const unsubscribe = window.limea.onStartupStateChanged(accept);
    const timeout = setTimeout(() => ready.reject(new Error('宿主就绪超时')), 15_000);
    try {
      accept(await window.limea.getStartupState());
      await ready.promise;
    } finally {
      clearTimeout(timeout);
      unsubscribe();
    }
  });
}

async function launch(userData: string) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const application = await electron.launch({
    executablePath,
    args: [project],
    env: {
      ...env,
      LIMEA_USER_DATA_DIR: userData,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    },
  });
  const page = await application.firstWindow();
  await waitForReady(page);
  return { application, page };
}

async function openAppearance(page: Page) {
  await page.getByRole('button', { name: '打开设置', exact: true }).first().click();
  await page.getByRole('button', { name: '外观', exact: true }).click();
  await page.getByRole('button', { name: '恢复全部外观默认值', exact: true }).waitFor();
}

async function openProfile(page: Page) {
  await page.getByRole('button', { name: '打开设置', exact: true }).first().click();
  await page.getByRole('button', { name: '个人资料', exact: true }).click();
  await page.getByTestId('usage-heatmap').waitFor();
}

async function seedPreviousCoverAlbum(page: Page, enabled: string[]) {
  await page.evaluate(async (selection) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1600;
    canvas.height = 450;
    const ctx = canvas.getContext('2d')!;
    const custom = (id: string, color: string) => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      return { id, name: id, image: canvas.toDataURL('image/webp') };
    };
    const entries = [
      { id: 'soda' },
      custom('晨光', 'gold'),
      { id: 'train' },
      { id: 'letter' },
      custom('晚霞', 'salmon'),
    ].map((entry) => ({ ...entry, enabled: selection.includes(entry.id) }));
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open('limea-profile-covers');
      open.onupgradeneeded = () => open.result.createObjectStore('albums');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('albums', 'readwrite');
        tx.objectStore('albums').put({ revision: 7, entries }, 'profile');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        db.close();
      };
    });
  }, enabled);
}

test('个人资料独占活动热力图，封面与昵称跨模式和重启保留', { timeout: 90_000 }, async () => {
  const userData = await mkdtemp(join(tmpdir(), 'limea-profile-page-'));
  let application: ElectronApplication | undefined;
  try {
    const first = await launch(userData);
    application = first.application;
    const page = first.page;
    await page.locator('.cy-mode-switch__label:visible').getByText('Chat', { exact: true }).click();
    await page.locator('.cy-mode-switch__label:visible').getByText('Work', { exact: true }).click();
    await openProfile(page);
    const profile = page.getByRole('region', { name: '个人资料', exact: true });
    assert.equal(await profile.getByRole('region', { name: '偏爱角色' }).count(), 0);
    assert.equal(await profile.getByRole('region', { name: '热门插件' }).count(), 0);
    assert.deepEqual(await profile.locator('.profile-metrics > div').nth(1).allTextContents(), [
      '偏爱模型—',
    ]);
    const cover = profile.locator('.profile-cover');
    await profile.locator('.profile-cover[data-cover-count="1"][data-cover-id="train"]').waitFor();
    assert.equal(await cover.getByRole('button', { name: '下一张封面' }).count(), 0);
    const actions = profile.locator('.profile-cover-actions');
    const fadeSeconds = () =>
      actions.evaluate((element) => parseFloat(getComputedStyle(element).transitionDuration));
    const actionsOpacity = () =>
      actions.evaluate(async (element) => {
        await Promise.all(element.getAnimations().map((animation) => animation.finished));
        return getComputedStyle(element).opacity;
      });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    assert.equal(
      await actions.evaluate((element) => getComputedStyle(element).transitionProperty),
      'opacity',
    );
    assert.ok((await fadeSeconds()) > 0.01);
    const editProfile = profile.getByRole('button', { name: '编辑资料' });
    await editProfile.hover();
    assert.equal(await actionsOpacity(), '0');
    await cover.hover();
    assert.equal(await actionsOpacity(), '1');
    await editProfile.hover();
    assert.equal(await actionsOpacity(), '0');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.ok((await fadeSeconds()) < 0.001);
    const manageCover = profile.getByRole('button', { name: '管理封面', exact: true });
    await manageCover.focus();
    assert.equal(await actionsOpacity(), '1');
    await manageCover.press('Enter');
    const album = page.getByRole('dialog', { name: '管理封面', exact: true });
    await album.waitFor();
    await page.keyboard.press('Escape');
    await album.waitFor({ state: 'hidden' });
    assert.ok(await manageCover.evaluate((button) => button === document.activeElement));
    await editProfile.focus();
    assert.equal(await actionsOpacity(), '0');
    assert.deepEqual(
      await page.locator('.settings-footer-navigation:visible button').allTextContents(),
      ['个人资料', '免责声明'],
    );
    await profile.getByRole('tab', { name: '每周', exact: true }).click();
    assert.equal(
      await profile.getByRole('tab', { name: '每周', exact: true }).getAttribute('aria-selected'),
      'true',
    );
    await page.getByRole('button', { name: '使用统计', exact: true }).click();
    await page.getByRole('heading', { name: '累计用量', exact: true }).waitFor();
    assert.equal(await page.getByTestId('usage-heatmap').count(), 0);
    await page.getByRole('button', { name: '个人资料', exact: true }).click();
    await profile.getByRole('button', { name: '编辑资料' }).click();
    const dialog = page.getByRole('dialog', { name: '我的信息' });
    await dialog.getByLabel('昵称', { exact: true }).fill('云游客');
    await dialog.getByRole('button', { name: '保存', exact: true }).click();
    await profile.getByRole('heading', { name: '云游客' }).waitFor();
    await mkdir(join(project, 'artifacts'), { recursive: true });
    await profile
      .locator('.profile-card')
      .screenshot({ path: join(project, 'artifacts', 'profile-settings.png') });
    await cover.hover();
    await manageCover.click();
    const included = (name: string) => album.getByRole('switch', { name, exact: true });
    const save = album.getByRole('button', { name: '保存', exact: true });
    await included('狼人杀之夜').press('Space');
    assert.equal(await included('狼人杀之夜').isChecked(), false);
    await album.getByRole('button', { name: '取消', exact: true }).click();
    await album.waitFor({ state: 'hidden' });
    await cover.hover();
    await manageCover.click();
    assert.equal(await included('狼人杀之夜').isChecked(), true);
    await album.getByText('狼人杀之夜', { exact: true }).click();
    assert.equal(await included('狼人杀之夜').isChecked(), false);
    assert.equal(await save.isDisabled(), true);
    const file = album.locator('input[type=file]');
    await file.setInputFiles({
      name: 'broken.png',
      mimeType: 'image/png',
      buffer: Buffer.from('broken'),
    });
    await album.getByRole('alert').waitFor();
    assert.equal(await album.getByRole('switch').count(), 1);
    const picker = page.waitForEvent('filechooser');
    await album.getByRole('button', { name: '添加图片', exact: true }).click();
    const buffer = await readFile(join(project, 'tests', 'fixtures', 'test-image.png'));
    await (
      await picker
    ).setFiles([
      { name: '松风.png', mimeType: 'image/png', buffer },
      { name: '夜灯.png', mimeType: 'image/png', buffer },
    ]);
    await included('夜灯.png').waitFor();
    assert.equal(await included('松风.png').isChecked(), true);
    await album.getByRole('button', { name: '上移夜灯.png', exact: true }).click();
    await save.click();
    await album.waitFor({ state: 'hidden' });
    const pair = profile.locator('.profile-cover[data-cover-count="2"]');
    await pair.hover();
    const firstId = await pair.getAttribute('data-cover-id');
    await pair.getByRole('button', { name: '下一张封面' }).click();
    await page.waitForFunction((id) => {
      const showing = document.querySelector('.profile-cover[data-cover-count="2"]');
      return showing && showing.getAttribute('data-cover-id') !== id;
    }, firstId);
    await pair.hover();
    await manageCover.click();
    await included('松风.png').click();
    await save.click();
    await album.waitFor({ state: 'hidden' });
    const single = profile.locator('.profile-cover[data-cover-count="1"]');
    await single.waitFor();
    assert.equal(await single.getAttribute('data-cover-id'), firstId);
    const custom = await single.locator('img').getAttribute('src');
    assert.ok(custom?.startsWith('data:image/webp;base64,'));
    await page.getByRole('button', { name: '返回工作区', exact: true }).click();
    await page
      .locator('main.workspace-root:visible')
      .getByRole('button', { name: '朋友圈', exact: true })
      .click();
    const momentsSettings = page.locator('.moments-settings:visible');
    await momentsSettings.getByRole('switch', { name: '启用朋友圈', exact: true }).click();
    await momentsSettings.getByRole('button', { name: '查看朋友圈' }).click();
    const consent = page.getByRole('dialog', { name: '允许角色互相点赞与评论' });
    await consent.getByRole('button', { name: '暂不开启' }).click();
    await consent.waitFor({ state: 'hidden' });
    const momentsCover = page.locator('.mom-cover[data-cover-count="1"]:visible');
    assert.equal(await momentsCover.locator('img').getAttribute('src'), custom);
    await page.locator('.cy-mode-switch__label:visible').getByText('Chat', { exact: true }).click();
    await openProfile(page);
    await profile.getByRole('heading', { name: '云游客' }).waitFor();
    assert.equal(await single.locator('img').getAttribute('src'), custom);
    await application.close();
    application = undefined;
    const restarted = await launch(userData);
    application = restarted.application;
    await openProfile(restarted.page);
    const restored = restarted.page.locator('.profile-cover:visible');
    const fixedImage = restarted.page.locator('.profile-cover[data-cover-count="1"]:visible img');
    assert.equal(await fixedImage.getAttribute('src'), custom);
    await restored.hover();
    await restored.getByRole('button', { name: '管理封面' }).click();
    const restoredAlbum = restarted.page.getByRole('dialog', { name: '管理封面' });
    await restoredAlbum.getByRole('button', { name: '恢复默认选择' }).click();
    assert.equal(await restoredAlbum.getByRole('switch', { name: '夜灯.png' }).isChecked(), false);
    await restoredAlbum.getByRole('button', { name: '保存', exact: true }).click();
    await restoredAlbum.waitFor({ state: 'hidden' });
    await restarted.page
      .locator('.profile-cover[data-cover-id="train"][data-cover-count="1"]:visible')
      .waitFor();
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setSize(840, 620),
    );
    const card = restarted.page.locator('.profile-card:visible');
    assert.ok(await card.evaluate((element) => element.scrollWidth <= element.clientWidth));
    await restarted.page.getByRole('button', { name: '使用统计', exact: true }).click();
    await restarted.page.getByRole('button', { name: '个人资料', exact: true }).click();
    await restarted.page
      .locator('.profile-cover[data-cover-id="train"][data-cover-count="1"]:visible')
      .waitFor();
  } finally {
    await application?.close();
    assert.equal(dirname(userData), tmpdir());
    await rm(userData, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
});

test(
  '旧相册保留自定义封面顺序，轮播悬停暂停，减少动态效果时可手动切换',
  { timeout: 50_000 },
  async () => {
    const userData = await mkdtemp(join(tmpdir(), 'limea-cover-playback-'));
    let application: ElectronApplication | undefined;
    try {
      const desktop = await launch(userData);
      application = desktop.application;
      const { page } = desktop;
      await seedPreviousCoverAlbum(page, ['soda', '晨光', 'train', 'letter', '晚霞']);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await openProfile(page);
      const cover = page.locator('.profile-cover[data-cover-count="3"]:visible');
      await cover.hover();
      const first = await cover.getAttribute('data-cover-id');
      assert.equal(first, '晨光');
      const originals = await cover
        .locator('img')
        .evaluateAll(async (images: HTMLImageElement[]) => {
          await Promise.all(images.map((image) => image.decode()));
          return images.map(({ currentSrc, naturalWidth, naturalHeight }) => ({
            currentSrc,
            naturalWidth,
            naturalHeight,
          }));
        });
      assert.equal(new Set(originals.map((image) => image.currentSrc)).size, 3);
      assert.ok(
        originals.every((image) => image.naturalWidth === 1600 && image.naturalHeight === 450),
      );
      await delay(8_800);
      assert.equal(await cover.getAttribute('data-cover-id'), first);
      await page.mouse.move(2, 2);
      await page
        .locator('.profile-cover[data-cover-id="train"]:visible')
        .waitFor({ timeout: 13_000 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await delay(8_800);
      assert.equal(await cover.getAttribute('data-cover-id'), 'train');
      await cover.hover();
      await cover.getByRole('button', { name: '下一张封面' }).click();
      await page.locator('.profile-cover[data-cover-id="晚霞"]:visible').waitFor();
    } finally {
      await application?.close();
      await rm(userData, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    }
  },
);

test('旧相册仅在没有可用封面时启用狼人杀之夜，仍可保存选择', { timeout: 45_000 }, async () => {
  const userData = await mkdtemp(join(tmpdir(), 'limea-cover-previous-'));
  let application: ElectronApplication | undefined;
  try {
    const desktop = await launch(userData);
    application = desktop.application;
    const { page } = desktop;
    await seedPreviousCoverAlbum(page, ['soda', 'letter']);
    await openProfile(page);
    const fixed = page.locator('.profile-cover[data-cover-count="1"]:visible');
    await fixed.waitFor();
    assert.equal(await fixed.getAttribute('data-cover-id'), 'train');
    await seedPreviousCoverAlbum(page, ['晚霞']);
    await page.reload();
    await waitForReady(page);
    await openProfile(page);
    await fixed.hover();
    assert.equal(await fixed.getAttribute('data-cover-id'), '晚霞');
    await fixed.getByRole('button', { name: '管理封面' }).click();
    const album = page.getByRole('dialog', { name: '管理封面' });
    const builtin = album.getByRole('switch', { name: '狼人杀之夜' });
    assert.equal(await builtin.isChecked(), false);
    assert.equal(await album.getByRole('switch').count(), 3);
    await builtin.click();
    await album.getByRole('button', { name: '保存', exact: true }).click();
    await album.waitFor({ state: 'hidden' });
    await page.reload();
    await waitForReady(page);
    await openProfile(page);
    await page
      .locator('.profile-cover[data-cover-id="train"][data-cover-count="2"]:visible')
      .waitFor();
  } finally {
    await application?.close();
    await rm(userData, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
});

test('旧版用户的单张封面保持固定，恢复默认后只展示狼人杀之夜', { timeout: 45_000 }, async () => {
  const userData = await mkdtemp(join(tmpdir(), 'limea-cover-legacy-'));
  let application: ElectronApplication | undefined;
  try {
    const desktop = await launch(userData);
    application = desktop.application;
    const { page } = desktop;
    const legacy = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 160;
      canvas.height = 45;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = 'seagreen';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const image = canvas.toDataURL('image/webp');
      localStorage.setItem('limea.profile.cover', image);
      return image;
    });
    await page.reload();
    await waitForReady(page);
    await openProfile(page);
    const fixed = page.locator(
      '.profile-cover[data-cover-id="legacy"][data-cover-count="1"]:visible',
    );
    assert.equal(await fixed.locator('img').getAttribute('src'), legacy);
    await fixed.hover();
    await fixed.getByRole('button', { name: '管理封面' }).click();
    const album = page.getByRole('dialog', { name: '管理封面' });
    assert.equal(await album.getByRole('switch', { name: '原有封面' }).isChecked(), true);
    assert.equal(await album.getByRole('switch', { name: '狼人杀之夜' }).isChecked(), false);
    assert.equal(await album.getByRole('switch').count(), 2);
    await album.getByRole('button', { name: '恢复默认选择' }).click();
    await album.getByRole('button', { name: '保存', exact: true }).click();
    await album.waitFor({ state: 'hidden' });
    await application.close();
    application = undefined;
    const restarted = await launch(userData);
    application = restarted.application;
    await openProfile(restarted.page);
    const restored = restarted.page.locator(
      '.profile-cover[data-cover-id="train"][data-cover-count="1"]:visible',
    );
    await restored.hover();
    await restored.getByRole('button', { name: '管理封面' }).click();
    const restoredAlbum = restarted.page.getByRole('dialog', { name: '管理封面' });
    assert.equal(await restoredAlbum.getByRole('switch', { name: '原有封面' }).isChecked(), false);
    assert.equal(await restoredAlbum.getByRole('switch', { name: '狼人杀之夜' }).isChecked(), true);
  } finally {
    await application?.close();
    await rm(userData, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
});

type ThemeLabel = '深色' | '浅色' | '手账';

async function openProfileTheme(page: Page, colorScheme: ThemeLabel) {
  await page.getByRole('button', { name: '用户菜单', exact: true }).click();
  const theme = page.getByRole('menuitem', { name: `界面主题 ${colorScheme}`, exact: true });
  await theme.waitFor();
  assert.equal(await theme.isEnabled(), true);
  await theme.press('ArrowRight');
  const selected = page.getByRole('menuitemradio', { name: colorScheme, exact: true });
  await selected.waitFor();
  assert.equal(await selected.getAttribute('aria-checked'), 'true');
}

async function selectProfileTheme(
  page: Page,
  current: ThemeLabel,
  next: ThemeLabel,
  keyboard = false,
) {
  await openProfileTheme(page, current);
  const option = page.getByRole('menuitemradio', { name: next, exact: true });
  if (keyboard) await option.press('Enter');
  else await option.click();
  await page.waitForFunction(
    (label) =>
      document.documentElement.dataset.theme === (label === '深色' ? 'dark' : 'light') &&
      document.documentElement.hasAttribute('data-scrapbook') === (label === '手账'),
    next,
  );
  assert.equal(await page.getByRole('heading', { name: '外观', exact: true }).isVisible(), false);
  await page.locator('.ant-sender-input:visible').waitFor();
}

async function waitForSettings(page: Page, expected: AppearanceSettings) {
  await page.waitForFunction(async (expected) => {
    const actual = await window.limea.getAppearanceSettings();
    return JSON.stringify(actual) === JSON.stringify(expected);
  }, expected);
}

test('应用图标可用键盘切换，随主题和重启保留并可恢复', { timeout: 60_000 }, async () => {
  const userData = await mkdtemp(join(tmpdir(), 'limea-app-icon-'));
  let application: ElectronApplication | undefined;
  try {
    const first = await launch(userData);
    application = first.application;
    const page = first.page;
    await openAppearance(page);
    const icons = page.getByRole('radiogroup', { name: '应用图标' });
    assert.equal(await icons.getByRole('radio').count(), APP_ICONS.length);
    assert.equal(await icons.getByRole('radio', { name: 'LimeA 默认' }).count(), 0);
    assert.equal(await icons.getByRole('radio', { name: 'DeepSeek' }).isChecked(), true);
    await page.locator('.app-titlebar [data-app-icon="DeepSeek"]:visible').waitFor();
    const urls = await icons.locator('img').evaluateAll(async (images: HTMLImageElement[]) =>
      Promise.all(
        images.map(async (img) => {
          await img.decode();
          return img.src;
        }),
      ),
    );
    assert.equal(new Set(urls).size, APP_ICONS.length);
    const updates = await application.evaluateHandle(({ BrowserWindow, Tray }) => {
      const changes: string[] = [];
      if (process.platform !== 'darwin') {
        const setIcon = BrowserWindow.prototype.setIcon;
        BrowserWindow.prototype.setIcon = function (icon) {
          setIcon.call(this, icon);
          changes.push('window');
        };
      }
      const setImage = Tray.prototype.setImage;
      Tray.prototype.setImage = function (icon) {
        setImage.call(this, icon);
        changes.push('tray');
      };
      return changes;
    });
    await icons.getByRole('radio', { name: 'Claude' }).click();
    await waitForSettings(page, { ...DEFAULT_APPEARANCE_SETTINGS, appIcon: 'Claude' });
    await page.locator('.app-titlebar [data-app-icon="Claude"]:visible').waitFor();
    if (process.platform === 'win32') {
      assert.deepEqual(await updates.jsonValue(), ['window', 'tray']);
    }
    await icons.getByRole('radio', { name: 'Claude' }).focus();
    await page.keyboard.down('ArrowLeft');
    await icons.getByRole('radio', { name: 'GPT', checked: true }).waitFor({ timeout: 3000 });
    await page.keyboard.up('ArrowLeft');
    await page.locator('.app-titlebar [data-app-icon="GPT"]:visible').waitFor();
    await page.getByRole('combobox', { name: '明暗主题' }).click();
    await page.getByRole('option', { name: '浅色', exact: true }).click();
    const saved = { ...DEFAULT_APPEARANCE_SETTINGS, colorScheme: 'light', appIcon: 'GPT' } as const;
    await waitForSettings(page, saved);
    if (process.platform === 'win32') {
      assert.deepEqual(await updates.jsonValue(), ['window', 'tray', 'window', 'tray']);
    }
    await application.close();
    application = undefined;
    const second = await launch(userData);
    application = second.application;
    await second.page.locator('.app-titlebar [data-app-icon="GPT"]:visible').waitFor();
    await openAppearance(second.page);
    assert.equal(
      await second.page.getByRole('radio', { name: 'GPT', exact: true }).isChecked(),
      true,
    );
    await second.page.getByRole('button', { name: '恢复全部外观默认值', exact: true }).click();
    await waitForSettings(second.page, DEFAULT_APPEARANCE_SETTINGS);
    await second.page.getByRole('radio', { name: 'DeepSeek', checked: true }).waitFor();
    await second.page.locator('.app-titlebar [data-app-icon="DeepSeek"]:visible').waitFor();
  } finally {
    await application?.close();
    await rm(userData, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
});

test(
  'Windows 只更新本安装的默认桌面入口且保留其他字段',
  { skip: process.platform !== 'win32' },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'limea-shortcut-'));
    let application: ElectronApplication | undefined;
    try {
      application = (await launch(dir)).application;
      const result = await application.evaluate(({ app, shell }, desktop) => {
        const path = process.getBuiltinModule('node:path');
        const load = process
          .getBuiltinModule('node:module')
          .createRequire(path.join(app.getAppPath(), 'package.json'));
        const { updateDesktopShortcut } = load(
          './src/main/lifecycle/desktop-shortcut.ts',
        ) as typeof import('../src/main/lifecycle/desktop-shortcut.ts');
        const file = path.join(desktop, 'LimeA.lnk');
        const root = path.join(app.getAppPath(), 'resources');
        const target = process.execPath;
        const update = (id: AppearanceSettings['appIcon']) =>
          updateDesktopShortcut(shell, desktop, target, root, id);
        update('DeepSeek');
        const missing = !process.getBuiltinModule('node:fs').existsSync(file);
        shell.writeShortcutLink(file, 'create', {
          target,
          args: '--example',
          description: 'LimeA',
          cwd: desktop,
          appUserModelId: 'com.limea.desktop',
        });
        const read = () => shell.readShortcutLink(file);
        const initial = read();
        update('DeepSeek');
        const deep = read();
        update('GPT');
        const gpt = read();
        update('DeepSeek');
        const reset = read();
        const preserved = [
          { target, icon: path.join(desktop, 'user.ico'), iconIndex: 0 },
          { target, icon: target, iconIndex: 1 },
          { target: path.join(desktop, 'other.exe'), icon: target, iconIndex: 0 },
        ].map((change) => {
          if (!shell.writeShortcutLink(file, 'update', change)) return false;
          const before = read();
          update('Claude');
          return JSON.stringify(before) === JSON.stringify(read());
        });
        return { missing, initial, deep, gpt, reset, preserved };
      }, dir);
      assert.equal(result.missing, true);
      assert.deepEqual(result.deep, {
        ...result.initial,
        icon: join(project, 'resources', 'app-icons', 'DeepSeek.ico'),
      });
      assert.deepEqual(result.gpt, {
        ...result.initial,
        icon: join(project, 'resources', 'app-icons', 'GPT.ico'),
      });
      assert.deepEqual(result.reset, result.deep);
      assert.deepEqual(result.preserved, [true, true, true]);
    } finally {
      await application?.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    }
  },
);

async function assertDefaultOverrides(page: Page) {
  const overrides = await page.evaluate(() => {
    const style = document.documentElement.style;
    return [...Array(style.length)]
      .map((_, index) => style.item(index))
      .filter(
        (key) =>
          key.startsWith('--ui-theme-') ||
          key.startsWith('--ui-reasoning-') ||
          key.startsWith('--ui-accent-') ||
          key.startsWith('--ui-message-') ||
          ['--primary', '--primary-foreground', '--ring', '--ui-tracking-prose'].includes(key),
      );
  });
  assert.deepEqual(overrides, []);
}

test(
  '面板底色实时生效并在重启后保留，恢复全部默认同时重置颜色和排版',
  { timeout: 60_000 },
  async () => {
    const userData = await mkdtemp(join(tmpdir(), 'limea-appearance-electron-'));
    const filePath = join(userData, 'settings', 'appearance.json');
    await mkdir(dirname(filePath), { recursive: true });
    // 旧文件没有 panelColor，读取时应补默认值而非判为损坏。
    const custom = {
      ...DEFAULT_APPEARANCE_SETTINGS,
      accentColorId: 'custom',
      customAccentColor: '#546b40',
      shellCanvasColor: '#504c4c',
      backgroundColor: '#190f0f',
      markdownTypography: { ...DEFAULT_APPEARANCE_SETTINGS.markdownTypography, fontSize: 18 },
    };
    Reflect.deleteProperty(custom, 'panelColor');
    await writeFile(filePath, JSON.stringify(custom));
    let application: ElectronApplication | undefined;
    try {
      let current = await launch(userData);
      application = current.application;
      let page = current.page;
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await openAppearance(page);
      assert.equal(
        await page.getByRole('button', { name: '面板底色', exact: true }).textContent(),
        '#121314',
      );
      await page.getByRole('button', { name: '恢复全部外观默认值', exact: true }).click();
      await waitForSettings(page, DEFAULT_APPEARANCE_SETTINGS);
      await assertDefaultOverrides(page);

      await page.getByRole('button', { name: '面板底色', exact: true }).click();
      await page.getByRole('textbox', { name: '面板底色', exact: true }).fill('#20304a');
      assert.equal(
        await page.evaluate(() =>
          document.documentElement.style.getPropertyValue('--ui-theme-panel'),
        ),
        '#20304a',
      );
      await page.keyboard.press('Escape');
      // 关闭取色器后立刻切页，400ms 防抖中的最终值也必须已经提交。
      await page.getByRole('button', { name: '常规', exact: true }).click();
      const changed = { ...DEFAULT_APPEARANCE_SETTINGS, panelColor: '#20304a' };
      await waitForSettings(page, changed);
      assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), changed);
      await page.getByRole('button', { name: '返回工作区', exact: true }).click();
      assert.equal(
        await page
          .locator('.workspace-details')
          .evaluate((element) => getComputedStyle(element).backgroundColor),
        'rgb(32, 48, 74)',
      );
      const wallpaper = await page.evaluate(() => {
        const root = document.documentElement;
        const backgroundBefore = getComputedStyle(root).getPropertyValue('--background').trim();
        root.dataset.backgroundActive = 'wallpaper';
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d')!;
        context.fillStyle = getComputedStyle(
          document.querySelector('.workspace-details')!,
        ).backgroundColor;
        context.fillRect(0, 0, 1, 1);
        const pixel = [...context.getImageData(0, 0, 1, 1).data];
        const background = getComputedStyle(root).getPropertyValue('--background').trim();
        delete root.dataset.backgroundActive;
        return { pixel, background, backgroundBefore };
      });
      assert.ok(wallpaper.pixel[3] > 0 && wallpaper.pixel[3] < 255, '壁纸面板使用半透明自定义底色');
      // 低透明度像素经过预乘和 8 位量化，读回 RGB 时误差会按透明度放大。
      const tolerance = Math.ceil(128 / wallpaper.pixel[3]) + 1;
      for (const [index, channel] of [32, 48, 74].entries())
        assert.ok(
          Math.abs(wallpaper.pixel[index] - channel) <= tolerance,
          JSON.stringify(wallpaper.pixel),
        );
      assert.equal(
        wallpaper.background,
        wallpaper.backgroundBefore,
        '壁纸不改写弹层共用的语义底色',
      );
      await application.close();
      application = undefined;

      current = await launch(userData);
      application = current.application;
      page = current.page;
      await page.waitForFunction(
        () => document.documentElement.style.getPropertyValue('--ui-theme-panel') === '#20304a',
      );
      await openAppearance(page);
      await page.getByRole('button', { name: '面板底色', exact: true }).click();
      await page.getByRole('button', { name: '恢复默认', exact: true }).click();
      await waitForSettings(page, DEFAULT_APPEARANCE_SETTINGS);
      await page.waitForFunction(
        () =>
          document.querySelector<HTMLInputElement>(
            'input.settings-color-input[aria-label="面板底色"]',
          )?.value === '#121314',
      );
      assert.equal(
        await page.getByRole('textbox', { name: '面板底色', exact: true }).inputValue(),
        '#121314',
      );
      await page.getByRole('textbox', { name: '面板底色', exact: true }).fill('#12');
      await page.getByRole('button', { name: '恢复默认', exact: true }).click();
      await page.waitForFunction(
        () =>
          document.querySelector<HTMLInputElement>(
            'input.settings-color-input[aria-label="面板底色"]',
          )?.value === '#121314',
      );
      assert.equal(
        await page.getByRole('textbox', { name: '面板底色', exact: true }).inputValue(),
        '#121314',
      );
      await page.keyboard.press('Escape');
      await assertDefaultOverrides(page);
      assert.deepEqual(errors, []);
    } finally {
      if (application) await application.close();
      assert.ok(
        resolve(userData).startsWith(resolve(tmpdir()) + '/') ||
          resolve(userData).startsWith(resolve(tmpdir()) + '\\'),
      );
      await rm(userData, { recursive: true, force: true });
    }
  },
);

test('手账主题固定配色，切换与重启保留原有调色和排版', { timeout: 90_000 }, async () => {
  const userData = await mkdtemp(join(tmpdir(), 'limea-scrapbook-'));
  const artifacts = join(project, 'artifacts');
  let application: ElectronApplication | undefined;
  try {
    const light: AppearanceSettings = {
      ...DEFAULT_APPEARANCE_SETTINGS,
      colorScheme: 'light',
      accentColorId: 'custom',
      customAccentColor: '#4d316d',
      panelColor: '#223344',
      lightThemeColors: {
        shellCanvasColor: '#faf1f2',
        backgroundColor: '#f3f6fa',
        panelColor: '#eff4ff',
      },
      markdownTypography: { ...DEFAULT_APPEARANCE_SETTINGS.markdownTypography, fontSize: 18 },
      appIcon: 'DeepSeek',
    };
    const scrapbook: AppearanceSettings = { ...light, colorScheme: 'scrapbook' };
    const filePath = join(userData, 'settings', 'appearance.json');
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, JSON.stringify(light));
    await mkdir(artifacts, { recursive: true });
    const first = await launch(userData);
    application = first.application;
    const { page } = first;
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const mainWindow = await first.application.browserWindow(page);
    const resize = async (width: number, height: number) => {
      // 首次显示时系统可能仍在调整窗口。等原生窗口和渲染区都达到目标尺寸后才检查布局。
      const deadline = Date.now() + 5000;
      const matches = ([w, h]: number[]) => Math.abs(w - width) <= 1 && Math.abs(h - height) <= 1;
      while (true) {
        const content = await mainWindow.evaluate(
          (win, [w, h]) => {
            if (win.isMinimized()) win.restore();
            if (win.isMaximized()) win.unmaximize();
            const [currentWidth, currentHeight] = win.getContentSize();
            if (currentWidth !== w || currentHeight !== h) win.setContentSize(w, h);
            return win.getContentSize();
          },
          [width, height],
        );
        const viewport = await page.evaluate(() => [innerWidth, innerHeight]);
        if (matches(content) && matches(viewport)) return;
        assert.ok(
          Date.now() < deadline,
          `期望 ${width}×${height}，实际窗口 ${content.join('×')}，渲染区 ${viewport.join('×')}`,
        );
        await delay(100);
      }
    };
    const capture = async (name: string) => {
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        name,
      );
      if (name.startsWith('workspace')) {
        const frame = page.locator('.chat-welcome .chat-composer-frame:visible');
        await frame.waitFor();
        assert.ok(
          await frame.evaluate((node) => {
            const bounds = node.getBoundingClientRect();
            const welcome = node.closest('.chat-welcome')!.getBoundingClientRect();
            return bounds.top >= welcome.top && bounds.bottom <= welcome.bottom;
          }),
          `${name} 输入框应完整可见`,
        );
      }
      await page.screenshot({
        path: join(artifacts, `theme-scrapbook-${name}.png`),
        animations: 'disabled',
      });
    };
    const colors = (target: Page) =>
      target.evaluate(() => {
        const css = getComputedStyle(document.documentElement);
        return ['--shell-canvas', '--primary', '--panel'].map((key) =>
          css.getPropertyValue(key).trim().toLowerCase(),
        );
      });
    await openAppearance(page);
    await resize(1280, 800);
    const scheme = page.getByRole('combobox', { name: '明暗主题' });
    await scheme.click();
    await page.getByRole('option', { name: '手账', exact: true }).click();
    await waitForSettings(page, scrapbook);
    await page
      .locator('html[data-theme="light"][data-scrapbook][data-mantine-color-scheme="light"]')
      .waitFor();
    assert.equal(await scheme.innerText(), '手账');
    assert.deepEqual((await colors(page)).slice(0, 2), ['#fffcf6', '#5752d4']);
    for (const name of ['界面重点色', '自定义重点色', '窗口底色', '内容底色', '面板底色']) {
      assert.equal(await page.getByRole('heading', { name, exact: true }).count(), 0, name);
    }
    await capture('settings');
    await resize(900, 650);
    await scheme.click();
    await page.getByRole('option', { name: '手账', exact: true }).waitFor();
    await capture('settings-narrow');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '返回工作区', exact: true }).click();
    await page.locator('.ant-sender-input:visible').waitFor();
    const icons = page.locator('.sidebar-actions:visible img.scrapbook-icon:visible');
    await icons.first().waitFor();
    assert.ok((await icons.count()) >= 5, '侧栏五个主入口应使用手账图标');
    await icons.evaluateAll(async (images: HTMLImageElement[]) => {
      await Promise.all(images.map((image) => image.decode()));
    });
    await capture('workspace-narrow');
    await resize(1280, 800);
    await capture('workspace');
    await openProfileTheme(page, '手账');
    await capture('menu');
    await application.close();
    application = undefined;

    const restarted = await launch(userData);
    application = restarted.application;
    const restored = restarted.page;
    restored.on('pageerror', (error) => errors.push(error.message));
    await restored.locator('html[data-scrapbook]').waitFor();
    assert.deepEqual((await colors(restored)).slice(0, 2), ['#fffcf6', '#5752d4']);
    assert.equal(
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]!.getBackgroundColor().toLowerCase(),
      ),
      '#fffcf6',
    );
    await selectProfileTheme(restored, '手账', '浅色', true);
    await waitForSettings(restored, light);
    assert.equal(await restored.locator('.sidebar-actions img.scrapbook-icon').count(), 0);
    assert.deepEqual(await colors(restored), ['#faf1f2', '#4d316d', '#eff4ff']);
    assert.equal(await restored.locator('.sidebar-actions img.scrapbook-icon:visible').count(), 0);
    await selectProfileTheme(restored, '浅色', '手账');
    await waitForSettings(restored, scrapbook);
    await selectProfileTheme(restored, '手账', '深色');
    await waitForSettings(restored, { ...light, colorScheme: 'dark' });
    assert.deepEqual(await colors(restored), ['#1d1d1d', '#4d316d', '#223344']);
    assert.deepEqual(errors, []);
  } finally {
    await application?.close();
    assert.equal(resolve(dirname(userData)), resolve(tmpdir()));
    assert.ok(basename(userData).startsWith('limea-scrapbook-'));
    await rm(userData, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
});

type SaveProbe = { calls: AppearanceSettings[]; release?: () => void; fail: boolean };

test('浅色主题切换、独立底色、对比度和重启恢复', { timeout: 90_000 }, async () => {
  const userData = await mkdtemp(join(tmpdir(), 'limea-light-theme-'));
  let application: ElectronApplication | undefined;
  try {
    const original = { ...DEFAULT_APPEARANCE_SETTINGS, panelColor: '#20304a' };
    const filePath = join(userData, 'settings', 'appearance.json');
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, JSON.stringify(original));
    let current = await launch(userData);
    application = current.application;
    let page = current.page;
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await selectProfileTheme(page, '深色', '浅色');
    await page.waitForFunction(
      () =>
        document.documentElement.dataset.theme === 'light' &&
        document.documentElement.dataset.mantineColorScheme === 'light',
    );
    const light = { ...original, colorScheme: 'light' as const };
    await waitForSettings(page, light);
    await openAppearance(page);
    const contrast = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d')!;
      const luminance = (color: string) => {
        const probe = document.createElement('span');
        probe.style.color = `var(${color})`;
        document.body.append(probe);
        context.fillStyle = getComputedStyle(probe).color;
        probe.remove();
        context.fillRect(0, 0, 1, 1);
        const values = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map((byte) => {
          const value = byte / 255;
          return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        });
        return values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722;
      };
      return ['--background', '--surface', '--panel', '--surface-hover'].flatMap((background) => {
        const bg = luminance(background);
        return [
          '--foreground',
          '--muted-foreground',
          '--subtle-foreground',
          '--primary-ink',
          '--success',
          '--warning',
          '--destructive',
        ].map((foreground) => {
          const fg = luminance(foreground);
          return {
            background,
            foreground,
            ratio: (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05),
          };
        });
      });
    });
    for (const pair of contrast)
      assert.ok(pair.ratio >= 4.5, `${pair.foreground} / ${pair.background}: ${pair.ratio}`);
    await mkdir(join(project, 'artifacts'), { recursive: true });
    await page.screenshot({ path: join(project, 'artifacts', 'theme-light-settings.png') });
    await page.getByRole('button', { name: '返回工作区', exact: true }).click();
    await page.locator('.ant-sender-input:visible').waitFor();
    await page.screenshot({
      path: join(project, 'artifacts', 'theme-light-workspace-default.png'),
    });
    await openAppearance(page);
    const windowSize = await application.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      const size = window.getSize();
      window.setSize(900, 650);
      return size;
    });
    await page.waitForFunction(() => innerWidth <= 900);
    await page.getByRole('combobox', { name: '明暗主题' }).click();
    await page.getByRole('option', { name: '浅色', exact: true }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: join(project, 'artifacts', 'theme-light-settings-narrow.png') });
    await page.keyboard.press('Escape');
    await application.evaluate(
      ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(size[0], size[1]),
      windowSize,
    );
    await page.getByRole('button', { name: '面板底色', exact: true }).click();
    await page.getByRole('textbox', { name: '面板底色', exact: true }).fill('#f0f4ff');
    await page.keyboard.press('Escape');
    const customized = {
      ...light,
      lightThemeColors: { ...light.lightThemeColors, panelColor: '#f0f4ff' },
    };
    await waitForSettings(page, customized);
    await page.getByRole('button', { name: '返回工作区', exact: true }).click();
    await selectProfileTheme(page, '浅色', '深色', true);
    await waitForSettings(page, { ...customized, colorScheme: 'dark' });
    // 已访问模式保留的隐藏外观页也必须读取同一份最新状态。
    await page.locator('.cy-mode-switch__label:visible').getByText('Chat', { exact: true }).click();
    await selectProfileTheme(page, '深色', '浅色');
    await waitForSettings(page, customized);
    await page.locator('.cy-mode-switch__label:visible').getByText('Work', { exact: true }).click();
    await selectProfileTheme(page, '浅色', '深色');
    await waitForSettings(page, { ...customized, colorScheme: 'dark' });
    await openAppearance(page);
    assert.equal(await page.getByRole('combobox', { name: '明暗主题' }).innerText(), '深色');
    assert.equal(
      await page.evaluate(() =>
        document.documentElement.style.getPropertyValue('--ui-theme-panel'),
      ),
      '#20304a',
    );
    await page.getByRole('combobox', { name: '明暗主题' }).click();
    await page.getByRole('option', { name: '浅色', exact: true }).click();
    await waitForSettings(page, customized);
    await page.getByRole('button', { name: '返回工作区', exact: true }).click();
    await page.locator('.ant-sender-input:visible').waitFor();
    const inputColor = await page.locator('.ant-sender-input:visible').evaluate(async (node) => {
      // 输入框的主题色有过渡，等最终颜色渲染后再测对比度。
      const transitions = node
        .getAnimations()
        .filter(
          (animation) =>
            animation instanceof CSSTransition && animation.transitionProperty === 'color',
        );
      await Promise.all(transitions.map((transition) => transition.finished));
      const context = document.createElement('canvas').getContext('2d')!;
      context.fillStyle = getComputedStyle(node).color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
    });
    assert.ok(
      inputColor.every((channel) => channel < 128),
      '浅色输入框使用深色文字，禁用态也跟随主题',
    );
    await page.screenshot({ path: join(project, 'artifacts', 'theme-light-workspace.png') });
    await page.reload();
    await waitForReady(page);
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    await openProfileTheme(page, '浅色');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await application.close();
    application = undefined;
    current = await launch(userData);
    application = current.application;
    page = current.page;
    await page.waitForFunction(
      () => document.documentElement.style.getPropertyValue('--ui-theme-panel') === '#f0f4ff',
    );
    assert.equal(
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].getBackgroundColor().toLowerCase(),
      ),
      '#e8e9ec',
    );
    await openProfileTheme(page, '浅色');
    await page.screenshot({ path: join(project, 'artifacts', 'theme-profile-menu.png') });
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await openAppearance(page);
    await page.getByRole('button', { name: '面板底色', exact: true }).click();
    await page.getByRole('button', { name: '恢复默认', exact: true }).click();
    await waitForSettings(page, light);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '恢复全部外观默认值', exact: true }).click();
    await waitForSettings(page, DEFAULT_APPEARANCE_SETTINGS);
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await assertDefaultOverrides(page);
    await page.screenshot({ path: join(project, 'artifacts', 'theme-dark-settings.png') });
    assert.deepEqual(errors, []);
  } finally {
    if (application) await application.close();
    assert.ok(
      resolve(userData).startsWith(resolve(tmpdir()) + '\\') ||
        resolve(userData).startsWith(resolve(tmpdir()) + '/'),
    );
    await rm(userData, { recursive: true, force: true });
  }
});

test(
  '思考滑块随预设及自定义重点色变化，灰阶保持中性且重启恢复配色',
  { timeout: 90_000 },
  async () => {
    const userData = await mkdtemp(join(tmpdir(), 'limea-reasoning-colors-'));
    let application: ElectronApplication | undefined;
    try {
      let current = await launch(userData);
      application = current.application;
      let page = current.page;
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      assert.equal(
        await page.evaluate(() =>
          CSS.supports('color', 'oklch(from #68ca80 clamp(0.62, l, 0.82) min(c, 0.18) h)'),
        ),
        true,
      );
      await page.evaluate(async () => {
        const channel = (await window.limea.listModelServices())
          .flatMap((vendor) => vendor.channels)
          .find((entry) => entry.providerId === 'deepseek')!;
        const offeringId = channel.defaultOfferingId;
        await window.limea.saveModelSettings({
          name: '滑块配色测试',
          providerId: 'deepseek',
          protocol: 'chat-completions',
          defaultOfferingId: offeringId,
          models: [{ offeringId, settings: { maxOutputTokens: 128 } }],
          apiKey: 'local-colors-test-only',
          baseURL: 'http://127.0.0.1:1',
        });
      });
      await page.reload();
      await waitForReady(page);
      const openSlider = async () => {
        const trigger = page.getByRole('button', { name: /^推理强度:/ });
        await trigger.waitFor();
        await trigger.click();
        await page.getByRole('slider', { name: '推理强度', exact: true }).press('End');
        await page.locator('.reasoning-slider-heading').click();
        await page.locator('.reasoning-slider').evaluate(async (element) => {
          const animations = element
            .getAnimations({ subtree: true })
            .filter((animation) => animation.effect!.getTiming().iterations !== Infinity);
          await Promise.all(animations.map((animation) => animation.finished));
        });
      };
      const colors = () =>
        page.locator('.reasoning-slider').evaluate((element) => {
          const fill = element.querySelector('.reasoning-slider-fill')!;
          const probe = document.createElement('span');
          probe.style.color = 'var(--ui-reasoning-peak)';
          element.appendChild(probe);
          const peak = getComputedStyle(probe).color;
          probe.remove();
          const base = getComputedStyle(fill).backgroundColor;
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 1;
          const context = canvas.getContext('2d')!;
          const pixel = (color: string) => {
            context.clearRect(0, 0, 1, 1);
            context.fillStyle = color;
            context.fillRect(0, 0, 1, 1);
            return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
          };
          return {
            base,
            peak,
            basePixel: pixel(base),
            peakPixel: pixel(peak),
            gradient: getComputedStyle(fill, '::before').backgroundImage,
            thumb: getComputedStyle(element.querySelector('.reasoning-slider-thumb')!)
              .backgroundColor,
            mark: getComputedStyle(element.querySelector('.reasoning-slider-stops > span')!)
              .backgroundColor,
            particle: getComputedStyle(element.querySelector('.reasoning-slider-bubble > span')!)
              .backgroundColor,
          };
        });
      const previews: { label: string; image: string }[] = [];
      const presetFills = new Set<string>();
      const presetPeaks = new Set<string>();
      await mkdir(resolve('artifacts'), { recursive: true });
      for (const [id, name] of [
        ['lime', '青柠绿'],
        ['indigo', '冷紫蓝'],
        ['azure', '天青蓝'],
        ['amber', '琥珀橙'],
        ['rose', '玫瑰红'],
        ['mint', '薄荷青'],
      ] as const) {
        await openAppearance(page);
        await page.getByRole('radio', { name, exact: true }).click();
        await page.getByRole('button', { name: '返回工作区', exact: true }).click();
        await openSlider();
        const actual = await colors();
        assert.equal(actual.thumb, 'rgb(255, 255, 255)');
        assert.equal(actual.mark, 'rgb(255, 255, 255)');
        assert.equal(actual.particle, 'rgb(255, 255, 255)');
        assert.notEqual(actual.gradient, 'none');
        presetFills.add(actual.base);
        presetPeaks.add(actual.peak);
        const screenshot = await page
          .locator('.reasoning-slider-popover')
          .screenshot({ path: resolve(`artifacts/reasoning-color-${id}.png`) });
        previews.push({
          label: name,
          image: `data:image/png;base64,${screenshot.toString('base64')}`,
        });
        assert.equal(
          (await page.evaluate(() => window.limea.getAppearanceSettings())).accentColorId,
          id,
        );
        await page.keyboard.press('Escape');
      }
      assert.equal(presetFills.size, 6, '每种重点色都改变普通填充');
      assert.equal(presetPeaks.size, 6, '最高档不再统一使用固定蓝色');

      for (const [hex, name] of [
        ['#68ca80', '参考绿'],
        ['#1b2a4a', '深蓝'],
        ['#fff8e0', '浅米色'],
        ['#00ff00', '高彩度绿'],
        ['#000000', '纯黑'],
        ['#ffffff', '纯白'],
        ['#808080', '中灰'],
      ] as const) {
        await openAppearance(page);
        await page.getByRole('button', { name: '自定义重点色', exact: true }).click();
        await page.getByRole('textbox', { name: '自定义重点色', exact: true }).fill(hex);
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: '返回工作区', exact: true }).click();
        await openSlider();
        const actual = await colors();
        const channels = actual.base.match(/^oklch\(([\d.]+)\s+([\d.e+-]+)/);
        assert.ok(channels, actual.base);
        assert.ok(Number(channels[1]) >= 0.619 && Number(channels[1]) <= 0.821, '普通填充亮度受限');
        assert.ok(Number(channels[2]) <= 0.181, '普通填充彩度受限');
        assert.notEqual(actual.base, actual.peak, '最高档保留明暗或色相变化');
        assert.equal(actual.thumb, 'rgb(255, 255, 255)');
        assert.equal(actual.mark, 'rgb(255, 255, 255)');
        assert.equal(actual.particle, 'rgb(255, 255, 255)');
        if (['#000000', '#ffffff', '#808080'].includes(hex)) {
          for (const rgb of [actual.basePixel, actual.peakPixel])
            assert.ok(Math.max(...rgb) - Math.min(...rgb) <= 2, '灰色不产生彩色色相');
        }
        const screenshot = await page.locator('.reasoning-slider-popover').screenshot();
        previews.push({
          label: `${name} ${hex}`,
          image: `data:image/png;base64,${screenshot.toString('base64')}`,
        });
        await page.keyboard.press('Escape');
      }

      // 配色图仅排版真实桌面截图，便于一起检查各组渐变。
      await page.evaluate((items) => {
        const sheet = document.createElement('div');
        sheet.id = 'reasoning-color-proof';
        sheet.style.cssText =
          'position:fixed;inset:0 auto auto 0;z-index:999999;display:grid;grid-template-columns:repeat(3,288px);gap:18px;padding:24px;background:#171717;color:#eee;font:14px sans-serif';
        for (const item of items) {
          const card = document.createElement('div');
          const label = document.createElement('p');
          label.textContent = item.label;
          label.style.margin = '0 0 8px';
          const image = document.createElement('img');
          image.src = item.image;
          image.style.cssText = 'display:block;width:288px';
          card.append(label, image);
          sheet.append(card);
        }
        document.body.appendChild(sheet);
      }, previews);
      await page
        .locator('#reasoning-color-proof')
        .screenshot({ path: resolve('artifacts/reasoning-accent-palettes.png') });
      await page.locator('#reasoning-color-proof').evaluate((element) => element.remove());

      // 通过真实设置保存，重启后仍由同一重点色推导，而非靠滑块组件缓存颜色。
      await openAppearance(page);
      await page.getByRole('button', { name: '自定义重点色', exact: true }).click();
      await page.getByRole('textbox', { name: '自定义重点色', exact: true }).fill('#68ca80');
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: '返回工作区', exact: true }).click();
      await openSlider();
      const beforeRestart = await colors();
      await application.close();
      current = await launch(userData);
      application = current.application;
      page = current.page;
      page.on('pageerror', (error) => errors.push(error.message));
      await openSlider();
      assert.deepEqual(await colors(), beforeRestart);
      await page.keyboard.press('Escape');
      await openAppearance(page);
      await page.getByRole('button', { name: '恢复全部外观默认值', exact: true }).click();
      await assertDefaultOverrides(page);
      await page.getByRole('button', { name: '返回工作区', exact: true }).click();
      await openSlider();
      const reset = await colors();
      assert.ok(presetFills.has(reset.base));
      assert.equal(reset.peak, 'rgb(59, 157, 232)');
      assert.deepEqual(errors, []);
    } finally {
      await application?.close();
      assert.equal(resolve(dirname(userData)), resolve(tmpdir()));
      assert.ok(basename(userData).startsWith('limea-reasoning-colors-'));
      await rm(userData, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    }
  },
);

test('旧保存回包不覆盖新编辑或恢复默认，保存失败回退最后成功值', { timeout: 60_000 }, async () => {
  const userData = await mkdtemp(join(tmpdir(), 'limea-appearance-race-'));
  let application: ElectronApplication | undefined;
  try {
    const current = await launch(userData);
    application = current.application;
    const page = current.page;
    await openAppearance(page);
    await application.evaluate(({ ipcMain }, channel) => {
      const state = globalThis as typeof globalThis & { appearanceSaveProbe: SaveProbe };
      state.appearanceSaveProbe = { calls: [], fail: false };
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (_event, input: AppearanceSettings) => {
        const probe = state.appearanceSaveProbe;
        probe.calls.push(input);
        if (probe.fail) throw new Error('appearance-test-save-failed');
        if ([1, 3].includes(probe.calls.length)) {
          return new Promise((resolve) => {
            probe.release = () => resolve(input);
          });
        }
        return input;
      });
    }, DESKTOP_IPC.saveAppearanceSettings);
    const waitForCalls = async (count: number) => {
      const deadline = Date.now() + 5000;
      while (true) {
        const actual = await application!.evaluate(
          () =>
            (globalThis as typeof globalThis & { appearanceSaveProbe: SaveProbe })
              .appearanceSaveProbe.calls.length,
        );
        if (actual >= count) {
          assert.equal(actual, count);
          return;
        }
        assert.ok(Date.now() < deadline, `等待第 ${count} 次外观保存超时`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    const release = () =>
      application!.evaluate(() => {
        (
          globalThis as typeof globalThis & { appearanceSaveProbe: SaveProbe }
        ).appearanceSaveProbe.release?.();
      });
    await page.getByRole('button', { name: '面板底色', exact: true }).click();
    const input = page.getByRole('textbox', { name: '面板底色', exact: true });
    await input.fill('#20304a');
    await waitForCalls(1);
    await input.fill('#405060');
    await release();
    // 回包必须在第二次编辑的 400ms 保存前到达，才能覆盖原有竞态。
    await page.waitForTimeout(100);
    assert.equal(await input.inputValue(), '#405060');
    await page.getByRole('button', { name: '恢复默认', exact: true }).click();
    await waitForCalls(2);
    assert.equal(await input.inputValue(), '#121314');

    await input.fill('#607080');
    await waitForCalls(3);
    await page.getByRole('button', { name: '恢复默认', exact: true }).click();
    await waitForCalls(4);
    await release();
    await page.waitForTimeout(100);
    assert.equal(await input.inputValue(), '#121314');
    await application.evaluate(() => {
      (
        globalThis as typeof globalThis & { appearanceSaveProbe: SaveProbe }
      ).appearanceSaveProbe.fail = true;
    });
    await input.fill('#8090a0');
    await page.getByRole('status').filter({ hasText: '外观设置保存失败' }).waitFor();
    assert.equal(await input.inputValue(), '#121314');
    await assertDefaultOverrides(page);
    await page.keyboard.press('Escape');
    await page.getByRole('combobox', { name: '明暗主题' }).click();
    await page.getByRole('option', { name: '浅色', exact: true }).click();
    await page.getByRole('status').filter({ hasText: '外观设置保存失败' }).waitFor();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    assert.equal(await page.getByRole('combobox', { name: '明暗主题' }).innerText(), '深色');
    await page.getByRole('radio', { name: 'GPT', exact: true }).click();
    await page.getByRole('radio', { name: 'DeepSeek', checked: true }).waitFor();
    await page.locator('.app-titlebar [data-app-icon="DeepSeek"]:visible').waitFor();

    await page.getByRole('button', { name: '返回工作区', exact: true }).click();
    await application.evaluate(() => {
      const probe = (globalThis as typeof globalThis & { appearanceSaveProbe: SaveProbe })
        .appearanceSaveProbe;
      probe.fail = false;
      probe.calls = [];
    });
    await selectProfileTheme(page, '深色', '浅色');
    await waitForCalls(1);
    await selectProfileTheme(page, '浅色', '深色', true);
    await waitForCalls(2);
    await release();
    await page.waitForTimeout(100);
    await openProfileTheme(page, '深色');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    await application.evaluate(() => {
      (
        globalThis as typeof globalThis & { appearanceSaveProbe: SaveProbe }
      ).appearanceSaveProbe.fail = true;
    });
    await openProfileTheme(page, '深色');
    await page.getByRole('menuitemradio', { name: '浅色', exact: true }).click();
    await waitForCalls(3);
    await page.getByRole('alert').filter({ hasText: '外观设置保存失败' }).waitFor();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await openProfileTheme(page, '深色');
    await page.getByRole('menuitemradio', { name: '手账', exact: true }).click();
    await waitForCalls(4);
    await page.waitForFunction(
      () =>
        document.documentElement.dataset.theme === 'dark' &&
        !document.documentElement.hasAttribute('data-scrapbook'),
    );
    await assertDefaultOverrides(page);
    assert.equal(await page.locator('.sidebar-actions img.scrapbook-icon').count(), 0);
    await openProfileTheme(page, '深色');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
  } finally {
    if (application) await application.close();
    assert.ok(
      resolve(userData).startsWith(resolve(tmpdir()) + '/') ||
        resolve(userData).startsWith(resolve(tmpdir()) + '\\'),
    );
    await rm(userData, { recursive: true, force: true });
  }
});

test(
  '主题读取失败时禁止选择，重试读取后可直接切换并保留其他外观',
  { timeout: 60_000 },
  async () => {
    const userData = await mkdtemp(join(tmpdir(), 'limea-theme-menu-read-'));
    let application: ElectronApplication | undefined;
    try {
      const filePath = join(userData, 'settings', 'appearance.json');
      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(filePath, '{"colorScheme":"invalid"}');
      const current = await launch(userData);
      application = current.application;
      const page = current.page;
      await page.getByRole('alert').filter({ hasText: '外观设置读取失败' }).waitFor();
      await openProfileTheme(page, '深色');
      for (const name of ['深色', '浅色'])
        assert.equal(
          await page.getByRole('menuitemradio', { name, exact: true }).isEnabled(),
          false,
        );
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      assert.equal(await readFile(filePath, 'utf8'), '{"colorScheme":"invalid"}');

      const restored: AppearanceSettings = {
        ...DEFAULT_APPEARANCE_SETTINGS,
        colorScheme: 'light',
        accentColorId: 'custom',
        customAccentColor: '#546b40',
        panelColor: '#20304a',
      };
      await writeFile(filePath, JSON.stringify(restored));
      await page.getByRole('button', { name: '重新读取外观设置', exact: true }).click();
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
      await selectProfileTheme(page, '浅色', '深色');
      const expected: AppearanceSettings = { ...restored, colorScheme: 'dark' };
      await waitForSettings(page, expected);
      assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), expected);
    } finally {
      await application?.close();
      assert.equal(resolve(dirname(userData)), resolve(tmpdir()));
      assert.ok(basename(userData).startsWith('limea-theme-menu-read-'));
      await rm(userData, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    }
  },
);
