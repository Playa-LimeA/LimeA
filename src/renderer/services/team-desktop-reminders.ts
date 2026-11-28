import type { TeamReminderUiEvent } from '../../shared/contracts/team-desktop-reminder';

export function onTeamDesktopReminder(listener: (event: TeamReminderUiEvent) => void): () => void {
  return window.limeaReminders?.subscribe(listener) ?? (() => {});
}

export function finishTeamReminderOpen(clickId: string): void {
  window.limeaReminders?.finishOpen(clickId);
}
