import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { type TestContext } from 'node:test';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

declare const window: Omit<Window, 'limea'> & { limea: DesktopApi };

type AppProbe = Electron.App & {
  firstLaunchDuplicateReceived?: boolean;
  firstLaunchHandoff?: string[];
};

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const executablePath: string = createRequire(import.meta.url)('electron');
const unauthorizedSource =
  /did not originate from the main application interface|请求来源不是应用主界面/;

async function createProfile(t: TestContext, skip = false) {
  const userData = await mkdtemp(join(tmpdir(), 'limea-first-launch-window-'));
  const applications: ElectronApplication[] = [];
  t.after(async () => {
    try {
      for (const application of applications) await application.close();
    } finally {
      assert.ok(userData.startsWith(join(tmpdir(), 'limea-first-launch-window-')));
      await rm(userData, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    }
  });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: userData,
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  delete env.LIMEA_SKIP_FIRST_LAUNCH;
  if (skip) env.LIMEA_SKIP_FIRST_LAUNCH = '1';

  return {
    userData,
    env,
    async launch() {
      const application = await electron.launch({ executablePath, args: [project], env });
      applications.push(application);
      const page = await application.firstWindow();
      await waitForSurface(page, !skip);
      await waitForShellReady(page);
      await waitForVisibleWindow(page);
      return { application, page };
    },
  };
}

async function waitForSurface(page: Page, firstLaunch: boolean) {
  await page.waitForURL(
    (url) =>
      url.protocol === 'file:' &&
      url.searchParams.get('surface') === (firstLaunch ? 'first-launch' : null),
  );
}

async function waitForShellReady(page: Page) {
  await page.evaluate(async () => {
    const ready = Promise.withResolvers<void>();
    const accept = (state: Awaited<ReturnType<DesktopApi['getStartupState']>>) => {
      if (state.phase === 'shell-ready') ready.resolve();
      if (state.phase === 'failed' || state.phase === 'quitting')
        ready.reject(new Error('桌面宿主未能启动'));
    };
    const unsubscribe = window.limea.onStartupStateChanged(accept);
    const timeout = setTimeout(() => ready.reject(new Error('未收到桌面宿主就绪状态')), 15_000);
    try {
      accept(await window.limea.getStartupState());
      await ready.promise;
    } finally {
      clearTimeout(timeout);
      unsubscribe();
    }
  });
}

async function waitForVisibleWindow(page: Page) {
  await page.evaluate(async () => {
    const visible = Promise.withResolvers<void>();
    const accept = (state: Awaited<ReturnType<DesktopApi['getWindowState']>>) => {
      if (state.isVisible) visible.resolve();
    };
    const unsubscribe = window.limea.onWindowStateChanged(accept);
    const timeout = setTimeout(() => visible.reject(new Error('窗口未显示')), 15_000);
    try {
      accept(await window.limea.getWindowState());
      await visible.promise;
    } finally {
      clearTimeout(timeout);
      unsubscribe();
    }
  });
}

test(
  '新目录只打开固定居中的引导窗口，校验只读白名单和头像窗口归属',
  { timeout: 45_000 },
  async (t) => {
    const profile = await createProfile(t);
    const { application, page } = await profile.launch();
    assert.deepEqual(application.windows(), [page]);
    const geometry = await application.evaluate(({ BrowserWindow, screen }) => {
      const [window] = BrowserWindow.getAllWindows();
      return {
        id: window.id,
        resizable: window.isResizable(),
        maximizable: window.isMaximizable(),
        bounds: window.getBounds(),
        workArea: screen.getPrimaryDisplay().workArea,
      };
    });
    const { bounds, workArea } = geometry;
    assert.equal(geometry.resizable, false);
    assert.equal(geometry.maximizable, false);
    assert.ok(bounds.width > 0 && bounds.width <= Math.min(960, workArea.width));
    assert.ok(bounds.height > 0 && bounds.height <= Math.min(640, workArea.height));
    assert.ok(Math.abs(bounds.x - (workArea.x + (workArea.width - bounds.width) / 2)) <= 2);
    assert.ok(Math.abs(bounds.y - (workArea.y + (workArea.height - bounds.height) / 2)) <= 2);

    const initial = await page.evaluate(async () => ({
      startup: (await window.limea.getStartupState()).phase,
      firstLaunch: await window.limea.getFirstLaunchState(),
      nickname: (await window.limea.getUserProfile()).nickname,
      avatar: await window.limea.getUserAvatar(),
      density: (await window.limea.getAppearanceSettings()).processDensity,
      permission: (await window.limea.getCommandSettings()).defaultPermissionMode,
      source: (await window.limea.getCharacterMarketPreferences()).source,
      models: (await window.limea.getModelSettings()).profiles.length,
      memory: (await window.limea.memory.getOverview()).settings.enabled,
      systemLanguage: await window.limea.getSystemLanguage(),
      window: await window.limea.getWindowState(),
    }));
    assert.deepEqual(initial, {
      startup: 'shell-ready',
      firstLaunch: { status: 'pending' },
      nickname: '',
      avatar: null,
      density: 'standard',
      permission: 'auto',
      source: 'github',
      models: 0,
      memory: false,
      systemLanguage: await application.evaluate(({ app }) =>
        app.getLocale().toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US',
      ),
      window: { isMaximized: false, isVisible: true },
    });

    await assert.rejects(
      page.evaluate(async () =>
        window.limea.saveUserProfile({
          ...(await window.limea.getUserProfile()),
          nickname: '写入',
        }),
      ),
      unauthorizedSource,
    );
    await assert.rejects(
      page.evaluate(() => window.limea.saveCharacterMarketPreferences({ source: 'gitcode' })),
      unauthorizedSource,
    );
    await assert.rejects(
      page.evaluate(() => window.limea.getAnnouncementState()),
      unauthorizedSource,
    );
    await assert.rejects(page.evaluate(() => window.limea.getCommandSettings(true)));
    await assert.rejects(
      page.evaluate(() =>
        window.limea.memory.ensureBucket({ kind: 'profile', scopeKey: 'global' }),
      ),
      /memory-operation-failed|did not originate from the main application interface|请求来源不是应用主界面/,
    );
    await assert.rejects(
      page.evaluate(() => window.limea.toggleMaximizeWindow()),
      unauthorizedSource,
    );
    await assert.rejects(
      page.evaluate(() => window.limea.quitApp()),
      unauthorizedSource,
    );

    await application.evaluate(
      ({ BrowserWindow, dialog }, { id, path }) => {
        dialog.showOpenDialog = async (parent) => {
          if (parent !== BrowserWindow.fromId(id)) throw new Error('选图对话框的父窗应为引导窗口');
          return { canceled: false, filePaths: [path] };
        };
      },
      { id: geometry.id, path: join(project, 'tests', 'fixtures', 'test-image.png') },
    );
    const avatar = await page.evaluate(() => window.limea.chooseFirstLaunchAvatar());
    assert.ok(avatar.status === 'selected');
    assert.match(avatar.avatarUrl, /^data:image\/png;base64,/);
    assert.equal(await page.evaluate(() => window.limea.getUserAvatar()), null);

    await page.reload();
    await waitForSurface(page, true);
    await waitForShellReady(page);
    assert.deepEqual(
      await page.evaluate(
        (token) => window.limea.completeFirstLaunch({ avatar: { action: 'use', token } }),
        avatar.avatarToken,
      ),
      { ok: false, code: 'first-launch-avatar-expired' },
    );
    assert.deepEqual(await page.evaluate(() => window.limea.getFirstLaunchState()), {
      status: 'pending',
    });
    assert.equal(await page.evaluate(() => window.limea.getUserAvatar()), null);
  },
);

test('引导窗口最小化后通过实际启动第二实例重新显示和聚焦', { timeout: 45_000 }, async (t) => {
  const profile = await createProfile(t);
  const { application, page } = await profile.launch();
  const id = await application.evaluate(({ app, BrowserWindow }) => {
    app.once('second-instance', () => ((app as AppProbe).firstLaunchDuplicateReceived = true));
    return BrowserWindow.getAllWindows()[0].id;
  });
  const hidden = await page.evaluate(async () => {
    const changed = Promise.withResolvers<boolean | undefined>();
    const unsubscribe = window.limea.onWindowStateChanged((state) => {
      if (state.isVisible === false) changed.resolve(state.isVisible);
    });
    const timeout = setTimeout(() => changed.reject(new Error('未收到最小化后的窗口状态')), 8_000);
    try {
      await window.limea.minimizeWindow();
      return await changed.promise;
    } finally {
      clearTimeout(timeout);
      unsubscribe();
    }
  });
  assert.equal(hidden, false);
  assert.equal(
    await application.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.isMinimized(),
      id,
    ),
    true,
  );

  const duplicate = spawn(executablePath, [project], {
    env: profile.env,
    stdio: 'ignore',
    windowsHide: true,
  });
  try {
    const [exitCode] = await once(duplicate, 'exit', { signal: AbortSignal.timeout(15_000) });
    assert.equal(exitCode, 0);
    await waitForVisibleWindow(page);
    assert.deepEqual(
      await application.evaluate(
        ({ app, BrowserWindow }, id) => ({
          received: (app as AppProbe).firstLaunchDuplicateReceived,
          ids: BrowserWindow.getAllWindows().map((window) => window.id),
          focused: BrowserWindow.fromId(id)?.isFocused(),
        }),
        id,
      ),
      { received: true, ids: [id], focused: true },
    );
    await waitForSurface(page, true);
    assert.deepEqual(application.windows(), [page]);
  } finally {
    if (duplicate.exitCode === null && duplicate.signalCode === null) duplicate.kill();
  }
});

for (const operation of ['complete', 'skip'] as const) {
  test(`首次配置 ${operation} 后主窗口显示，再销毁引导窗口`, { timeout: 45_000 }, async (t) => {
    const profile = await createProfile(t);
    const { application, page } = await profile.launch();
    await application.evaluate(({ app, BrowserWindow }) => {
      const [setup] = BrowserWindow.getAllWindows();
      const events: string[] = [];
      (app as AppProbe).firstLaunchHandoff = events;
      app.once('browser-window-created', (_event, workspace) => {
        workspace.once('ready-to-show', () => events.push('workspace-ready'));
        workspace.once('show', () => events.push('workspace-visible'));
        // 交接创建主窗时重入一次系统激活，仍应等待这一扇主窗就绪。
        app.emit('activate');
      });
      setup.once('closed', () => {
        const workspace = BrowserWindow.getAllWindows().find((window) => window !== setup);
        events.push(workspace?.isVisible() ? 'setup-closed-with-workspace' : 'setup-closed-alone');
      });
    });
    const workspaceOpened = application.waitForEvent('window');
    const setupClosed = page.waitForEvent('close');
    const status = operation === 'complete' ? 'completed' : 'skipped';
    const [result, workspace] = await Promise.all([
      page.evaluate(
        (operation) =>
          operation === 'complete'
            ? window.limea.completeFirstLaunch({
                profile: { nickname: '首次配置' },
                marketSource: 'gitcode',
              })
            : window.limea.skipFirstLaunch(),
        operation,
      ),
      workspaceOpened,
      setupClosed,
    ]);
    assert.deepEqual(result, { ok: true, value: { status } });
    await waitForSurface(workspace, false);
    await waitForShellReady(workspace);
    await workspace.waitForFunction(
      async (source) => (await window.limea.getAnnouncementState()).source === source,
      operation === 'complete' ? 'gitcode' : 'github',
    );
    assert.deepEqual(application.windows(), [workspace]);
    assert.deepEqual(
      await application.evaluate(({ app }) => (app as AppProbe).firstLaunchHandoff),
      ['workspace-ready', 'workspace-visible', 'setup-closed-with-workspace'],
    );
    assert.deepEqual(await workspace.evaluate(() => window.limea.getFirstLaunchState()), {
      status,
    });
    assert.equal(
      await workspace.evaluate(async () => (await window.limea.getUserProfile()).nickname),
      operation === 'complete' ? '首次配置' : '',
    );
  });
}

test(
  '关闭引导窗口正常退出，重启继续首次配置并且没有写入主窗口位置',
  { timeout: 55_000 },
  async (t) => {
    const profile = await createProfile(t);
    const { application, page } = await profile.launch();
    const exited = once(application.process(), 'exit', { signal: AbortSignal.timeout(15_000) });
    const request = page.evaluate(() => window.limea.closeWindow());
    void request.catch(() => {});
    const [code] = await exited;
    assert.equal(code, 0);
    await application.close();
    await request.catch((error: unknown) => {
      assert.match(String(error), /Target.*closed|Execution context was destroyed/);
    });
    assert.deepEqual(
      JSON.parse(await readFile(join(profile.userData, 'settings', 'first-launch.json'), 'utf8')),
      { version: 1, status: 'pending' },
    );
    await assert.rejects(readFile(join(profile.userData, 'settings', 'window-state.json')), {
      code: 'ENOENT',
    });

    const reopened = await profile.launch();
    assert.deepEqual(reopened.application.windows(), [reopened.page]);
    assert.deepEqual(await reopened.page.evaluate(() => window.limea.getFirstLaunchState()), {
      status: 'pending',
    });
  },
);

test('开发跳过开关在空目录直接打开主窗口并保存 skipped', { timeout: 35_000 }, async (t) => {
  const profile = await createProfile(t, true);
  const { application, page } = await profile.launch();
  assert.deepEqual(application.windows(), [page]);
  assert.deepEqual(await page.evaluate(() => window.limea.getFirstLaunchState()), {
    status: 'skipped',
  });
  assert.deepEqual(
    JSON.parse(await readFile(join(profile.userData, 'settings', 'first-launch.json'), 'utf8')),
    { version: 1, status: 'skipped' },
  );
});
