/** A newly persisted scheduled reply, addressed to its original private conversation. */
export interface TeamDesktopReminder {
  characterId: string;
  sessionId: string;
  messageId: string;
  characterName: string;
  preview: string;
}

export type TeamReminderUiEvent =
  | { type: 'card'; reminder: TeamDesktopReminder }
  | { type: 'clear' }
  | { type: 'open'; clickId: string; expiresAt: number; reminder: TeamDesktopReminder };

/** Built-in UI subscription, scoped to the current main-window document. */
export interface TeamReminderBridge {
  subscribe(listener: (event: TeamReminderUiEvent) => void): () => void;
  finishOpen(clickId: string): void;
}
