import { contextBridge } from 'electron';
import { createTeamReminderBridge } from './team-desktop-reminders';
import { createDesktopApi } from './desktop-api';
import { BROWSER_GUEST_WEBVIEW_ARG } from '../shared/protocol/browser-guest-ipc';
import { installBrowserWebview } from './browser-webview';
import { createComputerControls } from './world-computer';

contextBridge.exposeInMainWorld('limea', createDesktopApi());
contextBridge.exposeInMainWorld('limeaReminders', createTeamReminderBridge());

if (
  process.isMainFrame &&
  new URLSearchParams(window.location.search).get('surface') === 'game-center'
) {
  contextBridge.exposeInMainWorld('limeaWorldComputer', createComputerControls());
}

if (process.isMainFrame && process.argv.includes(BROWSER_GUEST_WEBVIEW_ARG)) {
  installBrowserWebview();
}
