import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  ChatMessage,
  ChatMessageCursor,
  ChatPage,
} from '../../../../shared/contracts/chat.ts';
import { mergeAgentMessages, restoreAgentHistory } from './subagent-history.ts';

const messages = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => ({
    messageId: `m${from + i}`,
    sequence: from + i,
    revision: 1,
    content: `message ${from + i}`,
  })) as ChatMessage[];
const detail = (from: number, to: number) =>
  ({
    items: messages(from, to),
    nextCursor: from > 1 ? { sequence: from, messageId: `m${from}` } : null,
  }) as ChatPage<ChatMessage, ChatMessageCursor>;

test('详情新消息刷新保留已载入页，不丢分页交界消息或回退到旧修订', () => {
  const loaded = mergeAgentMessages(messages(1, 30), messages(31, 60));
  const refreshed = mergeAgentMessages(loaded, messages(33, 62));
  assert.deepEqual(
    refreshed.map((m) => m.sequence),
    Array.from({ length: 62 }, (_, i) => i + 1),
  );
  const newer = { ...refreshed[61]!, revision: 3, content: 'complete result' };
  assert.deepEqual(mergeAgentMessages([newer], [refreshed[61]!]), [newer]);
});

test('详情长时间未刷新时补齐中间页，已到最早边界时停止读取', async () => {
  const reads: number[] = [];
  const latest = await restoreAgentHistory(detail(93, 122), detail(1, 60), async (before) => {
    reads.push(before.sequence);
    return before.sequence === 93 ? detail(63, 92) : detail(33, 62);
  });
  assert.deepEqual(reads, [93, 63]);
  const all = latest.items;
  assert.equal(latest.nextCursor, null);
  assert.deepEqual(
    all.map((m) => m.sequence),
    Array.from({ length: 122 }, (_, i) => i + 1),
  );
  let calls = 0;
  await restoreAgentHistory(detail(1, 30), detail(1, 20), async () => {
    calls++;
    return detail(1, 30);
  });
  assert.equal(calls, 0);
});

test('新增消息刚好占满一页时仍核对旧末条，流式文本能刷新到终态', async () => {
  const previous = detail(1, 30);
  previous.items[29] = { ...previous.items[29]!, status: 'partial', content: 'in progress' };
  let calls = 0;
  const latest = await restoreAgentHistory(detail(31, 60), previous, async () => {
    calls++;
    const older = detail(1, 30);
    older.items[29] = {
      ...older.items[29]!,
      revision: 2,
      status: 'complete',
      content: 'finished',
    };
    return older;
  });
  const all = latest.items;
  assert.equal(calls, 1);
  assert.equal(all[29]?.status, 'complete');
  assert.equal(all[29]?.content, 'finished');
});

test('重新显示保留早页游标，隐藏或切换后停止继续补页', async () => {
  const previous = detail(31, 60);
  const restored = await restoreAgentHistory(detail(33, 62), previous, async () => {
    throw new Error('no gap');
  });
  assert.deepEqual(restored.nextCursor, previous.nextCursor);
  assert.equal(restored.items[0]?.sequence, 31);
  let current = true;
  let reads = 0;
  await restoreAgentHistory(
    detail(121, 150),
    previous,
    async () => {
      reads++;
      current = false;
      return detail(91, 120);
    },
    () => current,
  );
  assert.equal(reads, 1);
});
