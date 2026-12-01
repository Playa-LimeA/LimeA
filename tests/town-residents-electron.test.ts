import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { _electron as electron, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

declare const window: Window & { limea: DesktopApi };

async function withTownApp(
  run: (page: Page, residents: [string, string]) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'limea-town-roster-'));
  const source = join(root, 'plugin');
  await mkdir(source);
  await writeFile(
    join(source, 'limea.plugin.json'),
    JSON.stringify({
      id: 'chat.town',
      name: '陪伴小镇',
      version: '0.2.0',
      apiVersion: 13,
      hostVersion: '>=0.1.0',
      entry: 'backend.mjs',
      permissions: ['character:town-state', 'character:town-residents'],
      page: { entry: 'page.mjs', description: '小镇入住测试' },
    }),
  );
  await writeFile(join(source, 'page.mjs'), 'export function mount() {}');
  await writeFile(
    join(source, 'backend.mjs'),
    `export function apply(context) {
      let revision = 0;
      let ids = [];
      let deletedEvents = 0;
      let failList = 0;
      let failSet = 0;
      const read = async () => ({ revision, residents: await context.townCharacters.list(ids) });
      context.townCharacters.onDeleted(async () => {
        deletedEvents++;
        const active = await context.townCharacters.list(ids);
        const alive = new Set(active.map(({ characterId }) => characterId));
        const next = ids.filter((id) => alive.has(id));
        if (next.length !== ids.length) {
          ids = next;
          revision++;
        }
      });
      context.commands.register('list-town-residents', async () => {
        if (failList > 0) {
          failList--;
          throw new Error('mock-list-failure');
        }
        return read();
      });
      context.commands.register('set-town-residents', async (input) => {
        if (failSet > 0) {
          failSet--;
          throw new Error('mock-set-failure');
        }
        if (revision !== input.revision) return { ...(await read()), conflict: true };
        ids = input.characterIds;
        revision++;
        return read();
      });
      context.commands.register('deleted-events', () => deletedEvents);
      context.commands.register('fail-next', (input) => {
        if (typeof input?.list === 'number') failList = input.list;
        if (typeof input?.set === 'number') failSet = input.set;
        return { failList, failSet };
      });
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
    // The main window may not exist yet when the process starts; wait for it before resizing.
    const page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow, dialog }, directory) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.setBounds({ width: 1300, height: 900 });
      window.setOpacity(0);
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
    }, source);
    await page.waitForFunction(
      async () => (await window.limea?.getStartupState())?.phase === 'shell-ready',
    );
    await page.waitForFunction(async () => {
      try {
        await window.limea.getPluginSettings();
        return true;
      } catch {
        return false;
      }
    });
    const residents = await page.evaluate(async (): Promise<[string, string]> => {
      await window.limea.importPlugin();
      const settings = await window.limea.setPluginEnabled({
        pluginId: 'chat.town',
        enabled: true,
      });
      if (
        !settings.plugins.some((plugin) => plugin.id === 'chat.town' && plugin.status === 'active')
      )
        throw new Error(JSON.stringify(settings.plugins));
      const first = await window.limea.characterLibrary({ type: 'create', name: '小镇试住甲' });
      const second = await window.limea.characterLibrary({ type: 'create', name: '小镇试住乙' });
      return [first.characterId, second.characterId];
    });
    await run(page, residents);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
}

async function openTownDetail(page: Page) {
  await page.locator('.workspace-root:visible .sidebar-settings').click();
  await page
    .locator('.settings-navigation:visible')
    .getByRole('button', { name: '插件', exact: true })
    .click();
  await page.getByRole('button', { name: '陪伴小镇', exact: true }).click();
  return page.getByRole('region', { name: '入住角色' });
}

test('小镇详情页保存多位住客并在名单冲突后显示最新选择', { timeout: 60000 }, async () => {
  await withTownApp(async (page, residents) => {
    const roster = await openTownDetail(page);
    const first = roster.getByRole('checkbox', { name: '小镇试住甲' });
    const second = roster.getByRole('checkbox', { name: '小镇试住乙' });
    const save = roster.getByRole('button', { name: '保存入住名单' });
    await first.waitFor();
    assert.equal(await roster.getByRole('checkbox', { name: '空白助手' }).count(), 0);
    await roster.getByRole('searchbox').fill('小镇试住乙');
    assert.equal(await first.count(), 0);
    await second.check();
    await roster.getByRole('searchbox').clear();
    await first.check();
    await save.click();
    await roster.getByText('入住名单已保存。').waitFor();
    assert.equal(await second.isChecked(), true);

    await page.evaluate(async ([id]) => {
      const third = await window.limea.characterLibrary({ type: 'create', name: '后来入住的角色' });
      await window.limea.pluginCommand({
        pluginId: 'chat.town',
        method: 'set-town-residents',
        payload: { revision: 1, characterIds: [id, third.characterId] },
      });
    }, residents);
    await first.uncheck();
    await save.click();
    await roster.getByText('入住名单已在其他地方更新，请按当前名单重新选择。').waitFor();
    const third = roster.getByRole('checkbox', { name: '后来入住的角色' });
    await third.waitFor();
    assert.equal(await first.isChecked(), true);
    assert.equal(await second.isChecked(), false);
    assert.equal(await third.isChecked(), true);
    assert.equal(await save.isDisabled(), true);
  });
});

test(
  '角色库删除已入住角色后触发插件删卡通知并从详情页入住名单消失',
  { timeout: 60000 },
  async () => {
    await withTownApp(async (page, [firstId, secondId]) => {
      const roster = await openTownDetail(page);
      const first = roster.getByRole('checkbox', { name: '小镇试住甲' });
      const second = roster.getByRole('checkbox', { name: '小镇试住乙' });
      const save = roster.getByRole('button', { name: '保存入住名单' });
      await first.waitFor();
      await first.check();
      await second.check();
      await save.click();
      await roster.getByText('入住名单已保存。').waitFor();

      await page.evaluate(async (characterId) => {
        await window.limea.characterLibrary({ type: 'delete', characterId });
      }, firstId);

      await page.waitForFunction(async (remainingId) => {
        const deleted = await window.limea.pluginCommand({
          pluginId: 'chat.town',
          method: 'deleted-events',
        });
        if (typeof deleted.result !== 'number' || deleted.result < 1) return false;
        const listed = await window.limea.pluginCommand({
          pluginId: 'chat.town',
          method: 'list-town-residents',
        });
        const rosterResult = listed.result as {
          residents?: Array<{ characterId: string }>;
        } | null;
        return (
          Array.isArray(rosterResult?.residents) &&
          rosterResult.residents.length === 1 &&
          rosterResult.residents[0]?.characterId === remainingId
        );
      }, secondId);

      await page
        .locator('.plugin-detail-breadcrumb')
        .getByRole('button', { name: '插件', exact: true })
        .click();
      await page.getByRole('button', { name: '陪伴小镇', exact: true }).click();
      await second.waitFor();
      assert.equal(await first.count(), 0);
      assert.equal(await second.isChecked(), true);
      assert.equal(await save.isDisabled(), true);
    });
  },
);

test(
  '详情页读取或保存入住名单失败后显示错误提示并可通过重新读取恢复',
  { timeout: 60000 },
  async () => {
    await withTownApp(async (page) => {
      await page.evaluate(async () => {
        await window.limea.pluginCommand({
          pluginId: 'chat.town',
          method: 'fail-next',
          payload: { list: 1 },
        });
      });

      const roster = await openTownDetail(page);
      const loadError = roster.getByText('暂时无法读取入住名单，请重试。');
      const retry = roster.getByRole('button', { name: '重新读取' });
      const first = roster.getByRole('checkbox', { name: '小镇试住甲' });
      const save = roster.getByRole('button', { name: '保存入住名单' });

      await loadError.waitFor();
      await retry.waitFor();
      assert.equal(await first.count(), 0);

      await retry.click();
      await first.waitFor();
      assert.equal(await loadError.count(), 0);
      assert.equal(await retry.count(), 0);

      await page.evaluate(async () => {
        await window.limea.pluginCommand({
          pluginId: 'chat.town',
          method: 'fail-next',
          payload: { set: 1 },
        });
      });

      await first.check();
      await save.click();
      const saveError = roster.getByText('入住名单未能保存，请重试。');
      await saveError.waitFor();
      await retry.waitFor();

      await retry.click();
      await retry.waitFor({ state: 'detached' });
      assert.equal(await saveError.count(), 0);
      assert.equal(await first.isChecked(), false);
      assert.equal(await save.isDisabled(), true);

      await first.check();
      await save.click();
      await roster.getByText('入住名单已保存。').waitFor();
      assert.equal(await first.isChecked(), true);
    });
  },
);
