import type { DesktopApi } from '../shared/contracts/app';

import type { TeamReminderBridge } from '../shared/contracts/team-desktop-reminder';

declare global {
  interface Window {
    limea?: DesktopApi;
    limeaReminders?: TeamReminderBridge;
  }
}
