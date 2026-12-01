import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import electronPath from 'electron';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { DEFAULT_SPEECH_CONFIG } from '../src/shared/contracts/speech.ts';
import type { SpeechVoice } from '../src/shared/contracts/speech-voices.ts';
import { DESKTOP_IPC } from '../src/shared/protocol/desktop-ipc.ts';
import { createSpeechRepositories } from '../src/infrastructure/database/speech.ts';

test(
  '桌面音色列表读数据库、搜索筛选、选择保存与重启恢复，刷新失败保留列表',
  { timeout: 60_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-speech-voices-'));
    const env: Record<string, string | undefined> = {
      ...process.env,
      LIMEA_USER_DATA_DIR: directory,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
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
      // 只拦截联网刷新；打开列表必须走真实后台和数据库，不许隐式请求供应商。
      await app.evaluate(({ ipcMain }, channel) => {
        (globalThis as unknown as { voiceRefreshes: number }).voiceRefreshes = 0;
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, () => {
          (globalThis as unknown as { voiceRefreshes: number }).voiceRefreshes++;
          return { ok: false, code: 'minimax-1004' };
        });
      }, DESKTOP_IPC.refreshSpeechVoices);
      return page;
    }
    async function openSettings(page: Awaited<ReturnType<typeof launch>>) {
      await page.locator('.sidebar-settings').click();
      await page.getByRole('button', { name: '语音合成', exact: true }).click();
      await page.locator('#speech-voice:not(:disabled)').waitFor();
      if (!(await page.getByRole('textbox', { name: '档案名称', exact: true }).inputValue()))
        await page.getByRole('textbox', { name: '档案名称', exact: true }).fill('列表测试音色');
    }
    try {
      let page = await launch();
      await page.evaluate(async (config) => {
        const api = (window as unknown as { limea: DesktopApi }).limea;
        const state = await api.getSpeechSettings();
        await api.saveSpeechSettings({
          ...config,
          expectedRevision: state.revision,
          enabled: true,
          apiKey: 'not-a-real-key',
        });
      }, DEFAULT_SPEECH_CONFIG);
      const voices: SpeechVoice[] = [
        {
          providerId: 'limea.minimax',
          voiceId: 'system-one',
          name: '沉稳男声',
          kind: 'system',
          description: ['普通话，沉稳自然'],
          createdTime: '1970-01-01',
        },
        {
          providerId: 'limea.minimax',
          voiceId: 'clone-one',
          name: '我的复刻音色',
          kind: 'cloned',
          description: [],
          createdTime: '2026-10-18',
        },
        {
          providerId: 'limea.minimax',
          voiceId: 'generated-one',
          name: '生成音色',
          kind: 'generated',
          description: ['<script>window.unsafeVoice=true</script>'],
          createdTime: null,
        },
      ];
      voices.push(
        ...Array.from({ length: 101 }, (_, index): SpeechVoice => ({
          providerId: 'limea.minimax',
          voiceId: 'extra-' + index,
          name: '额外音色 ' + String(index).padStart(3, '0'),
          kind: 'system',
          description: [],
          createdTime: null,
        })),
      );
      const writer = new DatabaseSync(join(directory, 'storage', 'limea.sqlite'));
      try {
        const store = createSpeechRepositories(writer);
        const state = store.getSpeechState();
        store.replaceSpeechVoices({
          providerId: 'limea.minimax',
          credentialScope: createHash('sha256').update(state.credential!).digest('hex'),
          expectedRevision: state.revision,
          refreshedAt: Date.now(),
          voices,
        });
      } finally {
        writer.close();
      }
      await openSettings(page);
      await page.getByRole('button', { name: '音色列表', exact: true }).click();
      let dialog = page.getByRole('dialog', { name: '音色列表', exact: true });
      await dialog.getByRole('button', { name: '选择 沉稳男声', exact: true }).waitFor();
      assert.equal(
        await dialog.getByRole('button', { name: '选择 额外音色 100', exact: true }).count(),
        0,
      );
      await dialog.getByRole('button', { name: '再显示 4 个', exact: true }).click();
      await dialog.getByRole('button', { name: '选择 额外音色 100', exact: true }).waitFor();
      assert.equal(
        await app!.evaluate(
          () => (globalThis as unknown as { voiceRefreshes: number }).voiceRefreshes,
        ),
        0,
      );
      await dialog
        .getByRole('textbox', { name: '搜索音色名称、ID 或描述', exact: true })
        .fill('clone-one');
      await dialog.getByRole('button', { name: '选择 我的复刻音色', exact: true }).waitFor();
      assert.equal(
        await dialog.getByRole('button', { name: '选择 沉稳男声', exact: true }).count(),
        0,
      );
      await dialog.getByRole('textbox', { name: '搜索音色名称、ID 或描述', exact: true }).fill('');
      await dialog.getByRole('combobox', { name: '音色类型', exact: true }).click();
      await page.getByRole('option', { name: '系统音色', exact: true }).click();
      assert.equal(
        await dialog.getByRole('button', { name: '选择 我的复刻音色', exact: true }).count(),
        0,
      );
      await dialog.getByRole('combobox', { name: '音色类型', exact: true }).click();
      await page.getByRole('option', { name: '全部类型', exact: true }).click();
      await dialog.getByRole('button', { name: '刷新列表', exact: true }).click();
      await dialog.getByRole('alert').filter({ hasText: 'MiniMax 密钥无效' }).waitFor();
      await dialog.getByRole('button', { name: '选择 沉稳男声', exact: true }).waitFor();
      assert.equal(await dialog.locator('script').count(), 0);
      await page.screenshot({ path: resolve('internal-docs/speech-voices.png') });
      await page.setViewportSize({ width: 850, height: 900 });
      await page.screenshot({ path: resolve('internal-docs/speech-voices-narrow.png') });
      await dialog.getByRole('button', { name: '选择 沉稳男声', exact: true }).click();
      assert.equal(
        await page.getByRole('textbox', { name: '音色 ID', exact: true }).inputValue(),
        'system-one',
      );
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await page.getByRole('status').filter({ hasText: '语音设置已保存' }).waitFor();
      await app!.close();
      app = undefined;
      page = await launch();
      await openSettings(page);
      assert.equal(
        await page.getByRole('textbox', { name: '音色 ID', exact: true }).inputValue(),
        'system-one',
      );
      await page.getByRole('button', { name: '音色列表', exact: true }).click();
      dialog = page.getByRole('dialog', { name: '音色列表', exact: true });
      await dialog.getByRole('button', { name: '选择 沉稳男声', exact: true }).waitFor();
      assert.equal(
        await dialog
          .getByRole('button', { name: '选择 沉稳男声', exact: true })
          .getAttribute('aria-pressed'),
        'true',
      );
      assert.equal(
        await app!.evaluate(
          () => (globalThis as unknown as { voiceRefreshes: number }).voiceRefreshes,
        ),
        0,
      );
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: '清除密钥', exact: true }).click();
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await page.getByRole('status').filter({ hasText: '语音设置已保存' }).waitFor();
      await page.getByRole('button', { name: '音色列表', exact: true }).click();
      dialog = page.getByRole('dialog', { name: '音色列表', exact: true });
      await dialog.getByText('尚未查询音色，点击刷新列表从当前渠道获取。').first().waitFor();
      assert.equal(
        await dialog.getByRole('button', { name: '选择 沉稳男声', exact: true }).count(),
        0,
      );
      assert.equal(
        await dialog.getByRole('button', { name: '刷新列表', exact: true }).isDisabled(),
        true,
      );
      assert.deepEqual(errors, []);
    } finally {
      await app?.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
