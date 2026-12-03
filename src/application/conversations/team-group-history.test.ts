import assert from 'node:assert/strict';
import test from 'node:test';
import type { TeamGroupToolFact } from '../ports/team-group-store.ts';
import { compactionThreshold } from '../../harness/core/context-usage.ts';
import {
  requiredGroupInputTokens,
  teamGroupHistory,
  teamGroupModelContent,
} from './team-group-history.ts';

test('群历史优先保留引用与最近回复，当前输入由内核另行追加', () => {
  const history = teamGroupHistory(
    {
      content: '当前问题',
      reference: { speaker: '测试', text: '旧消息中被明确引用的正文' },
      context: [
        { text: '很早的历史'.repeat(1000) },
        { speaker: '开发', text: '同一轮中已发布的回复' },
      ],
    },
    { contextWindow: 1024, contextOutputReserve: 256 },
  );
  const serialized = JSON.stringify(history);
  assert.match(serialized, /开发.+同一轮中已发布的回复/);
  assert.match(serialized, /旧消息中被明确引用的正文/);
  assert.doesNotMatch(serialized, /当前问题|很早的历史/);
});

test('群引用与当前问题超出上下文时报告超限', () => {
  assert.throws(
    () =>
      teamGroupHistory(
        { content: '当前问题', reference: { text: '长引用'.repeat(1000) }, context: [] },
        { contextWindow: 1024, contextOutputReserve: 256 },
      ),
    { name: 'ContextHistoryTooLargeError' },
  );
});

test('工具事实作为引用数据按预算裁剪，优先保留待核对与外写回执，不影响必需输入', () => {
  const fact: TeamGroupToolFact = {
    memberId: 'a',
    speaker: 'A',
    tool: 'action',
    status: 'call-succeeded',
    count: 1,
  };
  const claim = {
    content: '当前消息',
    reference: { text: '重要引用' },
    guidance: ['最新引导'],
    context: [],
    earlierTools: {
      facts: [
        { ...fact, tool: 'unknown-action', status: 'outcome-unknown' as const },
        ...Array.from({ length: 7 }, (_, i) => ({ ...fact, tool: `read-${i}` })),
      ],
      omitted: 3,
    },
    previousAttemptTools: {
      facts: [{ ...fact, tool: 'confirmed-send', status: 'write-confirmed' as const }],
      omitted: 0,
    },
  };
  const roomy = teamGroupHistory(claim, { contextWindow: 10000 });
  assert.equal(roomy.length, 1);
  assert.equal(roomy[0]?.role, 'user');
  const body = String(roomy[0]?.content);
  assert.match(body, /own previous attempts.+confirmed-send/);
  assert.match(body, /earlier speakers.+unknown-action/);
  assert.match(body, /"omitted":4/);
  assert.doesNotMatch(body, /read-6/);
  const tight = { contextWindow: 1024, contextOutputReserve: 256, groupPromptTokens: 0 };
  tight.groupPromptTokens =
    compactionThreshold(1024, 90, 256) - requiredGroupInputTokens(claim, tight) - 1;
  const compact = teamGroupHistory(claim, tight);
  assert.match(String(compact[0]?.content), /重要引用/);
  assert.doesNotMatch(String(compact[0]?.content), /confirmed-send|unknown-action/);
  assert.match(teamGroupModelContent(claim, tight), /最新引导/);
  assert.match(
    String(
      teamGroupHistory(claim, { ...tight, groupPromptTokens: tight.groupPromptTokens - 12 })[0]
        ?.content,
    ),
    /"omittedToolFacts":12/,
  );
});

test('群回复为模型实际开放的工具、名册及提示预留空间，保留触发消息和明确引用', () => {
  const claim = {
    content: '刚才谈的事情',
    reference: { text: '一定保留' },
    context: [{ text: '过往讨论'.repeat(60) }],
  };
  const model = { contextWindow: 1024, contextOutputReserve: 128 };
  assert.match(JSON.stringify(teamGroupHistory(claim, model)), /过往讨论/);
  const history = JSON.stringify(teamGroupHistory(claim, { ...model, groupPromptTokens: 700 }));
  assert.doesNotMatch(history, /过往讨论/);
  assert.match(history, /一定保留/);
});

test('多条单独合规但累计超限的引导按模型预算保留最新并标注省略，首次与重试均不抛错', () => {
  const model = { contextWindow: 1024, contextOutputReserve: 256, groupPromptTokens: 200 };
  const smallGuidance = ['第一条引导', '第二条引导'];
  const smallClaim = {
    content: '原问题',
    guidance: smallGuidance,
    context: [{ text: '过往讨论' }],
  };
  assert.match(
    teamGroupModelContent(smallClaim, model),
    /^原问题\n\n本轮进行中用户追加的引导：\n第一条引导\n第二条引导$/,
  );
  assert.ok(
    requiredGroupInputTokens(smallClaim, model) >
      requiredGroupInputTokens({ content: smallClaim.content, guidance: [] }, model),
  );

  // 5 条各自合规、但累计超出 model 可用输入预算的引导
  const five = Array.from(
    { length: 5 },
    (_, index) => `第${index + 1}条引导：` + '细则'.repeat(70),
  );
  const budget = compactionThreshold(1024, 90, 256) - 200;
  for (const item of five) {
    assert.ok(requiredGroupInputTokens({ content: '原问题', guidance: [item] }, model) <= budget);
    assert.doesNotThrow(() =>
      teamGroupHistory({ content: '原问题', guidance: [item], context: [] }, model),
    );
  }
  assert.ok(requiredGroupInputTokens({ content: '原问题', guidance: five }) > budget);

  const claim = {
    content: '原问题',
    guidance: five,
    context: [{ text: '过往讨论' }],
  };
  const trimmed = teamGroupModelContent(claim, model);
  assert.match(trimmed, /已省略 \d+ 条较早引导/);
  assert.match(trimmed, /第5条引导/);
  assert.doesNotMatch(trimmed, /第1条引导/);
  assert.ok(requiredGroupInputTokens(claim, model) <= budget);
  // 首次认领与同模型重试均不抛 ContextHistoryTooLargeError
  assert.doesNotThrow(() => teamGroupHistory(claim, model));
  assert.doesNotThrow(() => teamGroupHistory(claim, model));

  // 单条超限或极端紧预算时安全降级，永不因引导本身抛错
  const hugeClaim = { content: '原问题', guidance: ['超长引导'.repeat(1000)], context: [] };
  assert.match(teamGroupModelContent(hugeClaim, model), /已省略 1 条较早引导/);
  assert.doesNotThrow(() => teamGroupHistory(hugeClaim, model));

  const tightModel = {
    contextWindow: 1024,
    contextOutputReserve: 256,
    groupPromptTokens:
      compactionThreshold(1024, 90, 256) -
      requiredGroupInputTokens({ content: '原问题', guidance: [] }) -
      2,
  };
  assert.equal(teamGroupModelContent(hugeClaim, tightModel), '原问题');
  assert.doesNotThrow(() => teamGroupHistory(hugeClaim, tightModel));
});
