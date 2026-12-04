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

test('跨轮与显式引用工具记录及失败轮次按余量附加，紧预算先丢跨轮记录并支持长标题回退短名', () => {
  const claim = {
    content: '邮件发了吗',
    reference: {
      speaker: 'A',
      text: '我处理了',
      tools: [
        {
          tool: 'plugin_0123456789abcdef_send_message',
          title: 'Gmail · 发送邮件',
          shortTitle: '发送邮件',
          status: 'write-confirmed' as const,
          count: 1,
        },
      ],
    },
    context: [
      {
        speaker: 'A',
        text: '上一轮已发',
        tools: [
          {
            tool: 'plugin_0123456789abcdef_search_messages',
            title: 'Gmail · 搜索邮件',
            shortTitle: '搜索邮件',
            status: 'call-succeeded' as const,
            count: 2,
          },
        ],
      },
      {
        speaker: 'C',
        text: '',
        replyFailed: true as const,
        tools: [
          {
            tool: 'plugin_0123456789abcdef_send_message',
            title: 'Gmail · 发送邮件',
            shortTitle: '发送邮件',
            status: 'write-confirmed' as const,
            count: 1,
          },
        ],
      },
    ],
    earlierTools: {
      facts: [
        {
          memberId: 'char-a',
          speaker: 'A',
          tool: 'plugin_0123456789abcdef_send_message',
          title: 'Gmail · 发送邮件',
          shortTitle: '发送邮件',
          status: 'write-confirmed' as const,
          count: 1,
        },
      ],
      omitted: 0,
    },
    previousAttemptTools: {
      facts: [
        {
          memberId: 'char-b',
          speaker: 'B',
          tool: 'plugin_0123456789abcdef_draft',
          title: `${'超长插件名'.repeat(24)} · ${'超长工具名'.repeat(24)}`,
          shortTitle: '草稿回执',
          status: 'outcome-unknown' as const,
          count: 3,
        },
      ],
      omitted: 0,
    },
  };
  const roomy = String(teamGroupHistory(claim, { contextWindow: 10000 })[0]?.content ?? '');
  assert.match(roomy, /Gmail · 发送邮件 \(write-confirmed\)/);
  assert.match(roomy, /Gmail · 搜索邮件 \(call-succeeded x2\)/);
  assert.match(roomy, /"replyFailed":true/);
  assert.doesNotMatch(roomy, /plugin_0123456789abcdef|char-a|char-b|"memberId"/);

  // 紧预算下保留 #110 同轮摘要与旧尝试（长标题回退短名），先丢跨轮工具与失败轮次
  const baseWithSummary = teamGroupHistory(
    {
      content: claim.content,
      reference: { speaker: 'A', text: '我处理了' },
      context: [{ speaker: 'A', text: '上一轮已发' }],
      earlierTools: claim.earlierTools,
      previousAttemptTools: {
        facts: [{ ...claim.previousAttemptTools.facts[0]!, title: '草稿回执' }],
        omitted: 0,
      },
    },
    { contextWindow: 10000 },
  );
  const tightBudget = {
    contextWindow: 1024,
    contextOutputReserve: 256,
    groupPromptTokens:
      compactionThreshold(1024, 90, 256) -
      Math.ceil(JSON.stringify(baseWithSummary[0]?.content).length / 3) -
      requiredGroupInputTokens(claim, { contextWindow: 1024, contextOutputReserve: 256 }) +
      40,
  };
  // 精确构造刚好容纳短名同轮+旧尝试+正文，但放不下跨轮工具的预算
  const exactModel = { contextWindow: 1024, contextOutputReserve: 256, groupPromptTokens: 0 };
  const neededForSummaryOnly = (() => {
    for (let gp = 700; gp >= 0; gp -= 5) {
      const m = { ...exactModel, groupPromptTokens: gp };
      try {
        const res = String(teamGroupHistory(claim, m)[0]?.content ?? '');
        if (
          res.includes('草稿回执') &&
          res.includes('outcome-unknown') &&
          res.includes('"count":3') &&
          res.includes('上一轮已发')
        ) {
          return m;
        }
      } catch {
        // continue
      }
    }
    return tightBudget;
  })();
  const compact = String(teamGroupHistory(claim, neededForSummaryOnly)[0]?.content ?? '');
  assert.match(compact, /我处理了/);
  assert.match(compact, /上一轮已发/);
  assert.match(compact, /草稿回执/);
  assert.match(compact, /outcome-unknown/);
  assert.match(compact, /"count":3/);
  assert.doesNotMatch(compact, /"replyFailed":true/);
  assert.doesNotMatch(compact, /搜索邮件 \(call-succeeded x2\)/);
});
