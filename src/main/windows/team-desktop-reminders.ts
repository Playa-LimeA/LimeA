import { randomUUID } from 'node:crypto';
import type {
  TeamDesktopReminder,
  TeamReminderUiEvent,
} from '../../shared/contracts/team-desktop-reminder.ts';

const READY_WAIT_MS = 2_000;
const OPEN_WAIT_MS = 30_000;
const MAX_RECENT_MESSAGES = 512;
const MAX_NATIVE_NOTIFICATIONS = 32;

export interface TeamReminderNativeNotification {
  on(event: 'click' | 'failed', listener: () => void): void;
  on(event: 'close', listener: (details: { reason?: string }) => void): void;
  show(): void;
  close(): void;
}

interface PendingOpen {
  event: Extract<TeamReminderUiEvent, { type: 'open' }>;
  timer: ReturnType<typeof setTimeout>;
  windowOpened: boolean;
  delivered: boolean;
}

export function createTeamDesktopReminders(options: {
  isForeground(): boolean;
  send(event: TeamReminderUiEvent): void;
  openOrFocus(): Promise<void>;
  createNotification(): TeamReminderNativeNotification | undefined;
  diagnose(code: string): void;
}) {
  const seen = new Set<string>();
  const live = new Set<TeamReminderNativeNotification>();
  const waiting = new Map<TeamDesktopReminder, ReturnType<typeof setTimeout>>();
  let pendingOpen: PendingOpen | undefined;
  let ready = false;
  let disposed = false;

  function send(event: TeamReminderUiEvent) {
    try {
      options.send(event);
    } catch {
      options.diagnose('reminder-window-send-failed');
    }
  }

  function clearOpen() {
    if (pendingOpen) clearTimeout(pendingOpen.timer);
    pendingOpen = undefined;
  }

  function deliverOpen() {
    if (!ready || !pendingOpen?.windowOpened || pendingOpen.delivered) return;
    if (Date.now() >= pendingOpen.event.expiresAt) {
      clearOpen();
      return;
    }
    pendingOpen.delivered = true;
    send(pendingOpen.event);
  }

  async function open(reminder: TeamDesktopReminder) {
    clearOpen();
    const event = {
      type: 'open' as const,
      clickId: randomUUID(),
      expiresAt: Date.now() + OPEN_WAIT_MS,
      reminder,
    };
    pendingOpen = {
      event,
      timer: setTimeout(clearOpen, OPEN_WAIT_MS),
      windowOpened: false,
      delivered: false,
    };
    try {
      await options.openOrFocus();
      if (pendingOpen?.event !== event) return;
      pendingOpen.windowOpened = true;
      deliverOpen();
    } catch {
      if (pendingOpen?.event === event) clearOpen();
      options.diagnose('reminder-window-open-failed');
    }
  }

  function withdraw(notification: TeamReminderNativeNotification) {
    live.delete(notification);
    try {
      notification.close();
    } catch {
      options.diagnose('reminder-system-close-failed');
    }
  }

  function showNative(reminder: TeamDesktopReminder) {
    let notification: TeamReminderNativeNotification | undefined;
    try {
      notification = options.createNotification();
      if (!notification) {
        options.diagnose('reminder-system-unsupported');
        return;
      }
      const oldest = live.values().next().value;
      if (live.size >= MAX_NATIVE_NOTIFICATIONS && oldest) withdraw(oldest);
      const current = notification;
      live.add(current);
      current.on('click', () => {
        if (live.delete(current)) void open(reminder);
      });
      current.on('close', (details) => {
        // Windows can retain a timed-out banner in Notification Center for a later click.
        if (details?.reason !== 'timedOut') live.delete(current);
      });
      current.on('failed', () => {
        live.delete(current);
        options.diagnose('reminder-system-show-failed');
      });
      current.show();
    } catch {
      if (notification) withdraw(notification);
      options.diagnose('reminder-system-show-failed');
    }
  }

  function route(reminder: TeamDesktopReminder) {
    if (!options.isForeground()) showNative(reminder);
    else if (ready) send({ type: 'card', reminder });
    else return false;
    return true;
  }

  function flushWaiting() {
    for (const [reminder, timer] of waiting) {
      if (route(reminder)) {
        clearTimeout(timer);
        waiting.delete(reminder);
      }
    }
  }

  return {
    receive(reminder: TeamDesktopReminder) {
      if (disposed || seen.has(reminder.messageId)) return;
      const oldest = seen.values().next().value;
      if (seen.size >= MAX_RECENT_MESSAGES && oldest !== undefined) seen.delete(oldest);
      seen.add(reminder.messageId);
      if (route(reminder)) return;
      waiting.set(
        reminder,
        setTimeout(() => {
          waiting.delete(reminder);
          if (!options.isForeground()) showNative(reminder);
        }, READY_WAIT_MS),
      );
    },
    ready() {
      if (disposed) return;
      ready = true;
      flushWaiting();
      deliverOpen();
    },
    unready() {
      ready = false;
      if (pendingOpen) pendingOpen.delivered = false;
    },
    focusChanged() {
      if (disposed) return;
      if (ready && !options.isForeground()) send({ type: 'clear' });
      flushWaiting();
    },
    finishOpen(clickId: string) {
      if (pendingOpen?.event.clickId === clickId) clearOpen();
    },
    dispose() {
      disposed = true;
      ready = false;
      clearOpen();
      for (const timer of waiting.values()) clearTimeout(timer);
      waiting.clear();
      seen.clear();
      for (const notification of live) withdraw(notification);
    },
  };
}
