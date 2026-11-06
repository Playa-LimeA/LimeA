import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import electronPath from 'electron';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

test('语音桌面设置保存、密钥加密、文件选择取消与重启恢复', { timeout: 90_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-speech-ui-'));
  const env = { ...process.env, LIMEA_USER_DATA_DIR: directory, LIMEA_DISABLE_SANDBOX_SETUP: '1' };
  delete env['ELECTRON_RUN_AS_NODE'];
  delete env['ELECTRON_RENDERER_URL'];
  let app: ElectronApplication | undefined;
  const errors: string[] = [];
  async function launch() {
    app = await electron.launch({
      executablePath: electronPath as unknown as string,
      args: [resolve('.')],
      env: Object.fromEntries(
        Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
      ),
    });
    const page = await app.firstWindow();
    page.on('pageerror', (error) => errors.push(error.message));
    await page.waitForFunction(
      async () =>
        (await (window as unknown as { limea: DesktopApi }).limea.getStartupState()).phase ===
        'shell-ready',
    );
    await page.locator('.sidebar-settings').click();
    await page.getByRole('button', { name: '语音合成', exact: true }).click();
    await page.getByRole('heading', { name: '语音合成', level: 1, exact: true }).waitFor();
    await page.locator('#speech-voice:not(:disabled)').waitFor();
    return page;
  }
  try {
    let page = await launch();
    await page
      .getByRole('group', { name: '语音引擎', exact: true })
      .getByRole('button', { name: 'MiniMax', exact: true })
      .click();
    await page.getByRole('switch', { name: '启用语音合成', exact: true }).click();
    await page
      .getByRole('textbox', { name: 'MiniMax 密钥', exact: true })
      .fill('local-secret-not-a-real-key');
    await page.getByRole('textbox', { name: '音色 ID', exact: true }).fill('test-voice');
    await page.getByRole('textbox', { name: '档案名称', exact: true }).fill('昔涟');
    await page.getByRole('switch', { name: '自动朗读', exact: true }).click();
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.getByRole('status').filter({ hasText: '语音设置已保存' }).waitFor();
    const settings = await page.evaluate(() =>
      (window as unknown as { limea: DesktopApi }).limea.getSpeechSettings(),
    );
    assert.equal(settings.enabled, true);
    assert.equal(settings.autoRead, true);
    assert.equal(settings.credentialConfigured, true);
    assert.equal(JSON.stringify(settings).includes('local-secret'), false);
    let profiles = await page.evaluate(() =>
      (window.limea as unknown as DesktopApi).getSpeechChannels(),
    );
    const cyrene = profiles.profiles.find((profile) => profile.name === '昔涟')!;
    assert.equal(cyrene.options['voiceId'], 'test-voice');
    await page.getByRole('button', { name: '新建音色档案', exact: true }).click();
    await page.getByRole('textbox', { name: '档案名称', exact: true }).fill('小柠');
    await page.getByRole('textbox', { name: '音色 ID', exact: true }).fill('limia-voice');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.getByRole('status').filter({ hasText: '语音设置已保存' }).waitFor();
    profiles = await page.evaluate(() =>
      (window.limea as unknown as DesktopApi).getSpeechChannels(),
    );
    assert.equal(profiles.profiles.length, 2);
    assert.equal(profiles.autoRead, true);
    await mkdir(resolve('artifacts'), { recursive: true });
    await page.locator('.settings-page:visible').evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.screenshot({ path: resolve('artifacts/speech-voice-profiles.png') });
    await page.getByRole('button', { name: '角色管理', exact: true }).click();
    await page
      .locator('.character-library-grid .character-tile')
      .filter({ hasText: '空白助手' })
      .click();
    await page.getByRole('combobox', { name: '朗读音色', exact: true }).click();
    await page.getByRole('option', { name: '昔涟', exact: true }).click();
    await page.getByRole('button', { name: '保存音色绑定', exact: true }).click();
    await page.getByRole('status').filter({ hasText: '音色绑定已保存' }).waitFor();
    assert.equal(
      (await page.evaluate(() => (window.limea as unknown as DesktopApi).getSpeechChannels()))
        .characterBindings['builtin:blank'],
      cyrene.profileId,
    );
    await page.screenshot({ path: resolve('artifacts/character-voice-binding.png') });
    await page.getByRole('button', { name: '语音合成', exact: true }).click();
    await page
      .getByRole('region', { name: '音色档案', exact: true })
      .getByRole('button', { name: /昔涟/ })
      .click();
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.getByRole('status').filter({ hasText: '语音设置已保存' }).waitFor();
    await app!.evaluate(({ dialog }) => {
      dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
    });
    await page.getByRole('button', { name: '选择并上传音频', exact: true }).click();
    await page.getByRole('button', { name: '保存', exact: true }).waitFor({ state: 'visible' });
    await page.locator('.settings-page:visible').evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.screenshot({ path: resolve('internal-docs/speech-settings.png'), fullPage: true });
    await page.setViewportSize({ width: 850, height: 900 });
    await page.screenshot({
      path: resolve('internal-docs/speech-settings-narrow.png'),
      fullPage: true,
    });
    const invalid = await page.evaluate(async () => {
      try {
        await (window as unknown as { limea: DesktopApi }).limea.getSpeechAudio('../secret');
        return 'accepted';
      } catch (error) {
        return (error as Error).message;
      }
    });
    assert.equal(invalid, 'speech-invalid-input');
    await app!.close();
    app = undefined;
    assert.equal(
      (await readFile(join(directory, 'storage', 'limea.sqlite'))).includes(
        Buffer.from('local-secret-not-a-real-key'),
      ),
      false,
    );
    page = await launch();
    assert.equal(
      (await page.evaluate(() => (window.limea as unknown as DesktopApi).getSpeechChannels()))
        .characterBindings['builtin:blank'],
      cyrene.profileId,
    );
    assert.equal(
      await page.getByRole('textbox', { name: '音色 ID', exact: true }).inputValue(),
      'test-voice',
    );
    assert.equal(
      await page.getByRole('switch', { name: '自动朗读', exact: true }).getAttribute('data-state'),
      'checked',
    );
    assert.equal(
      await page.getByRole('textbox', { name: 'MiniMax 密钥', exact: true }).inputValue(),
      '',
    );
    await page.getByRole('button', { name: '清除密钥', exact: true }).click();
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.getByRole('status').filter({ hasText: '语音设置已保存' }).waitFor();
    assert.equal(
      (
        await page.evaluate(() =>
          (window as unknown as { limea: DesktopApi }).limea.getSpeechSettings(),
        )
      ).credentialConfigured,
      false,
    );
    assert.deepEqual(errors, []);
  } finally {
    await app?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
