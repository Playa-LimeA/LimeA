import type { DesktopApi } from '../shared/contracts/app';
import type { TeamReminderBridge } from '../shared/contracts/team-desktop-reminder';
import type { ComputerControls } from '../shared/games/limea-world/computer';

declare global {
  interface Window {
    limea?: DesktopApi;
    limeaReminders?: TeamReminderBridge;
    limeaWorldComputer?: ComputerControls;
  }
}
