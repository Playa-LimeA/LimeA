import { contextBridge } from 'electron';
import { createTeamReminderBridge } from './team-desktop-reminders';
import { createDesktopApi } from './desktop-api';
import { BROWSER_GUEST_WEBVIEW_ARG } from '../shared/protocol/browser-guest-ipc';
import { installBrowserWebview } from './browser-webview';

contextBridge.exposeInMainWorld('limea', createDesktopApi());
contextBridge.exposeInMainWorld('limeaReminders', createTeamReminderBridge());

if (process.isMainFrame && process.argv.includes(BROWSER_GUEST_WEBVIEW_ARG)) {
  installBrowserWebview();
}
