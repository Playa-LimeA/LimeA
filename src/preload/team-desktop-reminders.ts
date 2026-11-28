import { ipcRenderer, type IpcRendererEvent } from 'electron';
import { DESKTOP_IPC } from '../shared/protocol/desktop-ipc';
import type {
  TeamReminderBridge,
  TeamReminderUiEvent,
} from '../shared/contracts/team-desktop-reminder';

export function createTeamReminderBridge(): TeamReminderBridge {
  let subscriptions = 0;
  return {
    subscribe(listener) {
      const receive = (_event: IpcRendererEvent, value: TeamReminderUiEvent) => listener(value);
      ipcRenderer.on(DESKTOP_IPC.teamReminderEvent, receive);
      if (++subscriptions === 1) ipcRenderer.send(DESKTOP_IPC.teamReminderReady, true);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        ipcRenderer.off(DESKTOP_IPC.teamReminderEvent, receive);
        if (--subscriptions === 0) ipcRenderer.send(DESKTOP_IPC.teamReminderReady, false);
      };
    },
    finishOpen(clickId) {
      ipcRenderer.send(DESKTOP_IPC.teamReminderOpened, clickId);
    },
  };
}
