import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { TeamOfficePanelContext } from '@limea/plugin-api/browser';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

declare const window: Window & {
  limea: DesktopApi;
  officeInstances: { context: TeamOfficePanelContext; snapshots: number }[];
};

test(
  '办公室插件按真实工位打开私聊，浮层收起保留楼层，显式关闭撤销能力',
  { timeout: 120_000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'limea-team-office-'));
    const directory = join(root, 'plugin');
    const id = 'fixture.team-office';
    const secondId = 'fixture.other-office';
    let app: ElectronApplication | undefined;
    try {
      for (const [pluginId, folder] of [
        [id, directory],
        [secondId, join(root, 'other')],
      ] as const) {
        await mkdir(folder);
        await writeFile(
          join(folder, 'limea.plugin.json'),
          JSON.stringify({
            id: pluginId,
            name: pluginId,
            version: '1.0.0',
            apiVersion: 15,
            hostVersion: '>=0.1.0 <1',
            entry: 'backend.mjs',
            permissions: ['profile:avatar'],
            panels: [
              {
                id: pluginId + '.floor',
                name: pluginId === id ? '测试办公室' : '另一间办公室',
                entry: 'office.mjs',
                placement: 'teamOffice',
                modes: ['group'],
              },
            ],
          }),
        );
        await writeFile(join(folder, 'backend.mjs'), 'export function apply() {}');
        await copyFile(resolve('tests/fixtures/team-office-panel.mjs'), join(folder, 'office.mjs'));
      }
      const env = {
        ...process.env,
        LIMEA_USER_DATA_DIR: join(root, 'profile'),
        LIMEA_SKIP_FIRST_LAUNCH: '1',
        LIMEA_DISABLE_SANDBOX_SETUP: '1',
      } as NodeJS.ProcessEnv;
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.ELECTRON_RENDERER_URL;
      app = await electron.launch({
        executablePath: createRequire(import.meta.url)('electron') as string,
        args: [resolve(process.env.LIMEA_TEST_APP_DIR ?? '.')],
        env,
      });
      const page = await app.firstWindow();
      page.setDefaultTimeout(15_000);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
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
      await app.evaluate(({ BrowserWindow, dialog }, folder) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
        const window = BrowserWindow.getAllWindows()[0]!;
        window.unmaximize();
        window.setMinimumSize(430, 530);
        window.setSize(1600, 810);
      }, directory);
      const names = Array.from(
        { length: 13 },
        (_, index) => '工位成员' + String(index + 1).padStart(2, '0'),
      );
      await page.evaluate(
        async ({ id, names }) => {
          await window.limea.importPlugin();
          await window.limea.setPluginEnabled({ pluginId: id, enabled: true });
          for (const name of names) await window.limea.characterLibrary({ type: 'create', name });
        },
        { id, names },
      );
      await page
        .locator('.workspace-root:visible .cy-mode-switch')
        .getByText('Team', { exact: true })
        .click();
      const team = page.locator('.team-root:visible');
      await team.getByRole('textbox', { name: '公司名称' }).fill('工位测试公司');
      await team.getByRole('button', { name: '创建公司', exact: true }).click();
      const invite = page.getByRole('dialog', { name: '邀请成员' });
      for (const name of names) await invite.getByRole('checkbox', { name, exact: true }).check();
      await invite.getByRole('button', { name: '确认邀请' }).click();

      const trigger = team.getByTestId('team-office-trigger');
      await trigger.click();
      const office = team.getByTestId('team-office-view');
      const data = await page.evaluate(() => window.limea.getTeamOfficeSnapshot());
      assert.equal(data.members.length, 13);
      const first = data.members.find((member) => member.seatIndex === 0)!;
      const final = data.members.find((member) => member.seatIndex === 12)!;
      const firstSeat = office.getByRole('button', { name: first.name, exact: true });
      await firstSeat.waitFor();
      assert.equal(
        await firstSeat.getAttribute('data-activity'),
        'queued',
        '未配置模型时入驻询问保持排队',
      );
      assert.equal(
        await page.evaluate(() => {
          let includesAvatar: boolean | undefined;
          const stop = window.officeInstances[0]!.context.subscribe((snapshot) => {
            includesAvatar = Object.hasOwn(snapshot, 'selfAvatar');
          });
          stop();
          return includesAvatar;
        }),
        false,
        'unrelated office panels do not receive the local user avatar',
      );
      assert.equal(
        await page.evaluate(() => 'startRun' in window.officeInstances[0]!.context),
        false,
      );
      assert.equal(
        await page.evaluate(() => window.officeInstances[0]!.context.openMember('not-a-member')),
        false,
      );
      await firstSeat.click();
      await team.getByRole('heading', { name: first.name, exact: true }).waitFor();
      await office.waitFor();
      await office.getByRole('button', { name: '切换楼层' }).click();
      await office.getByRole('button', { name: final.name, exact: true }).waitFor();
      const detailsTrigger = team.locator('.team-title-pill');
      const divider = (await team.locator('.team-badge-separator').boundingBox())!;
      await page.mouse.move(divider.x + divider.width / 2, divider.y + divider.height / 2);
      await page.mouse.down();
      await page.mouse.move(divider.x - 700, divider.y + divider.height / 2, { steps: 12 });
      await page.mouse.up();
      const rightPanel = team.locator('#team-badge-slot');
      const expanded = (await rightPanel.boundingBox())!.width;
      assert.ok(expanded >= 950 && expanded <= 962);
      assert.ok((await team.locator('#team-chat-slot').boundingBox())!.width >= 299);
      await detailsTrigger.click();
      await team.getByRole('complementary', { name: '工牌', exact: true }).waitFor();
      assert.ok((await rightPanel.boundingBox())!.width <= 682);
      await office.waitFor({ state: 'hidden' });
      await trigger.click();
      await office.getByRole('button', { name: final.name, exact: true }).waitFor();
      assert.equal(await office.getByTestId('fixture-office-floor').textContent(), '2');
      assert.equal(await page.evaluate(() => window.officeInstances.length), 1);

      // Only the application main window owns desktop IPC. A second renderer shares the
      // notification channel and emits the same invalidations as another settings window.
      const [peer] = await Promise.all([
        app.waitForEvent('window'),
        app.evaluate(
          async ({ BrowserWindow, dialog }, folder) => {
            dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
            const url = BrowserWindow.getAllWindows()[0]!.webContents.getURL();
            const peer = new BrowserWindow({
              show: false,
              webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
            });
            await peer.loadURL(url);
          },
          join(root, 'other'),
        ),
      ]);
      const broadcast = (pluginId: string | null) =>
        peer.evaluate((id) => {
          const changes = new BroadcastChannel('limea-plugin-settings-changed');
          changes.postMessage(id);
          changes.close();
        }, pluginId);
      await page.evaluate(async (pluginId) => {
        await window.limea.importPlugin();
        await window.limea.setPluginEnabled({ pluginId, enabled: true });
      }, secondId);
      await broadcast(secondId);
      await team
        .getByTestId('team-office-trigger')
        .and(team.locator('[aria-haspopup="menu"]'))
        .waitFor();
      await trigger.click();
      await page.getByRole('menuitemradio', { name: '另一间办公室', exact: true }).waitFor();
      assert.equal(
        await page
          .getByRole('menuitemradio', { name: '测试办公室', exact: true })
          .getAttribute('aria-checked'),
        'true',
      );
      await page.keyboard.press('Escape');
      assert.equal(await office.getByTestId('fixture-office-floor').textContent(), '2');
      assert.equal(await page.evaluate(() => window.officeInstances.length), 1);
      await page.evaluate(
        (pluginId) => window.limea.setPluginEnabled({ pluginId, enabled: false }),
        secondId,
      );
      await broadcast(null);
      await team
        .getByTestId('team-office-trigger')
        .and(team.locator('[aria-haspopup="menu"]'))
        .waitFor({ state: 'detached' });
      await office.getByRole('button', { name: final.name, exact: true }).waitFor();
      assert.equal(await office.getByTestId('fixture-office-floor').textContent(), '2');
      assert.equal(await page.evaluate(() => window.officeInstances.length), 1);

      const mainWindow = await app.browserWindow(page);
      await mainWindow.evaluate((window) => window.setSize(680, 720));
      await team.locator('[data-overlay="true"]').waitFor();
      await office.getByRole('button', { name: final.name, exact: true }).click();
      await team.getByRole('heading', { name: final.name, exact: true }).waitFor();
      await office.waitFor({ state: 'hidden' });
      const hidden = await page.evaluate(async (member) => {
        const { context, snapshots } = window.officeInstances[0]!;
        return {
          aborted: context.signal.aborted,
          navigate: await context.openMember(member),
          snapshots,
        };
      }, first.characterId);
      assert.equal(hidden.aborted, false);
      assert.equal(hidden.navigate, false);
      const departed = data.members.find((member) => member.seatIndex === 1)!;
      await page.evaluate(
        (characterId) => window.limea.characterLibrary({ type: 'delete', characterId }),
        departed.characterId,
      );
      assert.equal(
        (await page.evaluate(() => window.limea.getTeamOfficeSnapshot())).members.length,
        12,
      );
      assert.equal(
        await page.evaluate(() => window.officeInstances[0]!.snapshots),
        hidden.snapshots,
      );
      await trigger.click();
      await office.getByRole('button', { name: final.name, exact: true }).waitFor();
      assert.equal(await office.getByTestId('fixture-office-floor').textContent(), '2');
      assert.equal(await page.evaluate(() => window.officeInstances.length), 1);
      assert.ok(
        (await page.evaluate(() => window.officeInstances[0]!.snapshots)) > hidden.snapshots,
      );
      await team.getByRole('button', { name: '关闭办公室', exact: true }).click();
      await page.waitForFunction(() => window.officeInstances[0]!.context.signal.aborted);
      assert.equal(
        await page.evaluate(
          (member) => window.officeInstances[0]!.context.openMember(member),
          first.characterId,
        ),
        false,
      );
      await trigger.click();
      await office.getByRole('button', { name: first.name, exact: true }).waitFor();
      assert.equal(await office.getByTestId('fixture-office-floor').textContent(), '1');
      assert.equal(
        await office.getByRole('button', { name: departed.name, exact: true }).count(),
        0,
      );
      await page.evaluate(async (pluginId) => {
        await window.limea.setPluginEnabled({ pluginId, enabled: false });
      }, id);
      await broadcast(id);
      await page.waitForFunction(() => window.officeInstances.at(-1)!.context.signal.aborted);
      await trigger.waitFor({ state: 'hidden' });
      assert.deepEqual(errors, []);
    } finally {
      await app?.close();
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  },
);
