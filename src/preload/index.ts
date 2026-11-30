import { contextBridge } from 'electron';
import { createTeamReminderBridge } from './team-desktop-reminders';
import { createDesktopApi } from './desktop-api';

contextBridge.exposeInMainWorld('limea', createDesktopApi());
contextBridge.exposeInMainWorld('limeaReminders', createTeamReminderBridge());
