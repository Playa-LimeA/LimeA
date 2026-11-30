import { Notification } from 'electron';
import { tHost } from '../i18n/host-i18n';

export function createTeamReminderNotification() {
  if (!Notification.isSupported()) return undefined;
  return new Notification({
    title: 'LimeA',
    body: tHost('teamDesktopReminder.nativeBody'),
    silent: true,
  });
}
