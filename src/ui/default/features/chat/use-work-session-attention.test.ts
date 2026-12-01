import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import type { StartupState, WindowState } from '../../../../shared/contracts/app.ts';
import type { ChatEvent, WorkSessionAttention } from '../../../../shared/contracts/chat.ts';
import {
  getMissingAttentionSessions,
  subscribeWorkSessionAttention,
} from './use-work-session-attention.ts';

const question: WorkSessionAttention[] = [{ sessionId: 'A', kinds: ['question'] }];
const approval: WorkSessionAttention[] = [{ sessionId: 'B', kinds: ['approval'] }];

function fixture() {
  let onChatEvent: ((event: ChatEvent) => void) | undefined;
  let onStartupChange: ((state: StartupState) => void) | undefined;
  let onWindowChange: ((state: WindowState) => void) | undefined;
  const startup = Promise.withResolvers<StartupState>();
  const reads: PromiseWithResolvers<WorkSessionAttention[]>[] = [];
  const updates: WorkSessionAttention[][] = [];
  const services: Parameters<typeof subscribeWorkSessionAttention>[0] = {
    onChatEvent(listener) {
      onChatEvent = listener;
      return () => {
        onChatEvent = undefined;
      };
    },
    onStartupStateChanged(listener) {
      onStartupChange = listener;
      return () => {
        onStartupChange = undefined;
      };
    },
    onWindowStateChanged(listener) {
      onWindowChange = listener;
      return () => {
        onWindowChange = undefined;
      };
    },
    getStartupState() {
      assert.ok(onChatEvent && onStartupChange);
      return startup.promise;
    },
    listWorkSessionAttention() {
      const read = Promise.withResolvers<WorkSessionAttention[]>();
      reads.push(read);
      return read.promise;
    },
  };
  return {
    startup,
    reads,
    updates,
    invalidate: () => onChatEvent?.({ type: 'work-session-attention-changed' }),
    changeStartup: (state: StartupState) => onStartupChange?.(state),
    showWindow: (isVisible: boolean) => onWindowChange?.({ isMaximized: false, isVisible }),
    connect: () =>
      subscribeWorkSessionAttention(services, (items) => updates.push(items)).disconnect,
  };
}

test('合并变更事件，丢弃读取期间已过期的会话提示', async () => {
  const s = fixture();
  const disconnect = s.connect();
  s.startup.resolve({ phase: 'shell-ready', revision: 1 });
  await flush();
  assert.equal(s.reads.length, 1);

  s.invalidate();
  s.invalidate();
  await flush();
  assert.equal(s.reads.length, 1);
  s.reads[0]!.resolve(question);
  await flush();
  assert.deepEqual(s.updates, []);
  assert.equal(s.reads.length, 2);
  s.reads[1]!.resolve(approval);
  await flush();
  assert.deepEqual(s.updates, [approval]);

  s.invalidate();
  s.invalidate();
  await flush();
  assert.equal(s.reads.length, 3);
  disconnect();
  s.reads[2]!.resolve([]);
  s.invalidate();
  await flush();
  assert.deepEqual(s.updates, [approval]);
  assert.equal(s.reads.length, 3);
});

test('后端故障或读取失败时撤下提示，恢复或重新查看窗口时读取新状态', async () => {
  const s = fixture();
  const disconnect = s.connect();
  s.changeStartup({ phase: 'shell-ready', revision: 2 });
  s.startup.resolve({ phase: 'starting', revision: 1 });
  await flush();
  s.reads[0]!.resolve(question);
  await flush();
  assert.deepEqual(s.updates, [question]);

  s.invalidate();
  await flush();
  s.changeStartup({ phase: 'failed', revision: 3 });
  assert.deepEqual(s.updates, [question, []]);
  s.changeStartup({ phase: 'shell-ready', revision: 4 });
  s.reads[1]!.resolve(question);
  await flush();
  assert.deepEqual(s.updates, [question, []]);
  assert.equal(s.reads.length, 3);

  s.reads[2]!.resolve(approval);
  await flush();
  assert.deepEqual(s.updates, [question, [], approval]);
  s.invalidate();
  await flush();
  s.reads[3]!.reject(new Error('cannot read snapshot'));
  await flush();
  assert.deepEqual(s.updates, [question, [], approval, []]);

  s.showWindow(false);
  await flush();
  assert.equal(s.reads.length, 4);
  s.showWindow(true);
  s.showWindow(true);
  await flush();
  assert.equal(s.reads.length, 5);
  s.reads[4]!.resolve(question);
  await flush();
  assert.deepEqual(s.updates, [question, [], approval, [], question]);
  disconnect();

  const reconnect = s.connect();
  s.changeStartup({ phase: 'shell-ready', revision: 4 });
  await flush();
  s.reads[5]!.resolve([]);
  await flush();
  assert.deepEqual(s.updates, [question, [], approval, [], question, []]);
  reconnect();
});

test('一次刷新覆盖多个未载入事项，同一事项持续缺失时只尝试一次', () => {
  const sessions = [{ sessionId: 'active' }];
  const archived = [{ sessionId: 'archived' }];
  const initial = getMissingAttentionSessions(
    ['active', 'archived', 'A', 'B'],
    sessions,
    archived,
    new Set(),
  );
  assert.deepEqual(initial, { missing: new Set(['A', 'B']), shouldRefresh: true });

  const updatedSessions = [...sessions, { sessionId: 'A' }];
  const afterRefresh = getMissingAttentionSessions(
    ['A', 'B'],
    updatedSessions,
    archived,
    initial.missing,
  );
  assert.deepEqual(afterRefresh, { missing: new Set(['B']), shouldRefresh: false });

  const next = getMissingAttentionSessions(
    ['B', 'C'],
    updatedSessions,
    archived,
    afterRefresh.missing,
  );
  assert.deepEqual(next, { missing: new Set(['B', 'C']), shouldRefresh: true });
  const settled = getMissingAttentionSessions(['C'], updatedSessions, archived, next.missing);
  assert.deepEqual(settled, { missing: new Set(['C']), shouldRefresh: false });

  const newWait = getMissingAttentionSessions(
    ['B', 'C'],
    updatedSessions,
    archived,
    settled.missing,
  );
  assert.deepEqual(newWait, { missing: new Set(['B', 'C']), shouldRefresh: true });
});
