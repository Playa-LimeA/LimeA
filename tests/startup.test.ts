import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';

// electron 默认导出在类型上是跨进程导出对象，运行时才是可执行文件路径。
const executablePath: string = electronPath as unknown as string;

// 主进程 app 对象上由测试注入的单实例接收标记。
type AppProbe = Electron.App & { testSecondInstanceReceived: boolean };

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(await readFile(join(project, 'package.json'), 'utf8'));

async function waitForShellReady(page) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const state = await page.evaluate(() => window.limea.getStartupState());
    if (state.phase === 'shell-ready') return state;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('桌面宿主没有进入 shell-ready');
}

async function chooseNewModelService(page, vendorId, providerId) {
  await page.getByRole('button', { name: '添加模型服务商', exact: true }).click();
  await page.locator('.settings-vendor-card').first().waitFor();
  assert.equal(
    await page.locator('.settings-vendor-card').count(),
    20,
    '选择页应统一展示 20 个服务商',
  );
  await page.locator(`.settings-vendor-card[data-vendor-id="${vendorId}"]`).click();
  // 单渠道直接进入编辑，多渠道先选套餐或接口。
  await page.locator('.settings-model-detail, .settings-channel-card').first().waitFor();
  if ((await page.locator('.settings-model-detail').count()) === 0)
    await page.locator(`.settings-channel-card[data-provider-id="${providerId}"]`).click();
  await page.locator('.settings-model-detail').waitFor();
}

async function waitForModelProfileCount(page, count) {
  await page.waitForFunction(
    (expected) => document.querySelectorAll('.settings-profile-card').length === expected,
    count,
  );
}

async function chooseProfileLanguage(page, label) {
  await waitForShellReady(page);
  await page.locator('button.sidebar-profile').click();
  const language = page.getByRole('menuitem', { name: /^(界面语言|Interface language)/ });
  // 使用子菜单的键盘导航，避免鼠标跨越父菜单时改变悬停状态。
  await language.focus();
  await language.press('ArrowRight');
  const option = page.getByRole('menuitemradio', {
    name: label === '简体中文' ? /^(简体中文|Simplified Chinese)$/ : label,
    exact: true,
  });
  await option.focus();
  await option.press('Enter');
  await page.waitForFunction(
    (expected) => document.documentElement.lang === expected,
    label === '简体中文' ? 'zh-CN' : 'en-US',
  );
}

async function chooseSelectOption(page, trigger, label) {
  await trigger.click();
  await page.getByRole('option', { name: label, exact: true }).click();
}

test('后台就绪时保留激活后关闭的窗口，沙箱查询随启动状态启停', { timeout: 30_000 }, async () => {
  const userData = await mkdtemp(join(tmpdir(), 'limea-sandbox-startup-'));
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
    LIMEA_USER_DATA_DIR: userData,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
  };
  delete environment.ELECTRON_RUN_AS_NODE;
  delete environment.ELECTRON_RENDERER_URL;
  const { openDatabase } = await import('../out/storage/infrastructure/database/open-database.js');
  const databasePath = join(userData, 'storage/limea.sqlite');
  const prepared = await openDatabase({
    databasePath,
    migrationsDirectory: join(project, 'src/infrastructure/database/migrations'),
  });
  prepared.close();
  const lock = new DatabaseSync(databasePath);
  lock.exec('BEGIN IMMEDIATE');
  let application;
  try {
    application = await electron.launch({
      executablePath,
      args: [project],
      env: environment,
    });
    const page = await application.firstWindow();
    page.setDefaultTimeout(8_000);
    await page.waitForFunction(() => Boolean(window.limea));
    assert.equal((await page.evaluate(() => window.limea.getStartupState())).phase, 'starting');
    assert.equal((await page.evaluate(() => window.limea.getSandboxState())).status, 'checking');
    assert.equal(await page.locator('.sandbox-status').count(), 0, '启动期间不发起沙箱轮询');
    // 数据库锁将宿主停在启动阶段，按顺序投递第二实例激活和关窗。
    const windowId = await application.evaluate(({ app, BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      app.emit('second-instance', {} as Electron.Event, process.argv, process.cwd(), {});
      window.close();
      return window.id;
    });
    lock.exec('ROLLBACK');
    await waitForShellReady(page);
    assert.equal(
      await application.evaluate(
        ({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.isVisible(),
        windowId,
      ),
      false,
      '后台就绪时，较早的激活请求不能重新显示已关闭的窗口',
    );
    assert.equal(
      await application.evaluate(({ app, BrowserWindow }, id) => {
        app.emit('activate');
        return BrowserWindow.fromId(id)?.isVisible();
      }, windowId),
      true,
      '新的激活请求应重新显示原窗口',
    );
    await page.locator('.sandbox-status').waitFor();
    await application.evaluate(({ ipcMain }) => {
      // 返回进行中状态以保持定时轮询，再验证失败事件能及时停止它。
      globalThis.sandboxStateCalls = 0;
      ipcMain.removeHandler('limea:sandbox:state');
      ipcMain.handle('limea:sandbox:state', () => {
        globalThis.sandboxStateCalls++;
        return { status: 'checking', platform: process.platform };
      });
    });
    await page.reload();
    await page.locator('.sandbox-status[data-status="checking"]').waitFor();
    await application.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.send('limea:app:startup-state-changed', {
        phase: 'failed',
        revision: 1000,
      });
    });
    await page.locator('.sandbox-status').waitFor({ state: 'hidden' });
    const before = await application.evaluate(() => globalThis.sandboxStateCalls);
    await page.waitForTimeout(1200);
    assert.equal(await application.evaluate(() => globalThis.sandboxStateCalls), before);
  } finally {
    if (lock.isTransaction) lock.exec('ROLLBACK');
    lock.close();
    await application?.close();
    assert.ok(resolve(userData).startsWith(resolve(join(tmpdir(), 'limea-sandbox-startup-'))));
    await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('千问 AI 与阿里云百炼分开展示品牌图标、协议地址与档案', { timeout: 60_000 }, async () => {
  const userData = await mkdtemp(join(tmpdir(), 'limea-qwen-settings-'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
    LIMEA_USER_DATA_DIR: userData,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const application = await electron.launch({ executablePath, args: [project], env });
  try {
    const page = await application.firstWindow();
    await chooseProfileLanguage(page, '简体中文');
    await page.locator('.sidebar-settings').click();
    await page.getByRole('button', { name: '模型设置', exact: true }).click();
    const icons: string[] = [];
    for (const [vendorId, host] of [
      ['qwen', 'token-plan.maas.qianwenaiapi.com'],
      ['alibaba', 'token-plan.cn-beijing.maas.aliyuncs.com'],
    ]) {
      await page.getByRole('button', { name: '添加模型服务商', exact: true }).click();
      const card = page.locator(`.settings-vendor-card[data-vendor-id="${vendorId}"]`);
      const icon = await card.locator('img').evaluate(async (img: HTMLImageElement) => {
        await img.decode();
        return img.src;
      });
      icons.push(icon);
      if (vendorId === 'qwen') {
        assert.match(await card.innerText(), /千问 AI Token Plan/);
        await page.mouse.move(30, 25);
        await page.screenshot({
          path: join(project, 'artifacts/qwen-vendor-picker.png'),
          animations: 'disabled',
        });
      }
      await card.click();
      if (vendorId === 'alibaba')
        await page
          .locator('.settings-channel-card[data-provider-id="alibaba-token-plan-cn"]')
          .click();
      const url = page.locator('#model-base-url');
      assert.equal(await url.inputValue(), `https://${host}/compatible-mode/v1`);
      assert.equal(
        await page
          .locator('.settings-profile-title-icon img')
          .evaluate((img: HTMLImageElement) => img.src),
        icon,
      );
      await page.locator('.settings-protocol-option[data-protocol="anthropic"]').click();
      assert.equal(await url.inputValue(), `https://${host}/apps/anthropic/v1`);
      await page.locator('.settings-protocol-option[data-protocol="chat-completions"]').click();
      assert.equal(await page.locator('#model-api-key').inputValue(), '');
      await page.locator('#model-api-key').fill(`local-test-${vendorId}`);
      await page.getByRole('button', { name: '保存设置', exact: true }).click();
      await waitForModelProfileCount(page, icons.length);
    }
    assert.notEqual(icons[0], icons[1]);
    assert.deepEqual(
      await page
        .locator('.settings-profile-card > img')
        .evaluateAll((images: HTMLImageElement[]) => images.map((img) => img.src)),
      icons,
    );
    const settings = await page.evaluate(() => window.limea.getModelSettings());
    assert.deepEqual(
      settings.profiles.map((p) => [p.providerId, p.baseURL]),
      [
        ['qwen-token-plan-cn', 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1'],
        [
          'alibaba-token-plan-cn',
          'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
        ],
      ],
    );
  } finally {
    await application.close();
    await rm(userData, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
});

test('Meta 服务商可选 Muse 模型，切换协议并保存后重启仍可用', { timeout: 60_000 }, async () => {
  const userData = await mkdtemp(join(tmpdir(), 'limea-meta-settings-'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
    LIMEA_USER_DATA_DIR: userData,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const launch = () => electron.launch({ executablePath, args: [project], env });
  let application;
  try {
    application = await launch();
    const page = await application.firstWindow();
    await chooseProfileLanguage(page, '简体中文');
    await page.locator('.sidebar-settings').click();
    await page.getByRole('button', { name: '模型设置', exact: true }).click();
    await page.getByRole('button', { name: '添加模型服务商', exact: true }).click();
    const meta = page.locator('.settings-vendor-card[data-vendor-id="meta"]');
    await meta.waitFor();
    await page.mouse.move(30, 25);
    await page.screenshot({
      path: join(project, 'artifacts/meta-vendor-picker.png'),
      animations: 'disabled',
    });
    await meta.click();
    const selected = page.locator('.settings-protocol-option[aria-pressed="true"]');
    assert.equal(await selected.getAttribute('data-protocol'), 'responses');
    for (const protocol of ['chat-completions', 'anthropic', 'responses']) {
      await page.locator(`.settings-protocol-option[data-protocol="${protocol}"]`).click();
      assert.equal(await selected.getAttribute('data-protocol'), protocol);
      assert.equal(await page.locator('#model-base-url').inputValue(), 'https://api.meta.ai/v1');
    }
    await page.getByRole('button', { name: '添加模型', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '添加模型', exact: true });
    await dialog.waitFor();
    for (const id of ['muse-spark-1.3', 'muse-wonder-1.0']) {
      await dialog.locator(`[role="switch"][data-offering-id="meta/${id}"]`).check();
    }
    await dialog.getByRole('button', { name: '完成', exact: true }).click();
    await page.locator('#model-api-key').fill('meta-local-test-only');
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await waitForModelProfileCount(page, 1);
    await application.close();
    application = await launch();
    const restarted = await application.firstWindow();
    await waitForShellReady(restarted);
    const settings = await restarted.evaluate(() => window.limea.getModelSettings());
    const [profile] = settings.profiles;
    assert.equal(profile.providerId, 'meta');
    assert.equal(profile.protocol, 'responses');
    assert.equal(profile.defaultOfferingId, 'meta/muse-ember-1.1');
    assert.deepEqual(profile.models.map((item) => item.offeringId).sort(), [
      'meta/muse-ember-1.1',
      'meta/muse-spark-1.3',
      'meta/muse-wonder-1.0',
    ]);
    assert.ok(!JSON.stringify(settings).includes('meta-local-test-only'));
  } finally {
    await application?.close();
    await rm(userData, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
});

test(
  '服务商统一展示，套餐逐级返回，硅基流动两站、OpenRouter、OpenCode Zen 与 Go 独立配置',
  { timeout: 60_000 },
  async () => {
    const userData = await mkdtemp(join(tmpdir(), 'limea-aggregator-settings-'));
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
      LIMEA_USER_DATA_DIR: userData,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    let application;
    try {
      application = await electron.launch({ executablePath, args: [project], env });
      const page = await application.firstWindow();
      await chooseProfileLanguage(page, '简体中文');
      await page.locator('.sidebar-settings').click();
      await page.getByRole('button', { name: '外观', exact: true }).click();
      await page.getByRole('combobox', { name: '明暗主题' }).click();
      await page.getByRole('option', { name: '手账', exact: true }).click();
      await page.locator('html[data-scrapbook]').waitFor();
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setSize(1484, 1026),
      );
      await page.getByRole('button', { name: '模型设置', exact: true }).click();
      await page.getByRole('button', { name: '添加模型服务商', exact: true }).click();
      const providers = page.getByRole('group', { name: '选择服务商', exact: true });
      const cards = providers.locator('.settings-vendor-card');
      const options = page.locator('.settings-channel-card');
      const backToProviders = page.getByRole('button', { name: '返回服务商列表', exact: true });
      const backToChannels = page.getByRole('button', { name: '返回套餐或接口', exact: true });
      await providers.waitFor();
      const ids = await cards.evaluateAll((items) => items.map((card) => card.dataset.vendorId));
      assert.equal(ids.length, 20);
      assert.equal(new Set(ids).size, 20);
      assert.ok(ids.includes('deepseek') && ids.includes('openrouter') && ids.includes('opencode'));
      assert.equal(await page.locator('.settings-vendor-grid').count(), 1);
      assert.equal(await options.count(), 0);
      await page.mouse.move(30, 25);
      await page.screenshot({
        path: join(project, 'artifacts/model-service-providers.png'),
        animations: 'disabled',
      });
      const xiaomi = providers.locator('[data-vendor-id="xiaomi"]');
      await xiaomi.click();
      assert.equal(await page.locator('#model-settings-heading').innerText(), '小米 MiMo');
      assert.equal(await page.locator('.settings-vendor-card').count(), 0);
      assert.deepEqual(
        await options.evaluateAll((items) => items.map((card) => card.dataset.providerId)),
        ['xiaomi', 'xiaomi-token-plan-cn', 'xiaomi-token-plan-sgp', 'xiaomi-token-plan-ams'],
      );
      await page.mouse.move(30, 25);
      await page.screenshot({
        path: join(project, 'artifacts/model-service-xiaomi.png'),
        animations: 'disabled',
      });
      await options.nth(1).click();
      await page.locator('#model-api-key').fill('local-test-xiaomi');
      await backToChannels.click();
      assert.equal(await options.count(), 4);
      assert.equal(await options.nth(1).evaluate((el) => document.activeElement === el), true);
      await backToProviders.click();
      assert.equal(await xiaomi.evaluate((el) => document.activeElement === el), true);
      assert.equal(await options.count(), 0);
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setSize(1280, 760),
      );
      await page.waitForFunction(() => window.innerHeight <= 760);
      const panel = page.locator('.settings-page:has(#model-settings-heading)');
      const listTop = await panel.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
        return el.scrollTop;
      });
      assert.ok(listTop > 0);
      await providers.locator('[data-vendor-id="siliconflow"]').click();
      assert.equal(await panel.evaluate((el) => el.scrollTop), 0);
      assert.equal(await options.count(), 2);
      for (const [provider, region] of [
        ['siliconflow-cn', 'cn'],
        ['siliconflow', 'com'],
      ]) {
        await page.locator(`.settings-channel-card[data-provider-id="${provider}"]`).click();
        assert.equal(
          await page.locator('#model-base-url').inputValue(),
          `https://api.siliconflow.${region}/v1`,
        );
        assert.equal(await page.locator('#model-api-key').inputValue(), '');
        await page.locator('#model-api-key').fill(`local-test-${region}`);
        await backToChannels.click();
      }
      await backToProviders.click();
      assert.equal(await panel.evaluate((el) => el.scrollTop), listTop);
      const openRouter = providers.locator('[data-vendor-id="openrouter"]');
      await openRouter.click();
      await backToProviders.click();
      assert.equal(await options.count(), 0);
      await openRouter.click();
      assert.equal(await page.locator('#model-api-key').inputValue(), '');
      assert.equal(
        await page.locator('#model-base-url').inputValue(),
        'https://openrouter.ai/api/v1',
      );
      assert.equal(
        await page
          .locator('.settings-protocol-option[aria-pressed="true"]')
          .getAttribute('data-protocol'),
        'chat-completions',
      );
      await page.getByRole('button', { name: '添加模型', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '添加模型', exact: true });
      const offeringId = 'openrouter/google/gemma-4-26b-a4b-it:free';
      await dialog.locator(`[role="switch"][data-offering-id="${offeringId}"]`).check();
      await dialog.getByRole('button', { name: '完成', exact: true }).click();
      await page.locator('#model-api-key').fill('local-test-openrouter');
      await page.getByRole('button', { name: '保存设置', exact: true }).click();
      await waitForModelProfileCount(page, 1);
      const settings = await page.evaluate(() => window.limea.getModelSettings());
      const [profile] = settings.profiles;
      assert.equal(profile.providerId, 'openrouter');
      assert.equal(profile.protocol, 'chat-completions');
      assert.ok(profile.models.some((model) => model.offeringId === offeringId));
      assert.ok(!JSON.stringify(settings).includes('local-test-'));
      await page.getByRole('button', { name: '添加模型服务商', exact: true }).click();
      await providers.locator('[data-vendor-id="opencode"]').click();
      assert.equal(await cards.count(), 0);
      const zenCard = page.locator('.settings-channel-card[data-provider-id="opencode"]');
      const goCard = page.locator('.settings-channel-card[data-provider-id="opencode-go"]');
      await zenCard.waitFor();
      assert.equal(await options.count(), 2);
      assert.match(await zenCard.innerText(), /OpenCode Zen（按量付费）/);
      assert.match(await goCard.innerText(), /OpenCode Go（订阅套餐）/);
      await zenCard.click();
      const endpoint = page.locator('#model-base-url');
      assert.equal(await endpoint.inputValue(), 'https://opencode.ai/inference/openai/v1');
      await page.locator('#model-api-key').fill('local-test-zen');
      await backToChannels.click();
      await goCard.click();
      assert.equal(await page.locator('#model-api-key').inputValue(), '');
      const goURL = 'https://opencode.ai/inference/go';
      assert.equal(await endpoint.inputValue(), `${goURL}/openai/v1`);
      for (const protocol of ['anthropic', 'responses', 'chat-completions']) {
        await page.locator(`.settings-protocol-option[data-protocol="${protocol}"]`).click();
        assert.equal(
          await endpoint.inputValue(),
          `${goURL}/${protocol === 'anthropic' ? 'anthropic' : 'openai'}/v1`,
        );
      }
      await page.getByRole('button', { name: '添加模型', exact: true }).click();
      const fast = 'opencode-go/kimi-k3.1-pro-fast';
      await dialog.locator(`[role="switch"][data-offering-id="${fast}"]`).check();
      await dialog.getByRole('button', { name: '完成', exact: true }).click();
      await page.locator('#model-api-key').fill('local-test-opencode-go');
      await page.getByRole('button', { name: '保存设置', exact: true }).click();
      await waitForModelProfileCount(page, 2);
      const updated = await page.evaluate(() => window.limea.getModelSettings());
      const go = updated.profiles.find((item) => item.providerId === 'opencode-go');
      assert.equal(go?.protocol, 'chat-completions');
      assert.equal(go?.baseURL, `${goURL}/openai/v1`);
      assert.ok(go?.models.some((model) => model.offeringId === fast));
      await chooseNewModelService(page, 'opencode', 'opencode');
      assert.equal(await page.locator('#model-api-key').inputValue(), 'local-test-zen');
      await page.locator('.settings-protocol-option[data-protocol="anthropic"]').click();
      assert.equal(await endpoint.inputValue(), 'https://opencode.ai/inference/anthropic/v1');
      await page.getByRole('button', { name: '添加模型', exact: true }).click();
      const zenFast = 'opencode/kimi-k3.1-pro-fast';
      await dialog.locator(`[role="switch"][data-offering-id="${zenFast}"]`).check();
      await dialog.getByRole('button', { name: '完成', exact: true }).click();
      await page.getByRole('button', { name: '保存设置', exact: true }).click();
      await waitForModelProfileCount(page, 3);
      const saved = await page.evaluate(() => window.limea.getModelSettings());
      const zen = saved.profiles.find((item) => item.providerId === 'opencode');
      assert.equal(zen?.protocol, 'anthropic');
      assert.equal(zen?.baseURL, 'https://opencode.ai/inference/anthropic/v1');
      assert.ok(zen?.models.some((model) => model.offeringId === zenFast));
      assert.deepEqual(
        saved.profiles.find((item) => item.providerId === 'opencode-go'),
        go,
      );
      assert.ok(!JSON.stringify(saved).includes('local-test-'));
    } finally {
      await application?.close();
      await rm(userData, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    }
  },
);

test('V4 Pro Responses 官方与自定义地址均允许显式开启原生搜索', { timeout: 45_000 }, async () => {
  const userData = await mkdtemp(join(tmpdir(), 'limea-native-search-settings-'));
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
    LIMEA_USER_DATA_DIR: userData,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
  };
  delete environment.ELECTRON_RUN_AS_NODE;
  delete environment.ELECTRON_RENDERER_URL;
  let application;
  try {
    application = await electron.launch({ executablePath, args: [project], env: environment });
    const page = await application.firstWindow();
    page.setDefaultTimeout(8_000);
    await waitForShellReady(page);
    await page.waitForFunction(async () => {
      try {
        return (await window.limea.listModelServices()).length > 0;
      } catch {
        return false;
      }
    });
    await chooseProfileLanguage(page, '简体中文');
    await page.evaluate(async () => {
      const channel = (await window.limea.listModelServices())
        .flatMap((vendor) => vendor.channels)
        .find((item) => item.providerId === 'deepseek');
      const model = channel.models.find((item) => item.apiModelId === 'deepseek-v4-pro');
      const officialEndpoint = channel.protocolBaseURLs.responses;
      if (!officialEndpoint) throw new Error('目录缺少 DeepSeek Responses 官方地址');
      for (const [name, baseURL] of [
        ['原生搜索官方', officialEndpoint],
        ['原生搜索自定义', 'http://127.0.0.1:45999/v1'],
      ]) {
        await window.limea.saveModelSettings({
          name,
          providerId: channel.providerId,
          protocol: 'responses',
          baseURL,
          apiKey: 'native-search-settings-test-only',
          makeActive: false,
          defaultOfferingId: model.offeringId,
          models: [{ offeringId: model.offeringId, settings: {} }],
        });
      }
    });
    // 桥接直接写入后重新载入，令界面读取已保存档案。
    await page.reload();
    await waitForShellReady(page);
    await page.locator('.chat-composer-model-trigger').click();
    await page.getByRole('menuitem', { name: '添加模型', exact: true }).click();
    await waitForModelProfileCount(page, 2);
    for (const name of ['原生搜索官方', '原生搜索自定义']) {
      await page
        .locator('.settings-profile-card')
        .filter({ hasText: name })
        .getByRole('button', { name: '编辑', exact: true })
        .click();
      await page.getByRole('button', { name: /^模型参数 / }).click();
      const dialog = page.getByRole('dialog');
      const nativeSearch = dialog.getByRole('switch', { name: '原生联网搜索', exact: true });
      assert.equal(await nativeSearch.isChecked(), false, '原生搜索必须显式开启');
      // 门禁只看协议：自定义地址同样可开启，服务端是否支持由用户自行确认。
      assert.equal(await nativeSearch.isDisabled(), false);
      await nativeSearch.check();
      await dialog.getByRole('button', { name: '完成', exact: true }).click();
      await page.getByRole('button', { name: '保存设置', exact: true }).click();
      await waitForModelProfileCount(page, 2);
    }
    const settings = await page.evaluate(() => window.limea.getModelSettings());
    const official = settings.profiles.find((profile) => profile.name === '原生搜索官方');
    const custom = settings.profiles.find((profile) => profile.name === '原生搜索自定义');
    assert.equal(official.models[0].metadata.nativeWebSearch, true);
    assert.equal(custom.models[0].metadata?.nativeWebSearch, true);
  } finally {
    await application?.close();
    assert.ok(
      resolve(userData).startsWith(resolve(join(tmpdir(), 'limea-native-search-settings-'))),
    );
    await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('真实 Electron 冷启动、桥接、单实例、两段式退出与正常重启', { timeout: 180_000 }, async () => {
  const userData = await mkdtemp(join(tmpdir(), 'limea-startup-'));
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
    LIMEA_USER_DATA_DIR: userData,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
  };
  delete environment.ELECTRON_RUN_AS_NODE;
  delete environment.ELECTRON_RENDERER_URL;
  let expectedProfileId;
  let expectedSelectedOfferingId;
  let expectedDefaultOfferingId;
  let expectedModelMetadata;

  try {
    for (let run = 0; run < 2; run += 1) {
      const app = await electron.launch({
        executablePath,
        args: [project],
        env: environment,
      });
      const electronProcess = app.process();
      const exitReport = join(userData, `exit-${run}.json`);
      const pageErrors = [];
      try {
        const page = await app.firstWindow();
        page.on('pageerror', (error) => pageErrors.push(error.message));
        if (run !== 0) {
          await page.getByRole('complementary', { name: 'Recent conversations' }).waitFor();
          assert.equal(await page.locator('html').getAttribute('lang'), 'en-US');
        }
        await chooseProfileLanguage(page, '简体中文');
        await page.locator('.sidebar-settings').click();
        await page.locator('.settings-page:visible').waitFor();
        await page.locator('.settings-back').click();
        await page.getByRole('complementary', { name: '最近会话' }).waitFor();
        const momentsEntry = page.locator('.workspace-sidebar').getByRole('button', {
          name: '朋友圈',
          exact: true,
        });
        assert.equal(await momentsEntry.count(), 1);
        assert.equal(await momentsEntry.isEnabled(), true);
        assert.equal(
          await page
            .locator('.workspace-sidebar')
            .getByRole('button', { name: '插件市场', exact: true })
            .count(),
          0,
        );
        assert.equal(await page.locator('.sidebar-view-switch-item').count(), 3);
        assert.equal(
          (await page.locator('.sidebar-view-switch-item.is-active').textContent()).trim(),
          '全部',
        );
        assert.equal(await page.locator('.sidebar-project-placeholder').count(), 1);
        assert.equal(await page.locator('.app-titlebar').count(), 1);
        if (
          await page.locator('.workspace-content-layout[data-details-collapsed="true"]').count()
        ) {
          await page.locator('.cy-sidebar-toggle[data-side="right"]').click();
          await page.locator('.workspace-content-layout[data-details-collapsed="false"]').waitFor();
        }
        const shellBounds = await page.locator('.workspace-root').boundingBox();
        const sidebarBounds = await page.locator('.workspace-sidebar').boundingBox();
        const paneBounds = await page.locator('.workspace-panes').boundingBox();
        const chatBounds = await page.locator('.workspace-chat').boundingBox();
        const detailsBounds = await page.locator('.workspace-details').boundingBox();
        const paneSeparatorBounds = await page
          .locator('.workspace-content-layout > .workspace-separator')
          .boundingBox();
        assert.ok(sidebarBounds.x <= shellBounds.x + 1, '侧栏应贴合外层背景的左边缘');
        assert.ok(
          paneBounds.x >= sidebarBounds.x + sidebarBounds.width - 1,
          '工作区应从侧栏右侧开始',
        );
        assert.ok(paneBounds.y > 48, '工作区应与通栏标题栏留出间距');
        assert.ok(
          paneBounds.x + paneBounds.width < shellBounds.x + shellBounds.width,
          '工作区应在外层背景内缩',
        );
        assert.ok(
          paneBounds.y + paneBounds.height < shellBounds.y + shellBounds.height,
          '工作区应在外层背景内缩',
        );
        assert.ok(detailsBounds.x > chatBounds.x + chatBounds.width, '右侧栏应与聊天工作区分开');
        assert.ok(paneSeparatorBounds.width > 0, '聊天区和右侧栏之间应有独立分隔槽');
        assert.equal(await page.getByRole('radio', { name: 'Work' }).isChecked(), true);
        const searchDialog = page.getByRole('dialog', { name: '搜索会话' });
        const searchInput = searchDialog.getByRole('combobox');
        await page.keyboard.press('Control+k');
        assert.equal(
          await searchInput.evaluate((element) => element === document.activeElement),
          true,
        );
        await searchInput.press('Escape');
        await searchDialog.waitFor({ state: 'hidden' });
        const startupState = await waitForShellReady(page);
        assert.equal(
          await page
            .locator('.workspace-chat')
            .getByRole('heading', { name: '从这里开始', exact: true })
            .count(),
          0,
        );
        assert.equal(
          await page
            .getByText('描述你正在做的事。会话会保存在这台设备上。', { exact: true })
            .count(),
          0,
        );
        assert.equal(await page.locator('.cy-composer.ant-sender').count(), 1);
        assert.equal(await page.getByRole('group', { name: '输入工具栏' }).count(), 1);
        assert.equal(await page.getByRole('button', { name: /^选择目录:/ }).isEnabled(), true);
        if (run === 0)
          assert.equal(await page.getByRole('button', { name: /^推理强度:/ }).count(), 0);
        await page.getByRole('button', { name: '添加到输入框', exact: true }).click();
        const uploadAttachment = page.getByRole('menuitem', { name: '上传附件', exact: true });
        assert.equal(await uploadAttachment.isEnabled(), true);
        await uploadAttachment.press('Escape');
        assert.equal(await page.getByRole('combobox', { name: /^权限:/ }).isEnabled(), true);
        if (run === 0) {
          await mkdir(join(project, 'artifacts'), { recursive: true });
          await page.screenshot({ path: join(project, 'artifacts/startup.png') });

          // 旧百分比及折叠状态应一次迁移为像素布局，不丢失展开后的宽度。
          await page.evaluate(() => {
            localStorage.removeItem('limea:workspace-sidebar:v1');
            localStorage.setItem(
              'react-resizable-panels:limea-shell-v2:sidebar:main',
              JSON.stringify({ sidebar: 0, main: 100 }),
            );
            localStorage.setItem(
              'react-resizable-panels:limea-shell-expanded-v1:sidebar:main',
              JSON.stringify({ sidebar: 21, main: 79 }),
            );
          });
          await page.reload();
          await waitForShellReady(page);
          await page.waitForSelector('.workspace-layout[data-sidebar-collapsed="true"]');
          await page.locator('.cy-sidebar-toggle[data-side="left"]').click();
          await page.waitForSelector('.workspace-layout[data-sidebar-collapsed="false"]');

          const sidebarSplitter = page.locator('.workspace-layout > .workspace-separator');
          const sidebar = page.locator('.workspace-sidebar');
          const beforeSidebar = await sidebar.boundingBox();
          const beforeMain = await page.locator('.workspace-main-panel').boundingBox();
          const leftHandle = await sidebarSplitter.boundingBox();
          assert.ok(Math.abs(beforeSidebar.width - shellBounds.width * 0.21) < 1);
          const storageBefore = await page.evaluate(() =>
            localStorage.getItem('limea:workspace-sidebar:v1'),
          );
          const pointerX = leftHandle.x + leftHandle.width / 2;
          const pointerY = leftHandle.y + leftHandle.height / 2;
          await page.mouse.move(pointerX, pointerY);
          await page.mouse.down();
          await page.mouse.move(pointerX + 45, pointerY, { steps: 12 });
          const duringSidebar = await sidebar.boundingBox();
          const duringMain = await page.locator('.workspace-main-panel').boundingBox();
          assert.ok(
            duringSidebar.width > beforeSidebar.width + 30,
            '拖动时侧边栏宽度应跟随指针实时变化',
          );
          assert.ok(duringMain.width < beforeMain.width - 30, '拖动时主区域应同步让出空间');
          assert.ok(
            duringMain.x + duringMain.width <= shellBounds.x + shellBounds.width + 1,
            '拖动期间主区域右边缘不能越过窗口',
          );
          const duringDetails = await page.locator('.workspace-details').boundingBox();
          assert.ok(
            duringDetails.x + duringDetails.width <= shellBounds.x + shellBounds.width,
            '右侧栏必须在窗口内完整保留',
          );
          assert.equal(await page.locator('.workspace-resize-preview').count(), 0);
          assert.equal(
            await page.evaluate(() => localStorage.getItem('limea:workspace-sidebar:v1')),
            storageBefore,
            '拖动期间不保存临时布局',
          );
          await page.mouse.up();
          await page.waitForFunction(
            (width) =>
              document.querySelector('.workspace-sidebar').getBoundingClientRect().width >
              width + 30,
            beforeSidebar.width,
          );
          await page.waitForFunction(
            (previous) => localStorage.getItem('limea:workspace-sidebar:v1') !== previous,
            storageBefore,
          );
          const resizedWidth = (await sidebar.boundingBox()).width;
          await sidebarSplitter.focus();
          await page.keyboard.press('ArrowLeft');
          assert.ok((await sidebar.boundingBox()).width < resizedWidth, '保留分隔线键盘调整');
          const finalWidth = (await sidebar.boundingBox()).width;
          const storedLayout = await page.evaluate(() =>
            localStorage.getItem('limea:workspace-sidebar:v1'),
          );
          assert.ok(Math.abs(JSON.parse(storedLayout).widthPx - finalWidth) < 1);

          // 取消已开始的真实拖动应恢复几何宽度，不能把临时值写入布局偏好。
          const cancelHandle = await sidebarSplitter.boundingBox();
          await sidebarSplitter.evaluate((element) => {
            element.addEventListener(
              'pointerdown',
              (event) => {
                element.dataset.testPointerId = String((event as PointerEvent).pointerId);
              },
              { once: true },
            );
          });
          await page.mouse.move(cancelHandle.x, pointerY);
          await page.mouse.down();
          await page.mouse.move(cancelHandle.x + 25, pointerY, { steps: 5 });
          await sidebarSplitter.evaluate((element) =>
            element.dispatchEvent(
              new PointerEvent('pointercancel', {
                bubbles: true,
                pointerId: Number(element.dataset.testPointerId),
              }),
            ),
          );
          await page.mouse.up();
          assert.ok(Math.abs((await sidebar.boundingBox()).width - finalWidth) < 1);
          assert.equal(await page.locator('body[data-sidebar-resizing]').count(), 0);
          assert.equal(
            await page.evaluate(() => localStorage.getItem('limea:workspace-sidebar:v1')),
            storedLayout,
          );

          const originalWindow = await app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()[0].getBounds(),
          );
          await app.evaluate(
            ({ BrowserWindow }, bounds) =>
              BrowserWindow.getAllWindows()[0].setSize(bounds.width - 40, bounds.height),
            originalWindow,
          );
          await page.waitForFunction((width) => window.innerWidth < width, shellBounds.width);
          assert.ok(
            Math.abs((await sidebar.boundingBox()).width - finalWidth) < 1,
            '窗口尺寸变化不应把侧栏像素宽度当作百分比缩放',
          );
          assert.equal(
            await page.evaluate(() => localStorage.getItem('limea:workspace-sidebar:v1')),
            storedLayout,
            '窗口缩放不写侧栏布局偏好',
          );
          await app.evaluate(
            ({ BrowserWindow }, bounds) =>
              BrowserWindow.getAllWindows()[0].setSize(bounds.width, bounds.height),
            originalWindow,
          );
          await page.waitForFunction((width) => window.innerWidth === width, shellBounds.width);
          await page.locator('.cy-sidebar-toggle[data-side="left"]').click();
          await page.waitForSelector('.workspace-layout[data-sidebar-collapsed="true"]');
          await page.locator('.cy-sidebar-toggle[data-side="left"]').click();
          await page.waitForSelector('.workspace-layout[data-sidebar-collapsed="false"]');
          assert.ok(Math.abs((await sidebar.boundingBox()).width - finalWidth) < 1);
          await page.reload();
          await waitForShellReady(page);
          await sidebar.waitFor();
          assert.ok(
            Math.abs((await sidebar.boundingBox()).width - finalWidth) < 1,
            '刷新恢复松手后保存的侧栏宽度',
          );
        }
        const splitter = page.locator('.workspace-content-layout > .workspace-separator');
        const beforeDrag = await splitter.boundingBox();
        const beforeWidth = (await page.locator('.workspace-chat').boundingBox()).width;
        const dragY = beforeDrag.y + beforeDrag.height / 2;
        await page.mouse.move(beforeDrag.x + beforeDrag.width / 2, dragY);
        await page.mouse.down();
        await page.mouse.move(beforeDrag.x + beforeDrag.width / 2 - 60, dragY, { steps: 6 });
        await page.mouse.up();
        await page.waitForFunction(
          (width) =>
            document.querySelector('.workspace-chat').getBoundingClientRect().width < width - 30,
          beforeWidth,
        );
        const afterDrag = await splitter.boundingBox();
        await page.mouse.move(afterDrag.x + afterDrag.width / 2, dragY);
        await page.mouse.down();
        await page.mouse.move(afterDrag.x + afterDrag.width / 2 + 60, dragY, { steps: 6 });
        await page.mouse.up();
        await page.mouse.move(40, 25);
        assert.equal(
          await page.getByRole('radio', { name: 'Learn', exact: true }).isDisabled(),
          false,
        );
        assert.equal(
          await page.getByRole('radio', { name: 'Team', exact: true }).isEnabled(),
          true,
        );
        assert.equal(await page.getByRole('radio', { name: 'Craft' }).count(), 0);
        await page.locator('.cy-mode-switch__label').filter({ hasText: 'Work' }).click();
        await page.getByRole('button', { name: '最大化' }).click();
        await page.getByRole('button', { name: '还原' }).waitFor();
        assert.equal((await page.evaluate(() => window.limea.getWindowState())).isMaximized, true);
        await page.getByRole('button', { name: '还原' }).click();
        await page.getByRole('button', { name: '最大化' }).waitFor();
        assert.equal((await page.evaluate(() => window.limea.getWindowState())).isMaximized, false);
        await page.locator('.chat-composer-model-trigger').click();
        await page.getByRole('menuitem', { name: '添加模型', exact: true }).click();
        await page.locator('.settings-page:visible').waitFor();
        await page.getByRole('button', { name: '添加模型服务商', exact: true }).waitFor();
        assert.equal(
          await page.locator('.settings-model-detail').count(),
          0,
          '进入设置应先显示已配置列表',
        );
        assert.equal(
          await page.locator('.settings-nav-item[aria-current="page"]').textContent(),
          '模型设置',
        );
        assert.equal(await page.locator('.workspace-sidebar').count(), 0, '设置页应更换左侧导航');
        assert.equal(await page.locator('.cy-mode-switch').count(), 0, '设置页应隐藏工作模式切换');
        assert.equal(
          await page.locator('.workspace-details').isVisible(),
          false,
          '设置页应隐藏右侧工作区',
        );
        if (run === 0) {
          assert.equal(await page.locator('.settings-profile-card').count(), 0);
          await chooseNewModelService(page, 'deepseek', 'deepseek');
          const initialServiceName = await page.locator('#model-service-name').inputValue();
          const deepseekChannel = await page.evaluate(async () =>
            (await window.limea.listModelServices())
              .flatMap((vendor) => vendor.channels)
              .find((channel) => channel.providerId === 'deepseek'),
          );
          const defaultEndpoint = deepseekChannel.protocolBaseURLs['chat-completions'];
          const defaultProtocol = deepseekChannel.defaultProtocol;
          assert.ok(
            typeof defaultEndpoint === 'string' && defaultEndpoint.length > 0,
            '维护包应提供 DeepSeek Chat 的预设接口根地址',
          );
          assert.equal(
            await page.locator('#model-base-url').inputValue(),
            deepseekChannel.protocolBaseURLs[defaultProtocol],
            '新建档案应实际填写默认协议的目录预设地址',
          );
          assert.equal(
            await page.locator('.settings-protocol-option').count(),
            3,
            '应显示三个可选择的接口协议',
          );
          await page.locator('#model-base-url').fill('http://127.0.0.1:45997/custom');
          for (const protocol of ['responses', 'anthropic', 'chat-completions']) {
            const option = page.locator(`.settings-protocol-option[data-protocol="${protocol}"]`);
            await option.click();
            assert.equal(
              await option.getAttribute('aria-pressed'),
              'true',
              '点击协议后应反映选中状态',
            );
            assert.equal(
              await page.locator('.settings-protocol-option[aria-pressed="true"]').count(),
              1,
            );
            assert.equal(
              await page.locator('#model-base-url').inputValue(),
              'http://127.0.0.1:45997/custom',
              '切换协议不能覆盖自定义接口地址',
            );
          }
          await page.getByRole('button', { name: '恢复默认接口地址', exact: true }).click();
          assert.equal(
            await page.locator('#model-base-url').inputValue(),
            defaultEndpoint,
            '恢复默认地址应实际填入当前协议的目录预设',
          );
          assert.equal(
            await page
              .locator('.settings-protocol-option[data-protocol="chat-completions"]')
              .getAttribute('aria-pressed'),
            'true',
          );
          for (const protocol of ['responses', 'anthropic']) {
            const protocolEndpoint = deepseekChannel.protocolBaseURLs[protocol];
            assert.ok(
              typeof protocolEndpoint === 'string' && protocolEndpoint.length > 0,
              `维护包应为 DeepSeek ${protocol} 提供有依据的接口根地址`,
            );
            await page.locator(`.settings-protocol-option[data-protocol="${protocol}"]`).click();
            assert.equal(
              await page.locator('#model-base-url').inputValue(),
              protocolEndpoint,
              '切换协议应填入维护包为该协议记录的地址',
            );
            assert.equal(
              await page
                .getByRole('button', { name: '恢复默认接口地址', exact: true })
                .isDisabled(),
              false,
              '有预设地址时可以恢复默认',
            );
          }
          await page.locator('.settings-protocol-option[data-protocol="chat-completions"]').click();
          assert.equal(
            await page.locator('#model-base-url').inputValue(),
            defaultEndpoint,
            '空地址切回有预设的协议应自动填写',
          );
          await page.locator('#model-base-url').fill('');
          await page.locator('.settings-protocol-option[data-protocol="chat-completions"]').click();
          assert.equal(
            await page.locator('#model-base-url').inputValue(),
            defaultEndpoint,
            '重新点击当前协议也应能填回被清空的预设地址',
          );
          await page.getByRole('button', { name: '保存设置', exact: true }).click();
          assert.equal(await page.getByRole('alert').textContent(), '请输入接口密钥。');
          // 使用测试密钥验证本地保存，不发起任何模型请求。
          await page.locator('#model-api-key').fill('limea-local-ui-test-key');
          await page.getByRole('button', { name: '显示密钥' }).click();
          assert.equal(await page.locator('#model-api-key').getAttribute('type'), 'text');
          await page.getByRole('button', { name: '隐藏密钥' }).click();
          await page
            .locator('#model-base-url')
            .fill('https://example.invalid/v1?unsupported=query');
          await page.locator('.settings-back').click();
          await page.locator('.sidebar-settings').click();
          await page.getByRole('button', { name: '添加模型服务商', exact: true }).waitFor();
          assert.equal(
            await page.locator('.settings-model-detail').count(),
            0,
            '重新进入设置应回到列表',
          );
          await chooseNewModelService(page, 'deepseek', 'deepseek');
          assert.equal(
            await page.locator('#model-api-key').inputValue(),
            'limea-local-ui-test-key',
            '返回设置应保留未保存配置草稿',
          );
          assert.equal(
            await page.locator('#model-base-url').inputValue(),
            'https://example.invalid/v1?unsupported=query',
          );
          await page.getByRole('button', { name: '保存设置', exact: true }).click();
          await page.getByRole('alert').waitFor();
          assert.equal(
            await page.locator('#model-api-key').inputValue(),
            'limea-local-ui-test-key',
            '保存失败应保留填写内容',
          );
          assert.equal(
            (await page.evaluate(() => window.limea.getModelSettings())).profiles.length,
            0,
            '无效接口不能新增配置',
          );
          await page.locator('#model-base-url').fill('http://127.0.0.1:45999/v1');
          await page.locator('#model-service-name').fill('本地 DeepSeek 测试');
          assert.equal(
            await page.locator('.settings-profile-model-row').count(),
            1,
            '新档案应先选择一个默认模型',
          );
          const firstOfferingId = await page
            .locator('.settings-profile-model-row')
            .getAttribute('data-offering-id');
          await page.getByRole('button', { name: '添加模型', exact: true }).click();
          const pickerDialog = page.getByRole('dialog', { name: '添加模型', exact: true });
          await pickerDialog.waitFor();
          assert.equal(await pickerDialog.getByRole('checkbox').count(), 0, '模型选择应使用开关');
          assert.equal(
            await pickerDialog.evaluate((element) => element.closest('.settings-page')),
            null,
            '模型选择应在独立弹窗中，不受表单父容器影响',
          );
          const firstModelSwitch = pickerDialog.locator(
            `[role="switch"][data-offering-id="${firstOfferingId}"]`,
          );
          await firstModelSwitch.uncheck();
          assert.equal(
            await pickerDialog.getByRole('button', { name: '完成', exact: true }).isDisabled(),
            true,
            '至少选择一个模型才能应用',
          );
          await firstModelSwitch.check();
          const anotherModel = pickerDialog
            .locator('[role="switch"][aria-checked="false"]')
            .first();
          const secondOfferingId = await anotherModel.getAttribute('data-offering-id');
          await anotherModel.check();
          assert.equal(
            await page.locator('.settings-profile-model-row').count(),
            1,
            '弹窗中的选择不能提前改写档案草稿',
          );
          await pickerDialog.getByLabel('搜索模型名称或调用标识').fill('limea-no-model-matches');
          await pickerDialog.getByRole('status').filter({ hasText: '没有匹配的模型' }).waitFor();
          await pickerDialog.getByLabel('搜索模型名称或调用标识').fill('');
          assert.equal(
            await pickerDialog
              .locator(`[role="switch"][data-offering-id="${secondOfferingId}"]`)
              .isChecked(),
            true,
            '搜索不能丢失已选模型',
          );
          await page.screenshot({
            path: join(project, 'artifacts/model-picker-dialog.png'),
            animations: 'disabled',
          });
          await pickerDialog.getByRole('button', { name: '取消', exact: true }).click();
          assert.equal(
            await page.locator('.settings-profile-model-row').count(),
            1,
            '取消应丢弃本次模型选择',
          );
          await page.waitForFunction(() =>
            document.activeElement?.classList.contains('settings-model-list-add'),
          );
          await page.getByRole('button', { name: '添加模型', exact: true }).click();
          assert.equal(
            await pickerDialog
              .locator(`[role="switch"][data-offering-id="${secondOfferingId}"]`)
              .isChecked(),
            false,
          );
          await pickerDialog
            .locator(`[role="switch"][data-offering-id="${secondOfferingId}"]`)
            .check();
          await page.keyboard.press('Escape');
          assert.equal(
            await page.locator('.settings-profile-model-row').count(),
            1,
            'Escape 应丢弃本次选择',
          );
          await page.getByRole('button', { name: '添加模型', exact: true }).click();
          await pickerDialog
            .locator(`[role="switch"][data-offering-id="${secondOfferingId}"]`)
            .check();
          await pickerDialog.getByRole('button', { name: '完成', exact: true }).click();
          assert.equal(
            await page.locator('.settings-profile-model-row').count(),
            2,
            '一个档案应能保存多个共享连接的模型',
          );
          assert.equal(
            (await page.evaluate(() => window.limea.getModelSettings())).profiles.length,
            0,
            '弹窗完成只修改草稿，不能提前落盘',
          );
          const firstModelRow = page.locator(
            `.settings-profile-model-row[data-offering-id="${firstOfferingId}"]`,
          );
          const secondModelRow = page.locator(
            `.settings-profile-model-row[data-offering-id="${secondOfferingId}"]`,
          );
          await secondModelRow.getByRole('radio', { name: /^设为默认 / }).check();
          assert.equal(
            await secondModelRow.getByRole('radio', { name: /^设为默认 / }).isChecked(),
            true,
          );
          assert.equal(
            await firstModelRow.getByRole('radio', { name: /^设为默认 / }).isChecked(),
            false,
          );
          await firstModelRow.getByRole('button', { name: /^模型参数 / }).click();
          const parameterDialog = page.getByRole('dialog');
          await parameterDialog.waitFor();
          const initialImageEnabled = await parameterDialog
            .getByRole('switch', { name: '图片', exact: true })
            .isChecked();
          assert.equal(
            await parameterDialog.locator('.settings-capability-group select').count(),
            0,
            '能力选项只提供开关，不能显示三态下拉框',
          );
          assert.equal(
            await parameterDialog
              .locator('.settings-capability-group [data-slot="switch"]')
              .count(),
            7,
          );
          assert.equal(
            await parameterDialog.getByRole('checkbox').count(),
            0,
            '模型参数弹窗内不能残留勾选按钮',
          );
          assert.equal(
            await parameterDialog.locator('.settings-capability-choice > svg').count(),
            7,
            '每个能力选项应配一个图标',
          );
          const compactDialog = await parameterDialog.boundingBox();
          const compactSizing = await parameterDialog.evaluate((element) => {
            const body = element.querySelector('.settings-model-parameters-body');
            return {
              maxHeight: Number.parseFloat(getComputedStyle(element).maxHeight),
              overflows: body.scrollHeight > body.clientHeight + 1,
            };
          });
          assert.ok(
            compactDialog.height <= compactSizing.maxHeight + 1,
            '弹窗应遵守当前窗口及尺寸变量的最大高度',
          );
          if (!compactSizing.overflows)
            assert.ok(
              compactDialog.height < compactSizing.maxHeight - 1,
              '内容能放下时，弹窗应随内容收紧',
            );
          await page.screenshot({
            path: join(project, 'artifacts/model-capabilities-default.png'),
            animations: 'disabled',
          });
          await parameterDialog.getByLabel('最大输出 Token', { exact: true }).fill('2048');
          await parameterDialog.getByLabel('温度', { exact: true }).fill('3');
          await parameterDialog.getByRole('button', { name: '完成', exact: true }).click();
          assert.equal(
            await firstModelRow.locator('.settings-model-parameters').count(),
            0,
            '参数应在弹窗内编辑，不占用模型清单行',
          );
          await parameterDialog.waitFor();
          await parameterDialog.getByRole('alert').waitFor();
          assert.match(
            await parameterDialog.getByRole('alert').textContent(),
            /模型参数无效，请检查输出预算和温度/,
          );
          assert.equal(
            (await page.evaluate(() => window.limea.getModelSettings())).profiles.length,
            0,
            '弹窗拒绝无效参数，不能写入档案',
          );
          assert.equal(
            await firstModelRow.locator('.settings-model-edit').getAttribute('aria-expanded'),
            'true',
            '参数错误应自动打开对应模型的弹窗',
          );
          await parameterDialog.getByLabel('温度', { exact: true }).fill('0.2');
          await parameterDialog.getByLabel('上下文窗口', { exact: true }).fill('800999');
          await parameterDialog.getByRole('switch', { name: '图片', exact: true }).uncheck();
          await parameterDialog
            .locator('.settings-capability-choice')
            .filter({ has: page.getByRole('switch', { name: '图片', exact: true }) })
            .click();
          assert.equal(
            await parameterDialog.getByRole('switch', { name: '图片', exact: true }).isChecked(),
            true,
            '点击整块选项应切换能力',
          );
          await parameterDialog.getByRole('switch', { name: '音频', exact: true }).check();
          await parameterDialog.getByRole('switch', { name: '音频', exact: true }).focus();
          await page.keyboard.press('Space');
          assert.equal(
            await parameterDialog.getByRole('switch', { name: '音频', exact: true }).isChecked(),
            false,
            '能力选项应支持键盘切换',
          );
          assert.equal(
            await parameterDialog
              .getByRole('switch', { name: '原生联网搜索', exact: true })
              .isDisabled(),
            true,
          );
          await parameterDialog
            .getByRole('switch', { name: '结构化输出（JSON Schema）', exact: true })
            .uncheck();
          await parameterDialog
            .getByRole('switch', { name: '结构化输出（JSON Schema）', exact: true })
            .check();
          const focusGutter = await parameterDialog
            .getByRole('switch', { name: '结构化输出（JSON Schema）', exact: true })
            .evaluate((element) => {
              const option = element.closest('.settings-capability-choice').getBoundingClientRect();
              const parent = element
                .closest('.settings-model-parameters-body')
                .getBoundingClientRect();
              return { left: option.left - parent.left, right: parent.right - option.right };
            });
          assert.ok(
            focusGutter.left >= 4 && focusGutter.right >= 4,
            '滚动父容器应为选项焦点边框留出空间',
          );
          await parameterDialog.locator('summary').click();
          await parameterDialog
            .getByRole('switch', { name: '自定义推理配置', exact: true })
            .check();
          await parameterDialog
            .getByLabel('推理档位（从低到高）', { exact: true })
            .fill('low, high');
          await chooseSelectOption(
            page,
            parameterDialog.getByLabel('默认档位', { exact: true }),
            'high',
          );
          await page.screenshot({
            path: join(project, 'artifacts/model-capabilities-layout.png'),
            animations: 'disabled',
          });
          await parameterDialog.getByRole('switch', { name: '允许关闭推理', exact: true }).check();
          assert.equal(
            await parameterDialog.getByRole('switch').count(),
            9,
            '能力和推理配置应统一使用开关',
          );
          await chooseSelectOption(
            page,
            parameterDialog.getByLabel('请求字段格式', { exact: true }),
            '自定义 JSON 映射',
          );
          const reasoningPatches = {
            low: { thinking: { type: 'enabled', budget_tokens: 2048 } },
            high: { thinking: { type: 'enabled', budget_tokens: 8192 } },
            off: { thinking: { type: 'disabled' } },
          };
          await parameterDialog
            .getByLabel('各档位的 JSON 参数', { exact: true })
            .fill('{"low":{"messages":[]}}');
          await parameterDialog.getByRole('button', { name: '完成', exact: true }).click();
          assert.match(await parameterDialog.getByRole('alert').textContent(), /检查 JSON 映射/);
          await parameterDialog
            .getByLabel('各档位的 JSON 参数', { exact: true })
            .fill(JSON.stringify(reasoningPatches, null, 2));
          await chooseSelectOption(
            page,
            parameterDialog.getByLabel('预览档位', { exact: true }),
            'off',
          );
          assert.deepEqual(
            JSON.parse(
              await parameterDialog.locator('.settings-reasoning-preview pre').textContent(),
            ),
            reasoningPatches.off,
          );
          await parameterDialog.locator('.settings-reasoning-preview').scrollIntoViewIfNeeded();
          const dialogBounds = await parameterDialog.boundingBox();
          const footerBounds = await parameterDialog
            .locator('.settings-model-parameters-footer')
            .boundingBox();
          assert.ok(
            dialogBounds.y >= 0 &&
              dialogBounds.y + dialogBounds.height <=
                (await page.evaluate(() => window.innerHeight)) + 1,
            '展开推理映射后弹窗应完全位于窗口内',
          );
          assert.ok(
            footerBounds.y + footerBounds.height <= dialogBounds.y + dialogBounds.height,
            '操作区始终留在弹窗内',
          );
          assert.ok(
            await parameterDialog
              .locator('.settings-model-parameters-body')
              .evaluate((element) => element.scrollHeight > element.clientHeight),
            '长内容应在弹窗内部滚动',
          );
          await page.screenshot({
            path: join(project, 'artifacts/model-capabilities-reasoning.png'),
            animations: 'disabled',
          });
          await parameterDialog.getByRole('button', { name: '完成', exact: true }).click();
          assert.equal(
            await firstModelRow.locator('.settings-model-context').textContent(),
            '800K',
          );
          await secondModelRow.getByRole('button', { name: /^模型参数 / }).click();
          await parameterDialog.getByLabel('最大输出 Token', { exact: true }).fill('4096');
          await parameterDialog.getByLabel('温度', { exact: true }).fill('0.8');
          await parameterDialog.getByRole('button', { name: '完成', exact: true }).click();
          await page.getByRole('button', { name: '保存设置', exact: true }).click();
          await page.getByRole('status').filter({ hasText: '模型设置已保存' }).waitFor();
          await waitForModelProfileCount(page, 1);
          const savedSettings = await page.evaluate(() => window.limea.getModelSettings());
          assert.equal(savedSettings.configured, true);
          assert.equal(savedSettings.baseURL, 'http://127.0.0.1:45999/v1');
          assert.equal('apiKey' in savedSettings, false);
          assert.equal(savedSettings.profiles.length, 1);
          assert.equal('apiKey' in savedSettings.profiles[0], false);
          assert.equal(
            'encryptedApiKey' in savedSettings.profiles[0],
            false,
            '桥接接口不能暴露加密密钥',
          );
          assert.equal(savedSettings.profiles[0].providerId, 'deepseek');
          assert.equal(
            savedSettings.profiles[0].protocol,
            'chat-completions',
            '支持的协议应随档案一起保存',
          );
          assert.equal(savedSettings.profiles[0].models.length, 2);
          const firstMetadata = savedSettings.profiles[0].models.find(
            (model) => model.offeringId === firstOfferingId,
          ).metadata;
          expectedModelMetadata = firstMetadata;
          assert.deepEqual(firstMetadata, {
            contextWindow: 800999,
            input: { image: true, audio: false },
            structuredOutput: true,
            reasoning: {
              protocol: 'chat-completions',
              levels: ['low', 'high'],
              defaultLevel: 'high',
              allowOff: true,
              mapping: 'custom',
              patches: reasoningPatches,
            },
          });
          assert.equal(
            savedSettings.profiles[0].models.find((model) => model.offeringId === secondOfferingId)
              .metadata,
            undefined,
            '能力覆盖不能泄漏到同档案的其他模型',
          );
          assert.equal(savedSettings.profiles[0].defaultOfferingId, secondOfferingId);
          assert.equal(savedSettings.offeringId, secondOfferingId, '首次使用档案应选择默认模型');
          assert.deepEqual(savedSettings.settings, { maxOutputTokens: 4096, temperature: 0.8 });
          const deepseekProfileId = savedSettings.activeProfileId;
          expectedProfileId = deepseekProfileId;
          expectedSelectedOfferingId = firstOfferingId;
          expectedDefaultOfferingId = secondOfferingId;
          await chooseNewModelService(page, 'deepseek', 'deepseek');
          assert.equal(
            await page.locator('#model-service-name').inputValue(),
            initialServiceName,
            '成功保存后再次添加同渠道应使用初始名称',
          );
          assert.equal(
            await page.locator('#model-base-url').inputValue(),
            deepseekChannel.protocolBaseURLs[defaultProtocol],
            '再次添加同渠道应填写目录预设，不能沿用上次自定义地址草稿',
          );
          assert.equal(
            await page.locator('#model-api-key').inputValue(),
            '',
            '再次添加同渠道不能沿用上次密钥草稿',
          );
          assert.equal(
            await page.locator('.settings-profile-model-row').count(),
            1,
            '再次添加同渠道应从初始模型开始',
          );
          assert.equal(
            await page.locator('.settings-profile-model-row').getAttribute('data-offering-id'),
            firstOfferingId,
          );
          assert.equal(
            await page
              .locator(`.settings-protocol-option[data-protocol="${defaultProtocol}"]`)
              .getAttribute('aria-pressed'),
            'true',
          );
          await page.locator('.settings-model-back').click();
          await page.locator('.settings-model-back').click();
          const deepseekCard = page
            .locator('.settings-profile-card')
            .filter({ hasText: '本地 DeepSeek 测试' });
          const legacyDefaultAddress = await page.evaluate(
            (input) => window.limea.saveModelSettings(input),
            {
              profileId: deepseekProfileId,
              providerId: 'deepseek',
              protocol: 'chat-completions',
              name: savedSettings.profiles[0].name,
              defaultOfferingId: savedSettings.profiles[0].defaultOfferingId,
              models: savedSettings.profiles[0].models,
              apiKey: '',
              makeActive: true,
            },
          );
          assert.equal(
            legacyDefaultAddress.baseURL,
            null,
            '回归场景应模拟未保存自定义地址的旧档案',
          );
          await page.reload();
          await page.getByRole('complementary', { name: '最近会话' }).waitFor();
          await page.locator('.sidebar-settings').click();
          await waitForModelProfileCount(page, 1);
          await deepseekCard.getByRole('button', { name: '编辑', exact: true }).click();
          assert.equal(
            await page.locator('#model-base-url').inputValue(),
            defaultEndpoint,
            '编辑地址为空的旧档案也应实际填写当前协议预设',
          );
          await page.locator('#model-base-url').fill('http://127.0.0.1:45999/v1');
          await page.getByRole('button', { name: '保存设置', exact: true }).click();
          await page.getByRole('status').filter({ hasText: '模型设置已保存' }).waitFor();
          await deepseekCard.getByRole('button', { name: '编辑', exact: true }).click();
          assert.equal(
            await page.locator('#model-api-key').inputValue(),
            '',
            '编辑已保存配置不应回显密钥',
          );
          assert.equal(
            await page.locator('#model-base-url').inputValue(),
            'http://127.0.0.1:45999/v1',
          );
          assert.equal(
            await page
              .locator('.settings-protocol-option[data-protocol="chat-completions"]')
              .getAttribute('aria-pressed'),
            'true',
          );
          assert.equal(await page.locator('.settings-profile-model-row').count(), 2);
          await page.getByRole('button', { name: '添加模型', exact: true }).click();
          await pickerDialog
            .locator(`[role="switch"][data-offering-id="${firstOfferingId}"]`)
            .uncheck();
          await pickerDialog
            .locator(`[role="switch"][data-offering-id="${firstOfferingId}"]`)
            .check();
          await pickerDialog.getByRole('button', { name: '完成', exact: true }).click();
          const selectedReleaseOrder = await page.evaluate(
            async (offeringIds) => {
              const channels = (await window.limea.listModelServices()).flatMap(
                (vendor) => vendor.channels,
              );
              return channels
                .find((channel) => channel.providerId === 'deepseek')
                .models.filter((model) => offeringIds.includes(model.offeringId))
                .map((model) => model.offeringId);
            },
            [firstOfferingId, secondOfferingId],
          );
          assert.deepEqual(
            await page
              .locator('.settings-profile-model-row')
              .evaluateAll((elements) => elements.map((element) => element.dataset.offeringId)),
            selectedReleaseOrder,
            '关闭后重新开启模型不能让较新模型排到后面',
          );
          await firstModelRow.getByRole('button', { name: /^模型参数 / }).click();
          assert.equal(
            await parameterDialog.getByLabel('上下文窗口', { exact: true }).inputValue(),
            '800999',
          );
          assert.equal(
            await parameterDialog.getByLabel('最大输出 Token', { exact: true }).inputValue(),
            '2048',
            '重新开启已有模型应保留请求参数',
          );
          assert.equal(
            await parameterDialog.getByLabel('温度', { exact: true }).inputValue(),
            '0.2',
          );
          assert.equal(
            await parameterDialog.getByRole('switch', { name: '图片', exact: true }).isChecked(),
            true,
          );
          await parameterDialog
            .getByRole('button', { name: '恢复继承与默认值', exact: true })
            .click();
          assert.equal(
            await parameterDialog.getByLabel('上下文窗口', { exact: true }).inputValue(),
            '',
          );
          assert.equal(
            await parameterDialog.getByRole('switch', { name: '图片', exact: true }).isChecked(),
            initialImageEnabled,
            '恢复后应重新使用目录开关状态',
          );
          await parameterDialog.getByRole('button', { name: '取消', exact: true }).click();
          await firstModelRow.getByRole('button', { name: /^模型参数 / }).click();
          assert.equal(
            await parameterDialog.getByLabel('上下文窗口', { exact: true }).inputValue(),
            '800999',
            '取消恢复不能改写档案草稿',
          );
          await parameterDialog.getByLabel('上下文窗口', { exact: true }).fill('900999');
          await page.keyboard.press('Escape');
          assert.equal(
            await firstModelRow.locator('.settings-model-context').textContent(),
            '800K',
            'Escape 应丢弃未完成编辑',
          );
          await secondModelRow.getByRole('button', { name: /^模型参数 / }).click();
          await parameterDialog.waitFor();
          assert.equal(
            await parameterDialog.getByLabel('温度', { exact: true }).inputValue(),
            '0.8',
          );
          await parameterDialog.getByRole('button', { name: '完成', exact: true }).click();
          const editorWindowSize = await app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()[0].getSize(),
          );
          await app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()[0].setSize(1280, 1200),
          );
          await page.locator('.settings-page:visible').evaluate((element) => {
            element.scrollTop = 0;
          });
          await page.mouse.move(30, 25);
          await page.screenshot({ path: join(project, 'artifacts/model-profile-editor.png') });
          await app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()[0].setSize(840, 820),
          );
          await page.waitForFunction(() => window.innerWidth <= 850);
          const editorOverflow = await page
            .locator('.settings-model-detail')
            .evaluate((element) => element.scrollWidth - element.clientWidth);
          const pageOverflow = await page
            .locator('.settings-page:visible')
            .evaluate((element) => element.scrollWidth - element.clientWidth);
          assert.ok(
            editorOverflow <= 1 && pageOverflow <= 1,
            '窄窗口中表单和设置页不能产生横向溢出',
          );
          await page.locator('.settings-page:visible').evaluate((element) => {
            element.scrollTop = 0;
          });
          await page.screenshot({
            path: join(project, 'artifacts/model-profile-editor-narrow.png'),
          });
          await app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()[0].setSize(840, 620),
          );
          await firstModelRow.getByRole('button', { name: /^模型参数 / }).click();
          await parameterDialog.waitFor();
          await parameterDialog
            .locator('.settings-capability-group')
            .first()
            .scrollIntoViewIfNeeded();
          const narrowDialogBounds = await parameterDialog.boundingBox();
          const narrowFooterBounds = await parameterDialog
            .locator('.settings-model-parameters-footer')
            .boundingBox();
          assert.ok(
            narrowDialogBounds.y >= 0 &&
              narrowDialogBounds.y + narrowDialogBounds.height <=
                (await page.evaluate(() => window.innerHeight)) + 1,
            '矮窗口中弹窗应受窗口高度约束',
          );
          assert.ok(
            narrowFooterBounds.y + narrowFooterBounds.height <=
              narrowDialogBounds.y + narrowDialogBounds.height,
            '矮窗口中操作区不能被正文挤出父容器',
          );
          assert.ok(
            await parameterDialog
              .locator('.settings-model-parameters-body')
              .evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
            '开关选项应在父容器内换行，不能横向溢出',
          );
          assert.equal(
            await parameterDialog.evaluate((element) => element.closest('.settings-page')),
            null,
            '弹窗应挂载在页面顶层，不能受设置表单父容器影响',
          );
          await page.screenshot({
            path: join(project, 'artifacts/model-capabilities-narrow.png'),
            animations: 'disabled',
          });
          await parameterDialog.getByRole('button', { name: '取消', exact: true }).click();
          await app.evaluate(
            ({ BrowserWindow }, [width, height]) =>
              BrowserWindow.getAllWindows()[0].setSize(width, height),
            editorWindowSize,
          );
          await page.locator('.settings-model-back').click();

          await page.getByRole('button', { name: '添加模型服务商', exact: true }).click();
          const vendorCards = page.locator('.settings-vendor-card');
          const firstVendorBounds = await vendorCards.nth(0).boundingBox();
          const secondVendorBounds = await vendorCards.nth(1).boundingBox();
          const thirdVendorBounds = await vendorCards.nth(2).boundingBox();
          assert.ok(
            firstVendorBounds.width > firstVendorBounds.height &&
              Math.abs(firstVendorBounds.y - secondVendorBounds.y) < 2 &&
              thirdVendorBounds.y > firstVendorBounds.y,
            '厂商应展示为两列矩形卡片',
          );
          const loadedVendorIcons = await vendorCards.evaluateAll(async (cards) =>
            Promise.all(
              cards.map(async (card) => {
                const image = card.querySelector('img');
                if (image) {
                  if (!image.complete)
                    await new Promise((resolve) =>
                      image.addEventListener('load', resolve, { once: true }),
                    );
                  return image.naturalWidth > 0;
                }
                const icon = [...card.querySelectorAll('[style]')].find(
                  (element) => getComputedStyle(element).maskImage !== 'none',
                );
                const source =
                  icon && getComputedStyle(icon).maskImage.match(/^url\(["']?(.*?)["']?\)$/)?.[1];
                if (!source) return false;
                return new Promise((resolve) => {
                  const loaded = new Image();
                  loaded.onload = () => resolve(loaded.naturalWidth > 0);
                  loaded.onerror = () => resolve(false);
                  loaded.src = source;
                });
              }),
            ),
          );
          assert.deepEqual(loadedVendorIcons, Array(20).fill(true), '服务商图标应全部加载');
          assert.equal(await vendorCards.nth(6).getAttribute('data-vendor-id'), 'alibaba');
          assert.equal(await vendorCards.nth(7).getAttribute('data-vendor-id'), 'qwen');
          assert.equal(await vendorCards.nth(11).getAttribute('data-vendor-id'), 'xai');
          assert.equal(await vendorCards.nth(12).getAttribute('data-vendor-id'), 'meta');
          await page.mouse.move(30, 25);
          await page.screenshot({ path: join(project, 'artifacts/model-vendor-picker.png') });
          await page.locator('.settings-vendor-card[data-vendor-id="bytedance"]').click();
          assert.equal(
            await page.locator('.settings-channel-card').count(),
            3,
            '火山方舟应分别展示普通接口和两个套餐',
          );
          const services = await page.evaluate(() => window.limea.listModelServices());
          assert.equal(services.length, 20);
          assert.deepEqual(
            (
              await page
                .locator('.settings-channel-card')
                .evaluateAll((elements) => elements.map((element) => element.dataset.providerId))
            ).sort(),
            services
              .find((vendor) => vendor.vendorId === 'bytedance')
              .channels.map((channel) => channel.providerId)
              .sort(),
            '套餐选项应来自维护的模型目录',
          );
          await page.mouse.move(30, 25);
          await page.screenshot({ path: join(project, 'artifacts/model-service-picker.png') });
          await page
            .locator('.settings-channel-card[data-provider-id="volcengine-agent-plan"]')
            .click();
          assert.equal(
            await page.locator('#model-api-key').inputValue(),
            '',
            '新服务商不能沿用原密钥',
          );
          const volcanoChannel = services
            .flatMap((vendor) => vendor.channels)
            .find((channel) => channel.providerId === 'volcengine-agent-plan');
          assert.equal(
            await page.locator('#model-base-url').inputValue(),
            volcanoChannel.protocolBaseURLs[volcanoChannel.defaultProtocol] ?? '',
            '新服务商应使用自己的协议预设地址',
          );
          await page.getByRole('button', { name: '保存设置', exact: true }).click();
          assert.equal(
            await page.getByRole('alert').textContent(),
            '请输入接口密钥。',
            '新增服务商需要独立填写密钥',
          );
          await page.locator('#model-service-name').fill('火山 Agent Plan 测试');
          await page.locator('#model-api-key').fill('limea-volcano-ui-test-key');
          await page.locator('#model-base-url').fill('http://127.0.0.1:45998/v1');
          await page.locator('.settings-protocol-option[data-protocol="responses"]').click();
          assert.equal(
            await page.locator('#model-base-url').inputValue(),
            'http://127.0.0.1:45998/v1',
          );
          await page.locator('#model-base-url').fill('');
          await page.getByRole('button', { name: '保存设置', exact: true }).click();
          await waitForModelProfileCount(page, 2);
          const multipleSettings = await page.evaluate(() => window.limea.getModelSettings());
          assert.equal(
            multipleSettings.activeProfileId,
            deepseekProfileId,
            '新增套餐不能覆盖当前模型',
          );
          assert.equal(multipleSettings.baseURL, savedSettings.baseURL);
          assert.equal(
            multipleSettings.profiles.find((profile) => profile.profileId === deepseekProfileId)
              .baseURL,
            'http://127.0.0.1:45999/v1',
          );
          const volcanoCard = page
            .locator('.settings-profile-card')
            .filter({ hasText: '火山 Agent Plan 测试' });
          assert.equal(
            await volcanoCard.getByRole('button', { name: '设为当前', exact: true }).isDisabled(),
            true,
            '当前协议没有预设或自定义地址时不能设为当前',
          );
          assert.match(await volcanoCard.textContent(), /需要填写接口地址/);
          const cards = await page.locator('.settings-profile-card').all();
          const firstCardBounds = await cards[0].boundingBox();
          const secondCardBounds = await cards[1].boundingBox();
          assert.ok(
            Math.abs(firstCardBounds.x - secondCardBounds.x) < 2 &&
              secondCardBounds.y >= firstCardBounds.y + firstCardBounds.height,
            '多套配置应按单列紧凑列表依次展示',
          );
          assert.equal(
            await page
              .locator('.settings-profile-card[data-current="true"]')
              .getByRole('button', { name: '设为当前', exact: true })
              .count(),
            0,
            '当前档案不再显示设为当前',
          );
          const persistedText = await readFile(
            join(userData, 'settings/model-profile.json'),
            'utf8',
          );
          assert.equal(
            persistedText.includes('limea-local-ui-test-key'),
            false,
            '密钥不能以明文落盘',
          );
          assert.equal(
            persistedText.includes('limea-volcano-ui-test-key'),
            false,
            '各套餐密钥不能以明文落盘',
          );
          const { version, profiles: persistedProfiles } = JSON.parse(persistedText);
          assert.equal(version, 5);
          assert.equal(persistedProfiles.length, 2);
          assert.ok(
            persistedProfiles.every(
              (profile) =>
                typeof profile.encryptedApiKey === 'string' && profile.encryptedApiKey.length > 0,
            ),
          );
          assert.notEqual(
            persistedProfiles[0].encryptedApiKey,
            persistedProfiles[1].encryptedApiKey,
            '每套配置应保存独立密钥',
          );
          const persistedDeepseek = persistedProfiles.find(
            (profile) => profile.profileId === deepseekProfileId,
          );
          assert.equal(persistedDeepseek.models.length, 2, '多个模型应保存在一个档案内');
          assert.ok(
            persistedDeepseek.models.every(
              (model) =>
                !('encryptedApiKey' in model) && !('apiKey' in model) && !('baseURL' in model),
            ),
            '档案内模型应共享档案密钥和地址',
          );
          const volcanoProfile = multipleSettings.profiles.find(
            (profile) => profile.profileId !== deepseekProfileId,
          );
          assert.equal(volcanoProfile.protocol, 'responses', '缺少端点的协议可以保存为非活动档案');
          await volcanoCard.getByRole('button', { name: '编辑', exact: true }).click();
          assert.equal(
            await page
              .locator('.settings-protocol-option[data-protocol="responses"]')
              .getAttribute('aria-pressed'),
            'true',
            '重新打开档案应保留协议选择',
          );
          assert.equal(await page.locator('#model-api-key').inputValue(), '');
          assert.equal(
            await page.locator('#model-base-url').inputValue(),
            '',
            '缺省的协议地址不能借用其他协议预设',
          );
          const pickerWindowSize = await app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()[0].getSize(),
          );
          await app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()[0].setSize(840, 620),
          );
          await page.getByRole('button', { name: '添加模型', exact: true }).click();
          await pickerDialog.waitFor();
          assert.equal(
            await pickerDialog.getByRole('switch').count(),
            volcanoChannel.models.length,
            '弹窗应展示当前渠道的全部可选模型',
          );
          assert.deepEqual(
            await pickerDialog
              .getByRole('switch')
              .evaluateAll((elements) => elements.map((element) => element.dataset.offeringId)),
            volcanoChannel.models.map((model) => model.offeringId),
            '添加模型弹窗应采用目录的发布日期降序',
          );
          assert.deepEqual(
            new Set(
              await pickerDialog
                .locator('[data-model-brand]')
                .evaluateAll((elements) => elements.map((element) => element.dataset.modelBrand)),
            ),
            new Set(['deepseek', 'doubao', 'glm', 'kimi', 'minimax']),
            '同一聚合渠道应展示各模型自己的品牌',
          );
          const glmIcon = pickerDialog.locator('[data-model-brand="glm"] > span').first();
          assert.match(
            await glmIcon.getAttribute('style'),
            /zai\.svg|Z\.ai/,
            'GLM 应使用 Z.ai 的原始图形',
          );
          await pickerDialog.getByRole('switch').last().scrollIntoViewIfNeeded();
          const pickerBounds = await pickerDialog.boundingBox();
          const pickerFooterBounds = await pickerDialog
            .locator('.settings-model-dialog-footer')
            .boundingBox();
          assert.ok(
            pickerBounds.y >= 0 &&
              pickerBounds.y + pickerBounds.height <=
                (await page.evaluate(() => window.innerHeight)) + 1,
            '模型选择弹窗应受窗口高度约束',
          );
          assert.ok(
            pickerFooterBounds.y + pickerFooterBounds.height <=
              pickerBounds.y + pickerBounds.height,
            '模型较多时底部操作区不能被列表挤出',
          );
          assert.ok(
            await pickerDialog
              .locator('.settings-catalog-model-options')
              .evaluate((element) => element.scrollHeight > element.clientHeight),
            '模型较多时列表应在弹窗内滚动',
          );
          assert.ok(
            await pickerDialog.evaluate(
              (element) => element.scrollWidth <= element.clientWidth + 1,
            ),
            '窄窗口中模型弹窗不能横向溢出',
          );
          await page.screenshot({
            path: join(project, 'artifacts/model-picker-dialog-long.png'),
            animations: 'disabled',
          });
          await pickerDialog.locator('[role="switch"][aria-checked="false"]').first().check();
          await pickerDialog.getByRole('button', { name: '关闭弹窗', exact: true }).click();
          assert.equal(
            await page.locator('.settings-profile-model-row').count(),
            1,
            '关闭按钮也应丢弃本次选择',
          );
          await app.evaluate(
            ({ BrowserWindow }, [width, height]) =>
              BrowserWindow.getAllWindows()[0].setSize(width, height),
            pickerWindowSize,
          );
          await page.locator('.settings-model-back').click();
          // 直接经过桥接检查策略边界，避免仅验证页面按钮的禁用状态。
          for (const profileId of [deepseekProfileId, `  ${deepseekProfileId}  `]) {
            const rejected = await page.evaluate(
              async (input) => {
                try {
                  await window.limea.saveModelSettings(input);
                  return false;
                } catch {
                  return true;
                }
              },
              {
                profileId,
                providerId: volcanoProfile.providerId,
                protocol: volcanoProfile.protocol,
                defaultOfferingId: volcanoProfile.defaultOfferingId,
                models: volcanoProfile.models,
                name: '不能替换活动连接',
                apiKey: 'limea-rejected-active-switch-key',
                makeActive: true,
              },
            );
            assert.equal(rejected, true, '普通或带空白的档案编号都不能显式启用待接入套餐');
            assert.deepEqual(
              await page.evaluate(() => window.limea.getModelSettings()),
              multipleSettings,
              '拒绝活动连接修改后配置应保持不变',
            );
          }
          const crossChannelRejected = await page.evaluate(
            async (input) => {
              try {
                await window.limea.saveModelSettings(input);
                return false;
              } catch {
                return true;
              }
            },
            {
              profileId: volcanoProfile.profileId,
              providerId: 'deepseek',
              protocol: 'chat-completions',
              defaultOfferingId: savedSettings.profiles[0].defaultOfferingId,
              models: savedSettings.profiles[0].models,
              name: '不能沿用其他厂商密钥',
              apiKey: '',
              makeActive: false,
            },
          );
          assert.equal(crossChannelRejected, true, '非活动配置跨厂商切换时不能用空密钥复用原密钥');
          const missingEndpointRejected = await page.evaluate(
            async (input) => {
              try {
                await window.limea.saveModelSettings(input);
                return false;
              } catch {
                return true;
              }
            },
            {
              profileId: volcanoProfile.profileId,
              providerId: volcanoProfile.providerId,
              protocol: 'responses',
              defaultOfferingId: volcanoProfile.defaultOfferingId,
              models: volcanoProfile.models,
              apiKey: '',
              makeActive: true,
            },
          );
          assert.equal(missingEndpointRejected, true, '缺少协议地址的档案不能被显式设为活动档案');
          const foreignModelRejected = await page.evaluate(
            async (input) => {
              try {
                await window.limea.saveModelSettings(input);
                return false;
              } catch {
                return true;
              }
            },
            {
              profileId: deepseekProfileId,
              providerId: 'deepseek',
              protocol: 'chat-completions',
              defaultOfferingId: secondOfferingId,
              models: [...savedSettings.profiles[0].models, ...volcanoProfile.models],
              apiKey: '',
            },
          );
          assert.equal(foreignModelRejected, true, '档案不能加入其他渠道的模型');
          const foreignSelectionRejected = await page.evaluate(
            async ({ profileId, offeringId }) => {
              try {
                await window.limea.selectModelProfile(profileId, offeringId);
                return false;
              } catch {
                return true;
              }
            },
            { profileId: deepseekProfileId, offeringId: volcanoProfile.defaultOfferingId },
          );
          assert.equal(foreignSelectionRejected, true, '聊天模型选择不能跨档案使用未配置模型');
          const outputTokenCap = services
            .flatMap((vendor) => vendor.channels)
            .find((channel) => channel.providerId === 'deepseek')
            .models.find((model) => model.offeringId === firstOfferingId).maxOutputTokens;
          assert.ok(
            Number.isSafeInteger(outputTokenCap) && outputTokenCap > 0,
            '应从维护的目录读取该模型的输出预算上限',
          );
          const oversizedOutputRejected = await page.evaluate(
            async (input) => {
              try {
                await window.limea.saveModelSettings(input);
                return false;
              } catch {
                return true;
              }
            },
            {
              profileId: deepseekProfileId,
              providerId: 'deepseek',
              protocol: 'chat-completions',
              name: savedSettings.profiles[0].name,
              baseURL: savedSettings.baseURL,
              defaultOfferingId: secondOfferingId,
              models: savedSettings.profiles[0].models.map((model) =>
                model.offeringId === firstOfferingId
                  ? {
                      ...model,
                      settings: { ...model.settings, maxOutputTokens: outputTokenCap + 1 },
                    }
                  : model,
              ),
              apiKey: '',
            },
          );
          assert.equal(
            oversizedOutputRejected,
            true,
            '真实桥接必须拒绝超过目录输出预算上限的模型参数',
          );
          assert.deepEqual(
            await page.evaluate(() => window.limea.getModelSettings()),
            multipleSettings,
            '输出预算越界不能改变已保存档案',
          );
          assert.equal(
            await readFile(join(userData, 'settings/model-profile.json'), 'utf8'),
            persistedText,
            '输出预算越界不能改动档案文件',
          );
          assert.deepEqual(
            await page.evaluate(() => window.limea.getModelSettings()),
            multipleSettings,
            '拒绝跨渠道修改后配置应保持不变',
          );
          assert.equal(
            await readFile(join(userData, 'settings/model-profile.json'), 'utf8'),
            persistedText,
            '被拒绝的修改不能改动落盘内容或密钥',
          );
          await page.mouse.move(30, 25);
          await page.screenshot({ path: join(project, 'artifacts/model-services.png') });
          await page.screenshot({ path: join(project, 'artifacts/model-settings.png') });
          await page.locator('.settings-back').click();
          const modelSelector = page.locator('.chat-composer-model-trigger');
          assert.equal(
            await page.evaluate(async (profileId) => {
              return (await window.limea.getModelSettings()).activeProfileId === profileId;
            }, deepseekProfileId),
            true,
            '聊天栏应保持当前模型档案',
          );
          await modelSelector.click();
          assert.equal(
            await page
              .locator(`.chat-model-menu-provider[data-profile-id="${volcanoProfile.profileId}"]`)
              .getAttribute('aria-disabled'),
            'true',
            '缺少协议地址的档案不能从聊天中选择',
          );
          await page.keyboard.press('Escape');
          await modelSelector.click();
          await page
            .locator(`.chat-model-menu-provider[data-profile-id="${deepseekProfileId}"]`)
            .hover();
          await page.locator('.chat-model-menu-item').first().waitFor();
          assert.equal(
            await page.locator('.chat-model-menu-item').count(),
            2,
            '档案子菜单只能展示该档案保存的模型',
          );
          await page
            .locator(`.chat-model-menu-item[data-offering-id="${firstOfferingId}"]`)
            .click();
          await page.waitForFunction(
            async (offeringId) => (await window.limea.getModelSettings()).offeringId === offeringId,
            firstOfferingId,
          );
          const selectedSettings = await page.evaluate(() => window.limea.getModelSettings());
          assert.equal(selectedSettings.activeProfileId, deepseekProfileId);
          assert.deepEqual(
            selectedSettings.settings,
            { maxOutputTokens: 2048, temperature: 0.2 },
            '聊天选择具体模型应投影该模型的独立参数',
          );
          assert.equal(
            selectedSettings.profiles[0].defaultOfferingId,
            secondOfferingId,
            '临时模型选择不能修改档案默认模型',
          );
          await page.locator('.sidebar-settings').click();
        } else {
          await waitForModelProfileCount(page, 2);
          const restoredSettings = await page.evaluate(() => window.limea.getModelSettings());
          assert.equal(restoredSettings.configured, true, '模型连接应在应用重启后保留');
          assert.equal(restoredSettings.profiles.length, 2, '多套配置应在应用重启后保留');
          assert.equal(restoredSettings.baseURL, 'http://127.0.0.1:45999/v1');
          assert.equal(restoredSettings.activeProfileId, expectedProfileId);
          assert.equal(
            restoredSettings.offeringId,
            expectedSelectedOfferingId,
            '具体聊天模型选择应在重启后保留',
          );
          assert.deepEqual(restoredSettings.settings, { maxOutputTokens: 2048, temperature: 0.2 });
          assert.equal(
            restoredSettings.profiles.find((profile) => profile.profileId === expectedProfileId)
              .models.length,
            2,
          );
          assert.deepEqual(
            restoredSettings.profiles
              .find((profile) => profile.profileId === expectedProfileId)
              .models.find((model) => model.offeringId === expectedSelectedOfferingId).metadata,
            expectedModelMetadata,
            '实际桌面重启后能力与推理配置应完整保留',
          );
          assert.equal(
            restoredSettings.profiles.find((profile) => profile.profileId === expectedProfileId)
              .protocol,
            'chat-completions',
            '支持的协议应在重启后保留',
          );
          assert.equal(
            restoredSettings.profiles.find((profile) => profile.profileId !== expectedProfileId)
              .protocol,
            'responses',
            '缺少协议地址的非活动档案也应在重启后保留',
          );
          const restoredDeepseek = page
            .locator('.settings-profile-card')
            .filter({ hasText: '本地 DeepSeek 测试' });
          await restoredDeepseek.getByRole('button', { name: '编辑', exact: true }).click();
          assert.equal(
            await page.locator('#model-api-key').inputValue(),
            '',
            '重启后编辑配置仍不能回显密钥',
          );
          const activeModelRow = page.locator(
            `.settings-profile-model-row[data-offering-id="${expectedSelectedOfferingId}"]`,
          );
          await activeModelRow.getByRole('button', { name: /^移除模型 / }).click();
          assert.equal(await page.locator('.settings-profile-model-row').count(), 1);
          await page.getByRole('button', { name: '保存设置', exact: true }).click();
          await waitForModelProfileCount(page, 2);
          const afterRemovingActive = await page.evaluate(() => window.limea.getModelSettings());
          assert.equal(
            afterRemovingActive.offeringId,
            expectedDefaultOfferingId,
            '移除活动模型后应回到档案默认模型',
          );
          assert.equal(
            afterRemovingActive.profiles.find((profile) => profile.profileId === expectedProfileId)
              .models.length,
            1,
          );
          assert.deepEqual(afterRemovingActive.settings, {
            maxOutputTokens: 4096,
            temperature: 0.8,
          });
        }
        await page.locator('.settings-back').click();
        const draftInput = page.locator('.cy-composer textarea');
        const emptyInputHeight = (await draftInput.boundingBox()).height;
        assert.equal(
          await draftInput.evaluate((element) => getComputedStyle(element).fieldSizing),
          'content',
        );
        await draftInput.fill(
          Array.from({ length: 5 }, (_, index) => `第${index + 1}行`).join('\n'),
        );
        assert.ok(
          (await draftInput.boundingBox()).height > emptyInputHeight,
          '多行草稿应随内容扩展高度',
        );
        await draftInput.fill(
          Array.from({ length: 20 }, (_, index) => `第${index + 1}行`).join('\n'),
        );
        const inputDimensions = await draftInput.evaluate((element) => ({
          height: element.getBoundingClientRect().height,
          lineHeight: Number.parseFloat(getComputedStyle(element).lineHeight),
          scrollHeight: element.scrollHeight,
          clientHeight: element.clientHeight,
        }));
        assert.ok(inputDimensions.height <= inputDimensions.lineHeight * 7 + 1);
        assert.ok(
          inputDimensions.scrollHeight > inputDimensions.clientHeight,
          '超过七行后在输入框内部滚动',
        );
        await draftInput.fill('');
        assert.ok(Math.abs((await draftInput.boundingBox()).height - emptyInputHeight) < 1);
        await draftInput.fill('进入设置前未发送的草稿');
        await page.locator('.sidebar-settings').click();
        await page.locator('.settings-page:visible').waitFor();
        await page.locator('.settings-back').click();
        assert.equal(await draftInput.inputValue(), '进入设置前未发送的草稿');
        await draftInput.fill('');
        assert.equal(await page.title(), 'LimeA');
        const info = await page.evaluate(() => window.limea.getAppInfo());
        assert.equal(info.name, 'LimeA');
        assert.equal(info.version, manifest.version);
        assert.equal(info.versions.electron, manifest.devDependencies.electron);
        assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
        const computer = await page.evaluate(() => window.limea.computerRequest({ kind: 'view' }));
        assert.equal(computer.enabled, false);
        assert.equal(computer.task, undefined);
        assert.equal(computer.selection, undefined);
        assert.deepEqual(await page.evaluate(() => Object.keys(window.limea)), [
          'openPluginWindow',
          'getExternalWorkState',
          'reviewExternalWorkApproval',
          'getExternalAgents',
          'chooseExternalAgentExecutable',
          'refreshExternalAgent',
          'clearExternalAgentExecutable',
          'getTeamWorkAgent',
          'setTeamWorkAgent',
          'momentsRequest',
          'mcp',
          'memory',
          'exportMemory',
          'connectionRequest',
          'knowledgeRequest',
          'terminalRequest',
          'computerRequest',
          'browserRequest',
          'browserMount',
          'listPluginMarket',
          'getPluginMarketIcon',
          'installMarketPlugin',
          'characterLibrary',
          'listPositionTemplates',
          'readPositionTemplate',
          'listCharacterMarket',
          'getCharacterMarketPreferences',
          'saveCharacterMarketPreferences',
          'getCharacterWorkIcon',
          'getCharacterMarketLikes',
          'getCharacterMarketComments',
          'getCharacterMarketDetail',
          'getCharacterMarketCover',
          'installMarketCharacter',
          'chooseCharacterImage',
          'importCharacterCard',
          'exportCharacterCard',
          'files',
          'getCharacterSettings',
          'saveCharacterSettings',
          'chooseCharacterAvatar',
          'saveSpeechPreferences',
          'getSpeechChannels',
          'speechProfileCommand',
          'saveSpeechChannel',
          'speechChannelAction',
          'chooseSpeechFile',
          'getSpeechVoices',
          'refreshSpeechVoices',
          'getSpeechSettings',
          'saveSpeechSettings',
          'startSpeech',
          'cancelSpeech',
          'getSpeechAudio',
          'uploadSpeechAudio',
          'cloneSpeechVoice',
          'onSpeechEvent',
          'getSkills',
          'setSkillEnabled',
          'importSkill',
          'removeSkill',
          'rescanSkills',
          'openSkillsFolder',
          'getPluginSettings',
          'checkPluginSubmission',
          'getImageGenerationSettings',
          'testImageGenerationModel',
          'saveImageGenerationSettings',
          'getGeneratedImage',
          'retryGeneratedImageOutput',
          'getSearchSettings',
          'selectSearchProvider',
          'saveSearchSource',
          'testSearchProvider',
          'importPlugin',
          'setPluginEnabled',
          'setPluginTeamDirectEnabled',
          'setPluginViewMode',
          'removePlugin',
          'pluginCommand',
          'getTownEventSettings',
          'updateTownEventSettings',
          'getCommandSettings',
          'saveCommandSettings',
          'saveDefaultPermission',
          'getGitStatus',
          'commitChanges',
          'pushChanges',
          'getGraph',
          'listBranches',
          'switchBranch',
          'commandRuntime',
          'listCommands',
          'listSessionTodos',
          'listAutomations',
          'createAutomation',
          'updateAutomation',
          'runAutomationNow',
          'restartAutomation',
          'deleteAutomation',
          'listAutomationRuns',
          'deleteAutomationRun',
          'controlCommand',
          'listModelAttempts',
          'getModelAttempt',
          'getSessionCacheUsage',
          'sessionInput',
          'attachmentCreateDraft',
          'attachmentPick',
          'attachmentStageBytes',
          'attachmentCancel',
          'attachmentDiscardDraft',
          'attachmentListDraft',
          'attachmentPreview',
          'getUsageStats',
          'getFileChanges',
          'getLatestFileChanges',
          'getFileChangeDiff',
          'previewFileChangesRewind',
          'rewindFileChanges',
          'listQuestions',
          'answerQuestion',
          'continuePopQuiz',
          'getAskSettings',
          'saveAskSettings',
          'getModelPreferences',
          'saveModelPreferences',
          'getModelAssistanceSettings',
          'saveModelAssistanceSettings',
          'nextMessageSuggestion',
          'listApprovals',
          'decideApproval',
          'mountApprovalCard',
          'getAppInfo',
          'getAppUpdateState',
          'onAppUpdateStateChanged',
          'requestAppUpdate',
          'getAnnouncementState',
          'onAnnouncementStateChanged',
          'refreshAnnouncements',
          'acknowledgeAnnouncements',
          'getSystemLanguage',
          'getStartupState',
          'getUserProfile',
          'saveUserProfile',
          'getUserAvatar',
          'chooseUserAvatar',
          'clearUserAvatar',
          'getUserCover',
          'chooseUserCover',
          'clearUserCover',
          'getFirstLaunchState',
          'chooseFirstLaunchAvatar',
          'completeFirstLaunch',
          'skipFirstLaunch',
          'enterFirstLaunchWorkspace',
          'getAppearanceSettings',
          'saveAppearanceSettings',
          'getSiteIcon',
          'onStartupStateChanged',
          'getWindowState',
          'minimizeWindow',
          'toggleMaximizeWindow',
          'closeWindow',
          'openGameCenter',
          'gameCenterRequest',
          'quitApp',
          'onWindowStateChanged',
          'chooseWorkspace',
          'openProjectEditor',
          'pickProjectFolders',
          'closeProjectEditor',
          'saveProject',
          'getWorkspaces',
          'selectWorkspace',
          'removeWorkspace',
          'setWorkspaceArchived',
          'setWorkspaceOrder',
          'setPermission',
          'setReasoningLevel',
          'getSandboxState',
          'retrySandboxSetup',
          'getToolResult',
          'getMessageImage',
          'getImageAnnotation',
          'saveImageAnnotation',
          'planImageAnnotationInsert',
          'listSessions',
          'listWorkSessionAttention',
          'updateSessionSidebar',
          'branchConversation',
          'submitConversationCommand',
          'getConversationCommand',
          'listConversationCommands',
          'cancelConversationCommand',
          'retryConversationCommand',
          'getConversationBranch',
          'getSideChat',
          'startSideChatRun',
          'teamRoster',
          'teamGroup',
          'onGameCenterEvent',
          'onTeamGroupChanged',
          'getTeamOfficeSnapshot',
          'listTeamLetters',
          'listTeamDirectChats',
          'previewTeamGithubSkill',
          'confirmTeamGithubSkill',
          'listTeamSkills',
          'removeTeamSkill',
          'teamReplyModel',
          'listTeamWorkTasks',
          'getTeamReadSettings',
          'changeTeamReadSettings',
          'getTeamWorkProject',
          'setTeamWorkProject',
          'startTeamDirectRun',
          'openConversation',
          'closeConversation',
          'listMessages',
          'listChatModels',
          'listModelServices',
          'refreshPluginModelProvider',
          'setPluginModelDefault',
          'onModelProvidersChanged',
          'getModelSettings',
          'saveModelSettings',
          'selectModelProfile',
          'removeModelProfile',
          'subagentRequest',
          'startRun',
          'cancelRun',
          'onChatEvent',
        ]);
        assert.equal(startupState.phase, 'shell-ready');
        assert.equal(startupState.database.phase, 'ready');
        assert.equal(
          startupState.database.committed,
          JSON.parse(
            await readFile(
              join(project, 'src/infrastructure/database/migrations/manifest.json'),
              'utf8',
            ),
          ).length,
        );
        const database = new DatabaseSync(join(userData, 'storage/limea.sqlite'));
        try {
          if (run === 0)
            database
              .prepare(
                'INSERT INTO sessions(session_id, title, created_at, updated_at) VALUES (?, ?, ?, ?)',
              )
              .run('restart-proof', '宿主重启记录', 1, 1);
          assert.equal(
            database.prepare('SELECT title FROM sessions WHERE session_id = ?').get('restart-proof')
              .title,
            '宿主重启记录',
          );
        } finally {
          database.close();
        }

        const preferences = await app.evaluate(({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows()[0];
          // getLastWebPreferences 未进入当前 Electron 类型声明，按运行时形状断言读取。
          const prefs = (
            window.webContents as unknown as {
              getLastWebPreferences(): {
                sandbox: boolean;
                contextIsolation: boolean;
                nodeIntegration: boolean;
              };
            }
          ).getLastWebPreferences();
          return {
            sandbox: prefs.sandbox,
            contextIsolation: prefs.contextIsolation,
            nodeIntegration: prefs.nodeIntegration,
          };
        });
        assert.deepEqual(preferences, {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        });

        await page.reload();
        await page.getByRole('complementary', { name: '最近会话' }).waitFor();
        await waitForShellReady(page);
        await app.evaluate(({ app }) => app.emit('activate'));
        assert.equal(
          await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
          1,
        );

        if (run === 0) {
          await app.evaluate(({ app }) => {
            (app as AppProbe).testSecondInstanceReceived = false;
            app.once('second-instance', () => {
              (app as AppProbe).testSecondInstanceReceived = true;
            });
          });
          const duplicate = spawn(executablePath, [project], { env: environment, stdio: 'ignore' });
          try {
            const [code] = await once(duplicate, 'exit', { signal: AbortSignal.timeout(15_000) });
            assert.equal(code, 0);
            assert.equal(
              await app.evaluate(({ app }) => (app as AppProbe).testSecondInstanceReceived),
              true,
            );
            assert.equal(
              await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
              1,
            );
          } finally {
            if (duplicate.exitCode === null) duplicate.kill();
          }
        }
        await chooseProfileLanguage(page, 'English');
        assert.equal(await page.locator('html').getAttribute('lang'), 'en-US');
        await page.reload();
        await page.getByRole('complementary', { name: 'Recent conversations' }).waitFor();
        await waitForShellReady(page);
        assert.deepEqual(pageErrors, []);
        await app.evaluate(({ app, BrowserWindow }, reportPath) => {
          const fs = process.getBuiltinModule('fs');
          const events = [];
          const states = [];
          const contents = BrowserWindow.getAllWindows()[0].webContents;
          const send = contents.send.bind(contents);
          contents.send = (channel, ...args) => {
            if (channel === 'limea:app:startup-state-changed') states.push(args[0]);
            send(channel, ...args);
          };
          app.on('before-quit', (event) => events.push(event.defaultPrevented));
          app.on('will-quit', () => {
            fs.writeFileSync(
              reportPath,
              JSON.stringify({ events, states, windows: BrowserWindow.getAllWindows().length }),
            );
          });
        }, exitReport);
        if (run === 1) {
          const closed = app.waitForEvent('close');
          await page.locator('button.sidebar-profile').click();
          await page.getByRole('menuitem', { name: 'Quit LimeA' }).click();
          await closed;
        }
      } finally {
        await app.close();
      }
      assert.equal(electronProcess.exitCode, 0);
      const report = JSON.parse(await readFile(exitReport, 'utf8'));
      assert.deepEqual(report.events, [true, false]);
      assert.equal(report.windows, 0);
      assert.deepEqual(
        report.states.map((state) => state.phase),
        ['quitting'],
      );
    }
  } finally {
    // 只清理本测试创建的系统临时目录。
    assert.ok(userData.startsWith(join(tmpdir(), 'limea-startup-')));
    await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
