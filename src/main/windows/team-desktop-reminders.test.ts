import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import type {
  TeamDesktopReminder,
  TeamReminderUiEvent,
} from '../../shared/contracts/team-desktop-reminder.ts';
import { createTeamDesktopReminders } from './team-desktop-reminders.ts';

class NativeBanner extends EventEmitter {
  shown = false;
  closed = false;
  show() {
    this.shown = true;
  }
  close() {
    this.closed = true;
    this.emit('close', { reason: 'applicationHidden' });
  }
}

function reminder(messageId: string): TeamDesktopReminder {
  return {
    sessionId: 'session',
    messageId,
    characterId: 'character',
    characterName: '成员',
    preview: '消息预览',
  };
}

function fixture() {
  const events: TeamReminderUiEvent[] = [];
  const banners: NativeBanner[] = [];
  const errors: string[] = [];
  const state = { foreground: false, supported: true, opens: 0 };
  const router = createTeamDesktopReminders({
    isForeground: () => state.foreground,
    createNotification() {
      if (!state.supported) return undefined;
      const banner = new NativeBanner();
      banners.push(banner);
      return banner;
    },
    openOrFocus() {
      state.opens++;
      state.foreground = true;
      return Promise.resolve();
    },
    send: (event) => events.push(event),
    diagnose: (code) => errors.push(code),
  });
  return { router, banners, events, state, errors };
}

test('前台候选在界面就绪后只投递一次，失焦只清卡', (t) => {
  const { router, banners, events, state } = fixture();
  t.after(() => router.dispose());
  state.foreground = true;
  const first = reminder('m1');
  router.receive(first);
  router.receive(first);
  router.ready();
  router.ready();
  state.foreground = false;
  router.focusChanged();
  router.receive(first);
  assert.equal(banners.length, 0);
  assert.deepEqual(events, [{ type: 'card', reminder: first }, { type: 'clear' }]);
});

test('等待界面期间收窗时发系统通知，超时仍在前台的候选到期', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { router, banners, events, state } = fixture();
  t.after(() => router.dispose());
  state.foreground = true;
  router.receive(reminder('expired'));
  t.mock.timers.tick(2000);
  router.receive(reminder('hidden'));
  state.foreground = false;
  router.focusChanged();
  state.foreground = true;
  router.ready();
  t.mock.timers.tick(2000);
  assert.equal(banners.length, 1);
  assert.equal(banners[0]!.shown, true);
  assert.deepEqual(events, []);
});

test('通知中心点击在界面重载后交付同一个打开请求，确认后停止投递', async (t) => {
  const { router, banners, events, state } = fixture();
  t.after(() => router.dispose());
  const candidate = reminder('native1');
  router.receive(candidate);
  banners[0]!.emit('close', { reason: 'timedOut' });
  banners[0]!.emit('click');
  await Promise.resolve();
  assert.equal(state.opens, 1);
  assert.equal(events.length, 0);
  router.ready();
  const first = events[0];
  assert.ok(first?.type === 'open');
  assert.deepEqual(first.reminder, candidate);
  assert.ok(first.expiresAt > Date.now());
  router.ready();
  router.unready();
  router.ready();
  assert.deepEqual(events, [first, first]);
  router.finishOpen(first.clickId);
  router.unready();
  router.ready();
  assert.equal(events.length, 2);
});

test('快速点击只保留最新目标，超时清理未确认的打开请求', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { router, banners, events } = fixture();
  t.after(() => router.dispose());
  router.receive(reminder('first'));
  router.receive(reminder('second'));
  banners[0]!.emit('click');
  banners[1]!.emit('click');
  await Promise.resolve();
  router.ready();
  assert.equal(events.length, 1);
  const delivered = events[0];
  assert.ok(delivered?.type === 'open');
  assert.equal(delivered.reminder.messageId, 'second');
  router.unready();
  t.mock.timers.tick(30_000);
  router.ready();
  assert.equal(events.length, 1);
});

test('淘汰最旧的原生通知会同时撤回系统条目，退出撤回剩余条目', () => {
  const { router, banners, state, errors } = fixture();
  state.supported = false;
  router.receive(reminder('unsupported'));
  assert.deepEqual(errors, ['reminder-system-unsupported']);
  state.supported = true;
  for (let i = 0; i < 33; i++) router.receive(reminder(String(i)));
  assert.equal(banners.length, 33);
  assert.equal(banners[0]!.closed, true);
  assert.equal(banners[1]!.closed, false);
  banners[0]!.emit('click');
  assert.equal(state.opens, 0);
  router.dispose();
  assert.ok(banners.every((banner) => banner.closed));
  banners[1]!.emit('click');
  router.receive(reminder('after-quit'));
  assert.equal(state.opens, 0);
  assert.equal(banners.length, 33);
});
