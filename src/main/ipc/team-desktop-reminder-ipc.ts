import { ipcMain, type BrowserWindow, type IpcMainEvent, type WebFrameMain } from 'electron';
import log from 'electron-log/main';
import { DESKTOP_IPC } from '../../shared/protocol/desktop-ipc';
import type { WindowManager } from '../windows/window-manager';
import { createTeamDesktopReminders } from '../windows/team-desktop-reminders';
import { createTeamReminderNotification } from '../windows/team-reminder-notification';

export function registerTeamDesktopReminderIpc(
  windows: Pick<WindowManager, 'getMainWindow' | 'openOrFocus'>,
) {
  let subscribed: WebFrameMain | undefined;
  const reminders = createTeamDesktopReminders({
    isForeground: () => {
      const window = windows.getMainWindow();
      return Boolean(
        window &&
        !window.isDestroyed() &&
        window.isVisible() &&
        !window.isMinimized() &&
        window.isFocused(),
      );
    },
    send: (event) => {
      if (
        subscribed &&
        !subscribed.detached &&
        subscribed === windows.getMainWindow()?.webContents.mainFrame
      )
        subscribed.send(DESKTOP_IPC.teamReminderEvent, event);
    },
    openOrFocus: windows.openOrFocus,
    createNotification: createTeamReminderNotification,
    diagnose: (code) => log.warn('团队桌面提醒', code),
  });
  const unready = () => {
    subscribed = undefined;
    reminders.unready();
  };
  const currentFrame = (event: IpcMainEvent) => {
    const win = windows.getMainWindow();
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return undefined;
    return event.senderFrame === win.webContents.mainFrame ? event.senderFrame : undefined;
  };
  const ready = (event: IpcMainEvent, value: unknown) => {
    const frame = currentFrame(event);
    if (!frame || typeof value !== 'boolean') return;
    if (!value) {
      if (subscribed === frame) unready();
      return;
    }
    subscribed = frame;
    reminders.ready();
  };
  const opened = (event: IpcMainEvent, clickId: unknown) => {
    if (subscribed && subscribed === currentFrame(event) && typeof clickId === 'string')
      reminders.finishOpen(clickId);
  };
  ipcMain.on(DESKTOP_IPC.teamReminderReady, ready);
  ipcMain.on(DESKTOP_IPC.teamReminderOpened, opened);
  return {
    receive: reminders.receive,
    attach(win: BrowserWindow) {
      const changed = () => reminders.focusChanged();
      win.on('focus', changed);
      win.on('blur', changed);
      win.on('show', changed);
      win.on('hide', changed);
      win.on('minimize', changed);
      win.on('restore', changed);
      win.webContents.on('did-start-navigation', (event) => {
        if (event.isMainFrame && !event.isSameDocument) unready();
      });
      win.webContents.on('render-process-gone', unready);
      win.webContents.once('destroyed', unready);
    },
    dispose() {
      ipcMain.off(DESKTOP_IPC.teamReminderReady, ready);
      ipcMain.off(DESKTOP_IPC.teamReminderOpened, opened);
      subscribed = undefined;
      reminders.dispose();
    },
  };
}
