import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import electronPath from 'electron';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

declare const window: Window & { limea: DesktopApi };

test('模型辅助设置跨模式刷新，局部修改保留已关闭的总开关', { timeout: 60_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-model-assistance-settings-'));
  let app: ElectronApplication | undefined;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: directory,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  try {
    app = await electron.launch({
      executablePath: electronPath as unknown as string,
      args: [resolve(process.env.LIMEA_TEST_APP_DIR ?? '.')],
      env,
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(12_000);
    await page.waitForFunction(
      async () => (await window.limea?.getStartupState())?.phase === 'shell-ready',
    );
    const secondProfileId = await page.evaluate(async () => {
      const api = window.limea;
      const provider = (await api.listModelServices())
        .flatMap((vendor) => vendor.channels)
        .find((channel) => channel.providerId === 'deepseek')!;
      const offeringId = provider.defaultOfferingId;
      const base = {
        providerId: provider.providerId,
        protocol: 'chat-completions' as const,
        apiKey: 'local-only',
        defaultOfferingId: offeringId,
        models: [{ offeringId, settings: { maxOutputTokens: 1024 } }],
      };
      const first = await api.saveModelSettings({
        ...base,
        name: '辅助模型档案甲',
        baseURL: 'http://127.0.0.1:9/first',
        makeActive: true,
      });
      const second = await api.saveModelSettings({
        ...base,
        name: '辅助模型档案乙',
        baseURL: 'http://127.0.0.1:9/second',
        makeActive: false,
      });
      await api.saveModelAssistanceSettings({
        enabled: true,
        autoTitle: true,
        selection: { profileId: first.profiles[0]!.profileId, offeringId },
      });
      return second.profiles.find((profile) => profile.name === '辅助模型档案乙')!.profileId;
    });
    await page.reload();

    const workspace = page.locator('.workspace-root:visible');
    const settings = workspace.locator('.workspace-single-surface:visible');
    const enabled = settings.getByRole('switch', { name: '启用模型辅助', exact: true });
    const label = settings.locator('label', { hasText: '启用模型辅助' });
    const model = settings.getByRole('combobox', { name: '辅助模型', exact: true });
    const openGeneral = async () => {
      await workspace.getByRole('button', { name: '打开设置', exact: true }).first().click();
      await workspace.getByRole('button', { name: '常规', exact: true }).click();
      await enabled.waitFor();
    };
    const switchMode = async (mode: 'Chat' | 'Work') => {
      await workspace.getByRole('button', { name: '返回工作区', exact: true }).click();
      await workspace.locator('.cy-mode-switch').getByText(mode, { exact: true }).click();
    };
    const waitForEnabledState = (checked: boolean) =>
      page.waitForFunction((checked) => {
        const control = document.querySelector<HTMLButtonElement>(
          '.workspace-root:not([hidden]) [role="switch"][id$="-enabled"]',
        );
        return (
          control && !control.disabled && control.getAttribute('aria-checked') === String(checked)
        );
      }, checked);

    await openGeneral();
    await waitForEnabledState(true);
    const workId = await enabled.getAttribute('id');
    await switchMode('Chat');
    await openGeneral();
    await waitForEnabledState(true);
    assert.notEqual(await enabled.getAttribute('id'), workId);
    assert.equal(
      await label.evaluate((element) =>
        (element as HTMLLabelElement).control
          ?.closest('main')
          ?.getAttribute('data-conversation-mode'),
      ),
      'chat',
    );
    await label.click();
    await waitForEnabledState(false);
    assert.equal(
      (await page.evaluate(() => window.limea.getModelAssistanceSettings())).enabled,
      false,
    );

    await switchMode('Work');
    await openGeneral();
    await waitForEnabledState(false);
    assert.equal(await model.isVisible(), false);

    await enabled.click();
    await waitForEnabledState(true);
    const nextMessage = settings.getByRole('switch', { name: '下一句建议', exact: true });
    assert.equal(await nextMessage.getAttribute('aria-checked'), 'false');
    await nextMessage.click();
    await page.waitForFunction(
      async () => (await window.limea.getModelAssistanceSettings()).nextMessageSuggestions,
    );
    await waitForEnabledState(true);
    // A separate writer saves while the view still displays the previous record.
    await page.evaluate(() => window.limea.saveModelAssistanceSettings({ enabled: false }));
    await model.click();
    await page.getByRole('option', { name: /^辅助模型档案乙 · / }).click();
    await page.waitForFunction(
      async (profileId) =>
        (await window.limea.getModelAssistanceSettings()).selection?.profileId === profileId,
      secondProfileId,
    );
    await waitForEnabledState(false);
    const saved = await page.evaluate(() => window.limea.getModelAssistanceSettings());
    assert.equal(saved.enabled, false);
    assert.equal(saved.autoTitle, true);
    assert.equal(saved.nextMessageSuggestions, true);

    const overlappingRead = await page.evaluate(async () => {
      const api = window.limea;
      const first = (await api.getModelSettings()).profiles.find(
        (profile) => profile.name === '辅助模型档案甲',
      )!;
      const selection = { profileId: first.profileId, offeringId: first.defaultOfferingId };
      // 模拟选择保存尚在档案校验时，另一模式已经重新读取常规设置。
      const [written, read] = await Promise.all([
        api.saveModelAssistanceSettings({ selection }),
        api.getModelAssistanceSettings(),
      ]);
      return { selection, written: written.selection, read: read.selection };
    });
    assert.deepEqual(overlappingRead.written, overlappingRead.selection);
    assert.deepEqual(overlappingRead.read, overlappingRead.selection);
  } finally {
    await app?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
