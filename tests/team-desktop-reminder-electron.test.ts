import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { BLANK_CHARACTER_ID } from '../src/shared/contracts/character-library.ts';
import type { TeamReminderUiEvent } from '../src/shared/contracts/team-desktop-reminder.ts';
import { DESKTOP_IPC } from '../src/shared/protocol/desktop-ipc.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
import { readProtocolStream } from './fixtures/read-protocol-stream.ts';

declare const window: Window & { limea: DesktopApi };

function launchReminderApp(profile: string) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_USER_DATA_DIR: profile,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  return electron.launch({
    executablePath: createRequire(import.meta.url)('electron') as string,
    args: [resolve('.')],
    env,
  });
}

test(
  '空提醒保留原控件的 F8 焦点，悬停清除后下一张提醒恢复自动收起',
  { timeout: 45_000 },
  async () => {
    const profile = await mkdtemp(join(tmpdir(), 'limea-reminder-timer-'));
    let app: ElectronApplication | undefined;
    try {
      app = await launchReminderApp(profile);
      const page = await app.firstWindow();
      const target = page.getByRole('button', { name: /^(定时任务|automations)$/i }).first();
      await target.waitFor();
      const window = await app.browserWindow(page);
      await window.evaluate((win) => {
        win.show();
        win.focus();
      });
      const send = (event: TeamReminderUiEvent) =>
        window.evaluate(
          (win, { channel, event }) => {
            win.webContents.mainFrame.send(channel, event);
          },
          { channel: DESKTOP_IPC.teamReminderEvent, event },
        );
      const card = page.getByTestId('team-reminder-card');
      const reminder = {
        characterId: BLANK_CHARACTER_ID,
        characterName: '',
        sessionId: 'private-reminder-timer',
        messageId: 'hovered',
        preview: '第一次提醒',
      };

      await target.focus();
      await page.keyboard.press('F8');
      assert.equal(await target.evaluate((node) => node === document.activeElement), true);

      await send({ type: 'card', reminder });
      await card.hover();
      await delay(6300);
      assert.equal(await card.isVisible(), true);
      await send({ type: 'clear' });
      await card.waitFor({ state: 'detached' });
      await page.mouse.move(5, 5);
      await send({
        type: 'card',
        reminder: { ...reminder, messageId: 'next', preview: '第二次提醒' },
      });
      await card.getByText('第二次提醒').waitFor();
      await card.waitFor({ state: 'detached', timeout: 10000 });

      await target.focus();
      await page.keyboard.press('F8');
      assert.equal(await target.evaluate((node) => node === document.activeElement), true);
    } finally {
      await app?.close();
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
);

test(
  '无公司时，已有默认助理的系统提醒和任务记录打开 Team 原私聊',
  { timeout: 60_000 },
  async (t) => {
    const profile = await mkdtemp(join(tmpdir(), 'limea-default-assistant-reminder-'));
    const title = '旧版助理提醒';
    const confirmation = '我记下了旧版提醒。';
    const reminderText = '这是旧版提醒的回复。';
    let modelRequests = 0;
    const server = createServer((request, response) => {
      request.resume();
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      modelRequests++;
      response.end(
        modelRequests === 1
          ? readProtocolStream(
              'chat-completions',
              { action: 'create', title, prompt: '发送旧版助理提醒', relativeDelayMinutes: 30 },
              { name: 'Automation', callId: 'create-default-assistant-reminder' },
            )
          : protocolStream('chat-completions', {
              chunks: [modelRequests === 2 ? confirmation : reminderText],
            }),
      );
    });
    let app: ElectronApplication | undefined;
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      app = await launchReminderApp(profile);
      const page = await app.firstWindow();
      const root = page.locator('.workspace-root:visible');
      const mode = (name: string) =>
        root.locator('.cy-mode-switch').getByText(name, { exact: true }).click();
      const workAutomations = root.getByRole('button', { name: '定时任务', exact: true });
      await workAutomations.waitFor();
      assert.equal(await root.getByRole('button', { name: '助理', exact: true }).count(), 0);
      await mode('Team');
      await root.getByRole('textbox', { name: '公司名称' }).waitFor();
      await mode('Work');

      const sessionId = await page.evaluate(
        async ({ baseURL, characterId }) => {
          const model = (await window.limea.listModelServices())
            .flatMap((vendor) => vendor.channels)
            .find((channel) => channel.providerId === 'deepseek')!
            .models.find((option) => option.apiModelId === 'deepseek-flash')!;
          await window.limea.saveModelSettings({
            name: '旧版助理提醒回归',
            providerId: 'deepseek',
            apiKey: 'local-reminder-fixture',
            protocol: 'chat-completions',
            baseURL,
            defaultOfferingId: model.offeringId,
            models: [{ offeringId: model.offeringId, settings: { maxOutputTokens: 8192 } }],
          });
          const { session } = await window.limea.startTeamDirectRun({
            characterId,
            requestKey: crypto.randomUUID(),
            content: '三十分钟后提醒我',
          });
          return session.sessionId;
        },
        {
          baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
          characterId: BLANK_CHARACTER_ID,
        },
      );
      await t.waitFor(async () => {
        const direct = await page.evaluate(
          async () => (await window.limea.listTeamDirectChats())[0],
        );
        assert.equal(direct?.lastReply, confirmation);
      });
      const plan = await page.evaluate(async () => (await window.limea.listAutomations())[0]);
      assert.equal(plan?.ownerCharacterId, BLANK_CHARACTER_ID);
      await workAutomations.click();
      const detail = root.locator('.automations-page');
      await detail.locator('.automations-task').filter({ hasText: title }).click();
      await detail.getByRole('heading', { name: title, exact: true }).waitFor();

      const native = await app.evaluateHandle(({ Notification }) => {
        const notices: Electron.Notification[] = [];
        Notification.isSupported = () => true;
        Notification.prototype.show = function () {
          notices.push(this);
        };
        return notices;
      });
      const mainWindow = await app.browserWindow(page);
      await mainWindow.evaluate((win) => win.close());
      assert.equal(
        await page.evaluate((id) => window.limea.runAutomationNow(id), plan!.automationId),
        'queued',
      );
      await t.waitFor(async () => {
        assert.equal(await native.evaluate((notices) => notices.length), 1);
      });
      await native.evaluate((notices) => {
        notices[0]!.emit('click', {});
      });

      const team = page.locator('[data-conversation-mode="team"]:visible');
      const history = team.locator(`[data-team-reading-session="${sessionId}"]`);
      await history.getByText(reminderText, { exact: true }).waitFor();
      await history.getByText(confirmation, { exact: true }).waitFor();
      const pinned = team
        .getByRole('complementary', { name: '团队会话', exact: true })
        .getByRole('button', { name: '助理', exact: true });
      assert.equal(await pinned.getAttribute('aria-pressed'), 'true');
      await pinned.click();
      assert.equal(await history.isVisible(), true);

      await mode('Work');
      await detail.getByRole('button', { name: '刷新', exact: true }).last().click();
      await detail.getByRole('button', { name: '打开会话', exact: true }).click();
      await history.getByText(reminderText, { exact: true }).waitFor();
      assert.equal(await team.getByRole('textbox', { name: '公司名称' }).count(), 0);
      await native.dispose();
    } finally {
      await app?.close();
      server.closeAllConnections();
      server.close();
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
);
