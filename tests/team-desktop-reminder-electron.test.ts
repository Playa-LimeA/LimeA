import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron, type ElectronApplication } from 'playwright';
import { BLANK_CHARACTER_ID } from '../src/shared/contracts/character-library.ts';
import type { TeamReminderUiEvent } from '../src/shared/contracts/team-desktop-reminder.ts';
import { DESKTOP_IPC } from '../src/shared/protocol/desktop-ipc.ts';

test(
  '空提醒保留原控件的 F8 焦点，悬停清除后下一张提醒恢复自动收起',
  { timeout: 45_000 },
  async () => {
    const profile = await mkdtemp(join(tmpdir(), 'limea-reminder-timer-'));
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: profile,
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    let app: ElectronApplication | undefined;
    try {
      app = await electron.launch({
        executablePath: createRequire(import.meta.url)('electron') as string,
        args: [resolve('.')],
        env,
      });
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
