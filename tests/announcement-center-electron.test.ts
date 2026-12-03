import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

declare const window: Window & { limea: DesktopApi };

const zhMarkdown = [
  '# 工作区公告',
  '',
  '- 第一条说明',
  '',
  '| 内容 | 状态 |',
  '| --- | --- |',
  '| 公告 | 可读 |',
  '',
  '```text',
  'LimeA 公告正文',
  '```',
  '',
  '[查看详情](https://example.invalid/announcements)',
  '',
  '![公告配图](https://example.invalid/unloaded.png)',
  '',
  ...Array.from({ length: 45 }, (_, index) => `- 长正文排版验证第 ${index + 1} 条`),
].join('\n');
const enMarkdown = '# Workspace notice\n\n- English announcement';

test('个人菜单用独立弹窗渲染双语公告并持久确认已读', { timeout: 60_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-announcement-center-'));
  const settings = join(directory, 'settings');
  const cachePath = join(settings, 'announcements.json');
  const checksum = (markdown: string) => createHash('sha256').update(markdown).digest('hex');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: directory,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const launch = () =>
    electron.launch({
      executablePath: createRequire(import.meta.url)('electron') as string,
      args: [resolve(process.env.LIMEA_TEST_APP_DIR ?? '.')],
      env,
    });
  let application: ElectronApplication | undefined;
  try {
    await mkdir(settings);
    await writeFile(
      cachePath,
      JSON.stringify({
        schemaVersion: 1,
        source: 'github',
        manifest: {
          schemaVersion: 1,
          revision: 1,
          noticeRevision: 1,
          sha256: { 'zh-CN': checksum(zhMarkdown), 'en-US': checksum(enMarkdown) },
        },
        documents: {
          'zh-CN': Buffer.from(zhMarkdown).toString('base64'),
          'en-US': Buffer.from(enMarkdown).toString('base64'),
        },
        fetchedAt: new Date().toISOString(),
        lastReadNoticeRevision: 0,
      }),
      'utf8',
    );
    application = await launch();
    const externalUrls = await application.evaluateHandle(({ shell }) => {
      const urls: string[] = [];
      shell.openExternal = async (url) => {
        urls.push(url);
      };
      return urls;
    });
    const page = await application.firstWindow();
    page.setDefaultTimeout(10_000);
    await page.waitForURL((url) => url.protocol === 'file:');
    await page.evaluate(() => localStorage.setItem('limea.language', 'zh-CN'));
    await page.reload();
    await page.waitForFunction(async () => (await window.limea.getAnnouncementState()).unread);

    const workspace = page.locator('.workspace-root:visible');
    const profileMenu = workspace.getByRole('button', { name: '用户菜单', exact: true });
    await profileMenu.click();
    const news = page.getByRole('menuitem', { name: /^消息/ });
    await news.locator('.sidebar-profile-menu-dot').waitFor();
    await news.press('Enter');

    const dialog = page.getByRole('dialog', { name: '消息中心', exact: true });
    await dialog.getByRole('heading', { name: '工作区公告' }).waitFor();
    await dialog.getByRole('cell', { name: '可读' }).waitFor();
    await dialog.locator('pre').filter({ hasText: 'LimeA 公告正文' }).waitFor();
    const body = dialog.getByRole('region', { name: '公告正文' });
    assert.ok(await body.evaluate((element) => element.scrollHeight > element.clientHeight));
    assert.equal(await dialog.getByRole('img').count(), 0);
    await dialog.getByRole('link', { name: '查看详情' }).click();
    assert.deepEqual(await externalUrls.jsonValue(), ['https://example.invalid/announcements']);
    await page.waitForFunction(async () => !(await window.limea.getAnnouncementState()).unread);
    const cached = JSON.parse(await readFile(cachePath, 'utf8')) as {
      lastReadNoticeRevision: number;
    };
    assert.equal(cached.lastReadNoticeRevision, 1);

    const close = dialog.getByRole('button', { name: '关闭消息中心' });
    const closePosition = await close.boundingBox();
    const scrollTop = await body.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      return element.scrollTop;
    });
    assert.ok(scrollTop > 0);
    await page.evaluate(() => window.limea.refreshAnnouncements());
    assert.equal(await body.evaluate((element) => element.scrollTop), scrollTop);
    assert.deepEqual(await close.boundingBox(), closePosition);

    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await page.waitForFunction(
      () => document.activeElement?.getAttribute('aria-label') === '用户菜单',
    );

    await page.evaluate(() => localStorage.setItem('limea.language', 'en-US'));
    await page.reload();
    const modeSwitch = workspace.locator('.cy-mode-switch');
    await modeSwitch.getByText('Team', { exact: true }).click();
    const team = page.locator('[data-conversation-mode="team"]:visible');
    await team.getByRole('textbox', { name: 'Company name' }).fill('Announcement QA');
    await team.getByRole('button', { name: 'Create company' }).click();
    const invite = page.getByRole('dialog', { name: 'Invite members', exact: true });
    await invite.waitFor();
    await page.keyboard.press('Escape');
    await invite.waitFor({ state: 'hidden' });
    await team.getByRole('button', { name: 'User menu', exact: true }).click();
    const englishNews = page.getByRole('menuitem', { name: 'News', exact: true });
    assert.equal(await englishNews.locator('.sidebar-profile-menu-dot').count(), 0);
    await englishNews.click();
    await page.getByRole('dialog').getByRole('heading', { name: 'Workspace notice' }).waitFor();
    await application.close();
    application = await launch();
    const reopened = await application.firstWindow();
    await reopened.waitForFunction(async () => {
      const snapshot = await window.limea.getAnnouncementState();
      return snapshot.content?.noticeRevision === 1 && !snapshot.unread;
    });
  } finally {
    await application?.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  }
});
