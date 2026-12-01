import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { DEFAULT_APPEARANCE_SETTINGS } from '../src/shared/contracts/appearance.ts';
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
  delete env.LIMEA_SKIP_FIRST_LAUNCH;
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

async function writeMemoryModel(application: ElectronApplication, userData: string) {
  const profileId = 'first-launch-memory-test';
  const offeringId = 'deepseek/deepseek-v4-pro';
  const encryptedApiKey = await application.evaluate(({ safeStorage }) =>
    safeStorage.encryptString('test-only').toString('base64'),
  );
  const settingsDirectory = join(userData, 'settings');
  await mkdir(settingsDirectory, { recursive: true });
  await writeFile(
    join(settingsDirectory, 'model-profile.json'),
    JSON.stringify({
      version: 4,
      activeProfileId: null,
      activeOfferingId: null,
      profiles: [
        {
          profileId,
          name: 'First-launch memory test',
          providerId: 'deepseek',
          protocol: 'chat-completions',
          defaultOfferingId: offeringId,
          models: [{ offeringId, settings: {} }],
          encryptedApiKey,
          baseURL: 'http://127.0.0.1:1',
        },
      ],
    }),
  );
  return { profileId, offeringId };
}

async function waitForMainWindow(application: ElectronApplication): Promise<Page> {
  const page = await application.waitForEvent('window');
  await page.locator('button.sidebar-profile').waitFor();
  return page;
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
    assert.equal(new URL(current.page.url()).searchParams.get('surface'), 'first-launch');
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
    const modelSelection = await writeMemoryModel(current.application, userData);
    await current.application.close();
    current = undefined;

    // 保留首次配置范围之外的城市和主题。引导窗口只通过受限接口读取已有设置。
    await writeFile(
      join(userData, 'settings', 'user-profile.json'),
      JSON.stringify({ ...DEFAULT_USER_PROFILE, defaultCity: '杭州' }),
    );
    await writeFile(
      join(userData, 'settings', 'appearance.json'),
      JSON.stringify({
        ...DEFAULT_APPEARANCE_SETTINGS,
        colorScheme: 'light',
        processDensity: 'compact',
      }),
    );
    current = await launch(userData);
    const { page } = current;
    assert.deepEqual(await page.evaluate(() => window.limea.getFirstLaunchState()), {
      status: 'pending',
    });
    assert.equal(
      (await page.evaluate(() => window.limea.getAppearanceSettings())).processDensity,
      'compact',
    );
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

    const avatar = await chooseAvatar(current);
    await page.locator('#app > *').first().waitFor({ state: 'attached' });
    const originalLanguage = await page.evaluate(() => document.documentElement.lang);
    assert.ok(originalLanguage === 'zh-CN' || originalLanguage === 'en-US');
    const interfaceLanguage = originalLanguage === 'zh-CN' ? 'en-US' : 'zh-CN';
    const [mainPage, result] = await Promise.all([
      waitForMainWindow(current.application),
      page.evaluate(
        ({ token, modelSelection, interfaceLanguage, replyLanguage }) =>
          window.limea.completeFirstLaunch({
            interfaceLanguage,
            profile: {
              nickname: '  小林  ',
              callPreference: '林同学',
              gender: 'female',
              replyLanguage,
            },
            appearance: { processDensity: 'standard', processAnimation: 'ring' },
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
      page.waitForEvent('close'),
    ]);
    assert.deepEqual(result, { ok: true, value: { status: 'completed', interfaceLanguage } });
    assert.notEqual(new URL(mainPage.url()).searchParams.get('surface'), 'first-launch');
    assert.deepEqual(await mainPage.evaluate(() => window.limea.getFirstLaunchState()), {
      status: 'completed',
      interfaceLanguage,
    });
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
    assert.equal(settings.appearance.processDensity, 'standard');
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
    assert.notEqual(new URL(current.page.url()).searchParams.get('surface'), 'first-launch');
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

const button = (page: Page, name: RegExp) => page.getByRole('button', { name });
const STEP_NEXT = /^(下一步|Next)$/;
const FINISH = /^(完成|Finish)$/;

async function waitForWelcome(page: Page) {
  await page.locator('.first-launch-root[data-step="welcome"]').waitFor();
}

/** 等待主窗口出现并显示工作区，同时确认引导窗口已关闭。 */
async function handOffToWorkspace(
  application: ElectronApplication,
  guide: Page,
  action: () => Promise<void>,
) {
  const [mainPage] = await Promise.all([
    waitForMainWindow(application),
    guide.waitForEvent('close'),
    action(),
  ]);
  assert.notEqual(new URL(mainPage.url()).searchParams.get('surface'), 'first-launch');
  return mainPage;
}

test('引导窗口：重启仍显示欢迎页，跳过后进入工作区且不再出现', { timeout: 90_000 }, async () => {
  const userData = await mkdtemp(join(tmpdir(), 'limea-first-launch-skip-'));
  let current: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    current = await launch(userData);
    await waitForWelcome(current.page);
    assert.equal(await current.page.locator('.first-launch-window-view').count(), 1);
    await current.page.getByRole('heading', { name: 'LimeA' }).waitFor();
    assert.equal(
      await current.page.locator('.first-launch-rail [aria-current="step"]').textContent(),
      await current.page.evaluate(() =>
        document.documentElement.lang === 'zh-CN' ? '出发' : 'Depart',
      ),
    );
    await current.application.close();
    current = undefined;

    current = await launch(userData);
    await waitForWelcome(current.page);
    // 进入第一步再跳过：任一步都能结束首次配置。
    await button(current.page, /^(配置基础项|Set up basics)$/).click();
    await current.page.locator('.first-launch-root[data-step="profile"]').waitFor();
    const guide = current.page;
    await handOffToWorkspace(current.application, guide, () =>
      button(guide, /^(跳过|Skip)$/).click(),
    );
    await current.application.close();
    current = undefined;

    current = await launch(userData);
    await current.page.locator('button.sidebar-profile').waitFor();
    assert.deepEqual(await current.page.evaluate(() => window.limea.getFirstLaunchState()), {
      status: 'skipped',
    });
    assert.equal(
      (await current.page.evaluate(() => window.limea.getAppearanceSettings())).processDensity,
      'standard',
    );
  } finally {
    await current?.application.close();
    assert.ok(userData.startsWith(join(tmpdir(), 'limea-first-launch-skip-')));
    await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test(
  '引导窗口：分步填写并完成，失效模型回到记忆步骤提示重新选择',
  { timeout: 120_000 },
  async () => {
    const userData = await mkdtemp(join(tmpdir(), 'limea-first-launch-form-'));
    let current: Awaited<ReturnType<typeof launch>> | undefined;
    try {
      // 引导窗口不能写模型设置；先启动一次写入模型档案再重启。
      current = await launch(userData);
      await writeMemoryModel(current.application, userData);
      await current.application.close();
      current = undefined;

      current = await launch(userData);
      const { application, page } = current;
      await waitForWelcome(page);
      await button(page, /^(配置基础项|Set up basics)$/).click();

      // 第 1 步：关于你
      await application.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
      }, avatarPath);
      await button(page, /^(选择头像|Choose avatar)$/).click();
      await page.locator('.first-launch-identity img').waitFor();
      assert.equal(await page.evaluate(() => window.limea.getUserAvatar()), null);
      await page.locator('#first-launch-nickname').fill('小林');
      await page.locator('#first-launch-call-preference').fill('林同学');
      await button(page, STEP_NEXT).click();

      // 第 2 步：界面。返回上一步后草稿仍在。
      await page.locator('.first-launch-root[data-step="interface"]').waitFor();
      await button(page, /^(上一步|Back)$/).click();
      assert.equal(await page.locator('#first-launch-nickname').inputValue(), '小林');
      await button(page, STEP_NEXT).click();
      const densityLabels =
        (await page.evaluate(() => document.documentElement.lang)) === 'zh-CN'
          ? (['精简', '标准', '详细'] as const)
          : (['Compact', 'Standard', 'Detailed'] as const);
      const densityName = /^(模型工作过程|Model work process)$/;
      const firstLaunchDensity = page.getByRole('combobox', { name: densityName });
      await firstLaunchDensity.getByText(densityLabels[1], { exact: true }).waitFor();
      await firstLaunchDensity.click();
      const firstLaunchDensityOptions = page.getByRole('listbox').getByRole('option');
      await firstLaunchDensityOptions.last().waitFor();
      assert.deepEqual(await firstLaunchDensityOptions.allTextContents(), [...densityLabels]);
      await page.getByRole('option', { name: densityLabels[2], exact: true }).click();
      await page.getByRole('radio', { name: /^(莫比乌斯环|Möbius loop)$/ }).click();
      await button(page, STEP_NEXT).click();

      // 第 3 步：工作方式
      await page.locator('.first-launch-root[data-step="work"]').waitFor();
      const permission = page.getByRole('combobox', { name: /^(默认权限档位|Default permission)/ });
      await page.waitForFunction(
        () =>
          !document.querySelector<HTMLButtonElement>('[aria-labelledby="first-launch-permission"]')
            ?.disabled,
      );
      await permission.click();
      await page.getByRole('option', { name: /^(请求审批|Request approval)$/ }).click();
      await button(page, STEP_NEXT).click();

      // 第 4 步：记忆。删除模型文件让所选模型失效，验证提示后关闭记忆完成。
      await page.locator('.first-launch-root[data-step="memory"]').waitFor();
      await page.locator('#first-launch-memory-enabled').click();
      await page.getByRole('combobox', { name: /^(整理模型|Organization model)/ }).click();
      await page.getByRole('option').first().click();
      await rm(join(userData, 'settings', 'model-profile.json'));
      await button(page, FINISH).click();
      await page.locator('.first-launch-field-error[role="alert"]').waitFor();
      assert.equal(await page.locator('.first-launch-root').getAttribute('data-step'), 'memory');
      assert.deepEqual(await page.evaluate(() => window.limea.getFirstLaunchState()), {
        status: 'pending',
      });
      await page.locator('#first-launch-memory-enabled').click();
      const mainPage = await handOffToWorkspace(application, page, () =>
        button(page, FINISH).click(),
      );

      const settings = await mainPage.evaluate(async () => ({
        state: await window.limea.getFirstLaunchState(),
        profile: await window.limea.getUserProfile(),
        avatar: await window.limea.getUserAvatar(),
        appearance: await window.limea.getAppearanceSettings(),
        permission: (await window.limea.getCommandSettings()).defaultPermissionMode,
        memory: (await window.limea.memory.getOverview()).settings.enabled,
      }));
      assert.deepEqual(settings.state, { status: 'completed' });
      assert.equal(settings.profile.nickname, '小林');
      assert.equal(settings.profile.callPreference, '林同学');
      assert.match(settings.avatar ?? '', /^data:image\/png;base64,/);
      assert.equal(settings.appearance.processDensity, 'detailed');
      assert.equal(settings.appearance.processAnimation, 'mobius');
      assert.equal(settings.permission, 'request');
      assert.equal(settings.memory, false);
      await mainPage.locator('.sidebar-profile img').waitFor();

      await button(mainPage, /^(打开设置|Open settings)$/)
        .first()
        .click();
      await button(mainPage, /^(外观|Appearance)$/).click();
      const settingsDensity = mainPage.getByRole('combobox', { name: densityName });
      await settingsDensity.getByText(densityLabels[2], { exact: true }).waitFor();
      await settingsDensity.click();
      const settingsDensityOptions = mainPage.getByRole('listbox').getByRole('option');
      await settingsDensityOptions.last().waitFor();
      assert.deepEqual(await settingsDensityOptions.allTextContents(), [...densityLabels]);
      await mainPage.keyboard.press('Escape');
      await button(mainPage, /^(恢复全部外观默认值|Reset all appearance settings)$/).click();
      await settingsDensity.getByText(densityLabels[1], { exact: true }).waitFor();
      await mainPage.waitForFunction(
        async () => (await window.limea.getAppearanceSettings()).processDensity === 'standard',
      );
    } finally {
      await current?.application.close();
      assert.ok(userData.startsWith(join(tmpdir(), 'limea-first-launch-form-')));
      await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);
