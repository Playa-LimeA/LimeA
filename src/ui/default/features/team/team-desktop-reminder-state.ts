import type { TeamDesktopReminder } from '../../../../shared/contracts/team-desktop-reminder.ts';
import { BLANK_CHARACTER_ID } from '../../../../shared/contracts/character-library.ts';

export interface ReminderCard {
  reminder: TeamDesktopReminder;
  count: number;
}

export interface ReminderCards {
  current: ReminderCard | null;
  pending: ReminderCard | null;
}

export const emptyReminderCards: ReminderCards = { current: null, pending: null };

export function receiveReminder(
  cards: ReminderCards,
  reminder: TeamDesktopReminder,
  interacting: boolean,
): ReminderCards {
  const previous = cards.pending ?? cards.current;
  const count = previous?.reminder.sessionId === reminder.sessionId ? previous.count + 1 : 1;
  const next = { reminder, count };
  return interacting && cards.current
    ? { current: cards.current, pending: next }
    : { current: next, pending: null };
}

export function dismissReminder(cards: ReminderCards, messageId: string): ReminderCards {
  return cards.current?.reminder.messageId === messageId
    ? { current: cards.pending, pending: null }
    : cards;
}

/** A named assistant remains the same member's conversation after a change of office. */
export function canOpenReminderOwner(
  characterId: string,
  sessionId: string,
  company: { memberIds: string[]; assistantMemberId: string | null } | null,
  chats: readonly { characterId: string; sessionId: string }[],
  cards: readonly { characterId: string }[],
): boolean {
  if (!chats.some((chat) => chat.characterId === characterId && chat.sessionId === sessionId))
    return false;
  const joined = (id: string) =>
    !!company?.memberIds.includes(id) && cards.some((card) => card.characterId === id);
  if (characterId === BLANK_CHARACTER_ID)
    return !company?.assistantMemberId || !joined(company.assistantMemberId);
  return joined(characterId);
}

export type ReminderOpenResult = 'available' | 'unavailable' | 'loadFailed';

/** Only the most recent click may navigate after an asynchronous directory lookup. */
export function createReminderNavigation(handlers: {
  resolve(reminder: TeamDesktopReminder): Promise<ReminderOpenResult>;
  display(reminder: TeamDesktopReminder, result: ReminderOpenResult): void;
  acknowledge(clickId: string): void;
}) {
  let cancel: ((acknowledge: boolean) => void) | null = null;
  return {
    open(reminder: TeamDesktopReminder, clickId?: string, expiresAt = Infinity) {
      cancel?.(true);
      const deadline = Math.min(Date.now() + 10_000, expiresAt);
      const finish = (acknowledge: boolean) => {
        clearTimeout(timer);
        cancel = null;
        if (clickId && acknowledge) handlers.acknowledge(clickId);
      };
      const complete = (result: ReminderOpenResult) => {
        if (cancel !== finish) return;
        handlers.display(reminder, Date.now() >= deadline ? 'loadFailed' : result);
        finish(true);
      };
      const timer = setTimeout(() => complete('loadFailed'), Math.max(0, deadline - Date.now()));
      cancel = finish;
      if (Date.now() >= deadline) return complete('loadFailed');
      void handlers.resolve(reminder).then(complete, () => complete('loadFailed'));
    },
    dispose() {
      // A replacement renderer can resume an unacknowledged native click.
      cancel?.(false);
    },
  };
}
