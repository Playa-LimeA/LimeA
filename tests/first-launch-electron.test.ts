import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import type { CompleteFirstLaunchInput } from '../src/shared/contracts/first-launch.ts';
import { DEFAULT_USER_PROFILE } from '../src/shared/contracts/user-profile.ts';

declare const window: Window & { limea: DesktopApi };

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const executablePath: string = createRequire(import.meta.url)('electron');
const avatarPath = join(project, 'tests', 'fixtures', 'test-image.png');

async function launch(userData: string) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: userData,
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const application = await electron.launch({ executablePath, args: [project], env });
  try {
    const page = await application.firstWindow();
    await page.evaluate(async () => {
      const ready = Promise.withResolvers<void>();
      const accept = (state: { phase: string }) => {
        if (state.phase === 'shell-ready') ready.resolve();
        else if (['failed', 'quitting'].includes(state.phase))
          ready.reject(new Error('宿主未就绪'));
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
    return { application, page };
  } catch (error) {
    await application.close();
    throw error;
  }
}

async function chooseAvatar({
  application,
  page,
}: {
  application: ElectronApplication;
  page: Page;
}) {
  await application.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, avatarPath);
  const avatar = await page.evaluate(() => window.limea.chooseFirstLaunchAvatar());
  assert.ok(avatar.status === 'selected', `头像选择返回 ${avatar.status}`);
  assert.match(avatar.avatarUrl, /^data:image\/png;base64,/);
  return avatar;
}

async function addMemoryModel(page: Page) {
  return page.evaluate(async () => {
    const channel = (await window.limea.listModelServices())
      .flatMap((vendor) => vendor.channels)
      .find((item) => item.providerId === 'deepseek')!;
    const offeringId = channel.defaultOfferingId;
    const result = await window.limea.saveModelSettings({
      name: 'First-launch memory test',
      providerId: channel.providerId,
      protocol: 'chat-completions',
      defaultOfferingId: offeringId,
      models: [{ offeringId, settings: {} }],
      apiKey: 'test-only',
      baseURL: 'http://127.0.0.1:1',
    });
    const profile = result.profiles.find((item) => item.name === 'First-launch memory test')!;
    return { profileId: profile.profileId, offeringId };
  });
}

async function switchInterfaceLanguage(page: Page, locale: 'zh-CN' | 'en-US') {
  await page.locator('button.sidebar-profile').click();
  const language = page.getByRole('menuitem', { name: /^(界面语言|Interface language)/ });
  await language.focus();
  await language.press('ArrowRight');
  const option = page.getByRole('menuitemradio', {
    name: locale === 'zh-CN' ? /^(简体中文|Simplified Chinese)$/ : 'English',
    exact: true,
  });
  await option.focus();
  await option.press('Enter');
  await page.waitForFunction((expected) => document.documentElement.lang === expected, locale);
}

test('首次配置跨重启保留待完成状态，提交后从各设置入口读回结果', { timeout: 90_000 }, async () => {
  const userData = await mkdtemp(join(tmpdir(), 'limea-first-launch-'));
  let current: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    current = await launch(userData);
    assert.deepEqual(await current.page.evaluate(() => window.limea.getFirstLaunchState()), {
      status: 'pending',
    });
    assert.deepEqual(
      await current.page.evaluate(() => window.limea.getCharacterMarketPreferences()),
      { source: 'github' },
    );
    const draft = await chooseAvatar(current);
    assert.equal(await current.page.evaluate(() => window.limea.getUserAvatar()), null);
    assert.deepEqual(
      await current.page.evaluate(() =>
        window.limea.completeFirstLaunch({ profile: { nickname: 'x'.repeat(65) } }),
      ),
      { ok: false, code: 'first-launch-invalid-input' },
    );
    assert.deepEqual(
      await current.page.evaluate(() =>
        window.limea.completeFirstLaunch({
          marketSource: 'mirror',
        } as unknown as CompleteFirstLaunchInput),
      ),
      { ok: false, code: 'first-launch-invalid-input' },
    );
    assert.deepEqual(
      await current.page.evaluate(() => window.limea.getCharacterMarketPreferences()),
      { source: 'github' },
    );
    assert.deepEqual(
      await current.page.evaluate(() =>
        window.limea.completeFirstLaunch({
          interfaceLanguage: 'ja-JP',
        } as unknown as CompleteFirstLaunchInput),
      ),
      { ok: false, code: 'first-launch-invalid-input' },
    );
    assert.deepEqual(await current.page.evaluate(() => window.limea.getFirstLaunchState()), {
      status: 'pending',
    });
    await current.application.close();
    current = undefined;

    current = await launch(userData);
    const { page } = current;
    assert.deepEqual(await page.evaluate(() => window.limea.getFirstLaunchState()), {
      status: 'pending',
    });
    assert.deepEqual(
      await page.evaluate(
        (token) => window.limea.completeFirstLaunch({ avatar: { action: 'use', token } }),
        draft.avatarToken,
      ),
      { ok: false, code: 'first-launch-avatar-expired' },
    );
    assert.deepEqual(
      await page.evaluate(() =>
        window.limea.completeFirstLaunch({
          memory: {
            enabled: true,
            modelSelection: { profileId: 'missing-profile', offeringId: 'missing-model' },
          },
        }),
      ),
      { ok: false, code: 'memory-connection-changed' },
    );
    assert.deepEqual(await page.evaluate(() => window.limea.getFirstLaunchState()), {
      status: 'pending',
    });

    // 首次配置只修改它所管理的字段，保留从原有设置入口保存的城市和主题。
    await page.evaluate(async () => {
      await window.limea.saveUserProfile({
        ...(await window.limea.getUserProfile()),
        defaultCity: '杭州',
      });
      await window.limea.saveAppearanceSettings({
        ...(await window.limea.getAppearanceSettings()),
        colorScheme: 'light',
      });
    });
    const modelSelection = await addMemoryModel(page);
    const avatar = await chooseAvatar(current);
    await page.locator('button.sidebar-profile').waitFor();
    const originalLanguage = await page.evaluate(() => document.documentElement.lang);
    assert.ok(originalLanguage === 'zh-CN' || originalLanguage === 'en-US');
    const interfaceLanguage = originalLanguage === 'zh-CN' ? 'en-US' : 'zh-CN';
    assert.deepEqual(
      await page.evaluate(
        ({ token, modelSelection, interfaceLanguage, replyLanguage }) =>
          window.limea.completeFirstLaunch({
            interfaceLanguage,
            profile: {
              nickname: '  小林  ',
              callPreference: '林同学',
              gender: 'female',
              replyLanguage,
            },
            appearance: { processDensity: 'detailed', processAnimation: 'ring' },
            avatar: { action: 'use', token },
            permissionMode: 'request',
            marketSource: 'gitcode',
            memory: { enabled: true, modelSelection },
          }),
        {
          token: avatar.avatarToken,
          modelSelection,
          interfaceLanguage,
          replyLanguage: originalLanguage,
        } as const,
      ),
      { ok: true, value: { status: 'completed', interfaceLanguage } },
    );
    await current.application.close();
    current = undefined;

    current = await launch(userData);
    await current.page.locator('button.sidebar-profile').waitFor();
    await current.page.waitForFunction(
      (expected) => document.documentElement.lang === expected,
      interfaceLanguage,
    );
    const settings = await current.page.evaluate(async () => ({
      state: await window.limea.getFirstLaunchState(),
      profile: await window.limea.getUserProfile(),
      avatar: await window.limea.getUserAvatar(),
      appearance: await window.limea.getAppearanceSettings(),
      permission: (await window.limea.getCommandSettings()).defaultPermissionMode,
      market: await window.limea.getCharacterMarketPreferences(),
      memory: (await window.limea.memory.getOverview()).settings,
    }));
    assert.deepEqual(settings.state, { status: 'completed', interfaceLanguage });
    assert.deepEqual(settings.profile, {
      ...DEFAULT_USER_PROFILE,
      nickname: '小林',
      callPreference: '林同学',
      gender: 'female',
      replyLanguage: originalLanguage,
      defaultCity: '杭州',
    });
    assert.equal(settings.avatar, avatar.avatarUrl);
    assert.equal(settings.appearance.colorScheme, 'light');
    assert.equal(settings.appearance.processDensity, 'detailed');
    assert.equal(settings.appearance.processAnimation, 'ring');
    assert.equal(settings.permission, 'request');
    assert.deepEqual(settings.market, { source: 'gitcode' });
    assert.equal(settings.memory.enabled, true);
    assert.deepEqual(settings.memory.modelSelection, modelSelection);

    assert.deepEqual(
      await current.page.evaluate(() =>
        window.limea.completeFirstLaunch({ marketSource: 'github' }),
      ),
      { ok: true, value: { status: 'completed', interfaceLanguage } },
    );
    assert.deepEqual(
      await current.page.evaluate(() => window.limea.getCharacterMarketPreferences()),
      { source: 'gitcode' },
    );
    assert.deepEqual(
      await current.page.evaluate(() =>
        window.limea.saveCharacterMarketPreferences({ source: 'github' }),
      ),
      { source: 'github' },
    );
    await switchInterfaceLanguage(current.page, originalLanguage);
    await current.application.close();
    current = undefined;

    current = await launch(userData);
    await current.page.locator('button.sidebar-profile').waitFor();
    assert.equal(
      await current.page.evaluate(() => document.documentElement.lang),
      originalLanguage,
    );
    assert.equal(
      await current.page.evaluate(async () => (await window.limea.getUserProfile()).replyLanguage),
      originalLanguage,
    );
    assert.deepEqual(
      await current.page.evaluate(() => window.limea.getCharacterMarketPreferences()),
      { source: 'github' },
    );
  } finally {
    await current?.application.close();
    assert.ok(userData.startsWith(join(tmpdir(), 'limea-first-launch-')));
    await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('已有安装保留设置，首次配置入口不会覆盖资料', { timeout: 45_000 }, async () => {
  const userData = await mkdtemp(join(tmpdir(), 'limea-first-launch-existing-'));
  let current: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    const { openDatabase } =
      await import('../out/storage/infrastructure/database/open-database.js');
    const database = await openDatabase({
      databasePath: join(userData, 'storage', 'limea.sqlite'),
      migrationsDirectory: join(project, 'src', 'infrastructure', 'database', 'migrations'),
    });
    database.close();
    const profile = { ...DEFAULT_USER_PROFILE, nickname: '原有昵称' };
    await mkdir(join(userData, 'settings'), { recursive: true });
    await writeFile(join(userData, 'settings', 'user-profile.json'), JSON.stringify(profile));

    current = await launch(userData);
    assert.deepEqual(
      await current.page.evaluate(async () => ({
        initial: await window.limea.getFirstLaunchState(),
        complete: await window.limea.completeFirstLaunch({ profile: { nickname: '尝试覆盖' } }),
        skip: await window.limea.skipFirstLaunch(),
        profile: await window.limea.getUserProfile(),
      })),
      {
        initial: { status: 'existing' },
        complete: { ok: true, value: { status: 'existing' } },
        skip: { ok: true, value: { status: 'existing' } },
        profile,
      },
    );
  } finally {
    await current?.application.close();
    assert.ok(userData.startsWith(join(tmpdir(), 'limea-first-launch-existing-')));
    await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
