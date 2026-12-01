import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { _electron as electron } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

declare const window: Window & { limea: DesktopApi };

test(
  '小镇随机事件：接口 16 夹具插件支持详情页开关、每日润色上限、清空日志与润色降级',
  { timeout: 60000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'limea-town-events-'));
    const source = join(root, 'plugin');
    await mkdir(source);
    await writeFile(
      join(source, 'limea.plugin.json'),
      JSON.stringify({
        id: 'chat.town',
        name: '陪伴小镇',
        version: '0.3.0',
        apiVersion: 16,
        hostVersion: '>=0.1.0',
        entry: 'backend.mjs',
        permissions: [
          'character:town-state',
          'character:town-residents',
          'character:town-resident-avatars',
          'character:town-events',
        ],
        page: { entry: 'page.mjs', description: '小镇随机事件宿主测试夹具' },
      }),
    );
    await writeFile(join(source, 'page.mjs'), 'export function mount() {}');
    await writeFile(
      join(source, 'backend.mjs'),
      `export function apply(context) {
      let revision = 0;
      let ids = [];
      let events = [
        {
          eventId: 'evt-1',
          eventType: 'encounter',
          scene: 'cafe',
          participants: [],
          summaryText: '在咖啡厅偶遇并打了招呼。',
          occurredAt: Date.now(),
        },
      ];
      const readRoster = async () => ({
        revision,
        residents: await context.townCharacters.list(ids),
      });
      context.commands.register('list-town-residents', readRoster);
      context.commands.register('set-town-residents', async (input) => {
        if (revision !== input.revision) return { ...(await readRoster()), conflict: true };
        ids = input.characterIds;
        revision++;
        events = [
          {
            eventId: 'evt-1',
            eventType: 'encounter',
            scene: 'cafe',
            participants: ids.map((characterId) => ({ characterId })),
            summaryText: '在咖啡厅偶遇并打了招呼。',
            occurredAt: Date.now(),
          },
        ];
        return readRoster();
      });
      context.commands.register('read-town-state', (payload) => {
        if (!payload || !ids.includes(payload.characterId)) return null;
        return {
          scene: 'cafe',
          point: 'order_at_counter',
          activity: 'browsing_cafe',
          updatedAt: Date.now(),
          residentGeneration: 1,
          recentEvents: events.slice(0, 2).map((item) => item.summaryText),
        };
      });
      context.commands.register('read-town-events', () => ({ events }));
      context.commands.register('clear-town-events', () => {
        events = [];
        return { cleared: true };
      });
      context.commands.register('read-event-settings', () => context.townEvents.getSettings());
      context.commands.register('try-polish', (input) => context.townEvents.polish(input));
    }`,
    );

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: join(root, 'profile'),
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    const app = await electron.launch({
      executablePath: createRequire(import.meta.url)('electron') as string,
      args: [resolve(process.env.LIMEA_TEST_APP_DIR ?? '.')],
      env,
    });

    try {
      const page = await app.firstWindow();
      await page.waitForFunction(
        async () => (await window.limea?.getStartupState())?.phase === 'shell-ready',
      );
      await app.evaluate(({ BrowserWindow, dialog }, directory) => {
        const win = BrowserWindow.getAllWindows()[0]!;
        win.setBounds({ width: 1300, height: 900 });
        win.setOpacity(0);
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
      }, source);
      await page.waitForFunction(async () => {
        try {
          await window.limea.getPluginSettings();
          return true;
        } catch {
          return false;
        }
      });

      const residentId = await page.evaluate(async () => {
        await window.limea.importPlugin();
        const settings = await window.limea.setPluginEnabled({
          pluginId: 'chat.town',
          enabled: true,
        });
        const town = settings.plugins.find((plugin) => plugin.id === 'chat.town');
        if (!town || town.status !== 'active' || !town.supportsTownEvents) {
          throw new Error(JSON.stringify(settings.plugins));
        }
        const created = await window.limea.characterLibrary({
          type: 'create',
          name: '事件试住角色',
        });
        await window.limea.pluginCommand({
          pluginId: 'chat.town',
          method: 'set-town-residents',
          payload: { revision: 0, characterIds: [created.characterId] },
        });
        return created.characterId;
      });

      // 默认关闭状态下，插件读取设置应为 disabled 且 polish 返回 disabled
      const initial = await page.evaluate(async (characterId) => {
        const settings = await window.limea.pluginCommand({
          pluginId: 'chat.town',
          method: 'read-event-settings',
        });
        const polish = await window.limea.pluginCommand({
          pluginId: 'chat.town',
          method: 'try-polish',
          payload: {
            eventKey: '2026-04-01:cafe:e1',
            eventType: 'encounter',
            scene: 'cafe',
            participants: [{ characterId, residentGeneration: 1 }],
            templateText: '在咖啡厅偶遇。',
            recentPublicSummaries: [],
          },
        });
        return { settings: settings.result, polish: polish.result };
      }, residentId);
      assert.deepEqual(initial.settings, { enabled: false, dailyPolishLimit: 3 });
      assert.deepEqual(initial.polish, { status: 'disabled' });

      // 打开插件详情页并操作「小镇随机事件」区块
      await page.locator('.workspace-root:visible .sidebar-settings').click();
      await page
        .locator('.settings-navigation:visible')
        .getByRole('button', { name: '插件', exact: true })
        .click();
      await page.getByRole('button', { name: '陪伴小镇', exact: true }).click();

      const section = page.getByRole('region', { name: '小镇随机事件' });
      const toggle = section.getByRole('checkbox', { name: '启用小镇随机事件' });
      const limitSelect = section.getByRole('combobox', { name: '每日润色上限' });
      const clearButton = section.getByRole('button', { name: '清空小镇日志' });
      await toggle.waitFor();
      assert.equal(await toggle.isChecked(), false);
      assert.equal(await limitSelect.inputValue(), '3');

      // 开关是受控组件，保存回来后才变为勾选，不能用 check() 的即时断言。
      await toggle.click();
      await section.getByText('小镇随机事件设置已保存。').waitFor();
      await t.waitFor(async () => assert.equal(await toggle.isChecked(), true));
      await limitSelect.selectOption('5');
      await t.waitFor(async () => assert.equal(await limitSelect.inputValue(), '5'));
      await t.waitFor(async () => assert.equal(await limitSelect.isEnabled(), true));

      // 无模型配置时调用 polish 应安全降级为 no-model
      const afterEnable = await page.evaluate(async (characterId) => {
        const settings = await window.limea.pluginCommand({
          pluginId: 'chat.town',
          method: 'read-event-settings',
        });
        const polish = await window.limea.pluginCommand({
          pluginId: 'chat.town',
          method: 'try-polish',
          payload: {
            eventKey: '2026-04-01:cafe:e2',
            eventType: 'encounter',
            scene: 'cafe',
            participants: [{ characterId, residentGeneration: 1 }],
            templateText: '在咖啡厅偶遇。',
            recentPublicSummaries: [],
          },
        });
        return { settings: settings.result, polish: polish.result };
      }, residentId);
      assert.deepEqual(afterEnable.settings, { enabled: true, dailyPolishLimit: 5 });
      assert.deepEqual(afterEnable.polish, { status: 'no-model' });

      // 清空小镇日志转发 clear-town-events
      await clearButton.click();
      await section.getByText('小镇日志已清空。').waitFor();
      const afterClear = await page.evaluate(async () => {
        const reply = await window.limea.pluginCommand({
          pluginId: 'chat.town',
          method: 'read-town-events',
        });
        return reply.result;
      });
      assert.deepEqual(afterClear, { events: [] });
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);
