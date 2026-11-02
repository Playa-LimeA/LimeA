import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentDetail } from '../../../../shared/contracts/subagents.ts';
import { mergeAgentMessages, refreshAgentDetail } from './subagent-history.ts';

const messages = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => ({
    messageId: `m${from + i}`,
    sequence: from + i,
    revision: 1,
    content: `message ${from + i}`,
  })) as AgentDetail['messages'];
const detail = (from: number, to: number) =>
  ({
    messages: messages(from, to),
    nextCursor: from > 1 ? { sequence: from, messageId: `m${from}` } : null,
  }) as AgentDetail;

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
  const latest = await refreshAgentDetail(
    async (before) => {
      reads.push(before?.sequence ?? 0);
      return !before ? detail(93, 122) : before.sequence === 93 ? detail(63, 92) : detail(33, 62);
    },
    detail(1, 60),
  );
  assert.deepEqual(reads, [0, 93, 63]);
  const all = mergeAgentMessages(messages(1, 60), latest.messages);
  assert.deepEqual(
    all.map((m) => m.sequence),
    Array.from({ length: 122 }, (_, i) => i + 1),
  );
  let calls = 0;
  await refreshAgentDetail(
    async () => {
      calls++;
      return detail(1, 30);
    },
    detail(1, 20),
  );
  assert.equal(calls, 1);
});

test('新增消息刚好占满一页时仍核对旧末条，流式文本能刷新到终态', async () => {
  const previous = detail(1, 30);
  previous.messages[29] = { ...previous.messages[29]!, status: 'partial', content: 'in progress' };
  let calls = 0;
  const latest = await refreshAgentDetail(async (before) => {
    calls++;
    if (!before) return detail(31, 60);
    const older = detail(1, 30);
    older.messages[29] = {
      ...older.messages[29]!,
      revision: 2,
      status: 'complete',
      content: 'finished',
    };
    return older;
  }, previous);
  const all = mergeAgentMessages(previous.messages, latest.messages);
  assert.equal(calls, 2);
  assert.equal(all[29]?.status, 'complete');
  assert.equal(all[29]?.content, 'finished');
});
