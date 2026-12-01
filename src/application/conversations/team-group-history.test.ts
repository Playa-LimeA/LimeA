import assert from 'node:assert/strict';
import test from 'node:test';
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

test('追加引导通过 modelContent 拼在原消息后并计入必要输入预算', () => {
  const claim = {
    content: '原问题',
    guidance: ['第一条引导', '第二条引导'],
    context: [{ text: '过往讨论' }],
  };
  const modelContent = teamGroupModelContent(claim);
  assert.match(modelContent, /^原问题\n\n本轮进行中用户追加的引导：\n第一条引导\n第二条引导$/);
  assert.ok(
    requiredGroupInputTokens(claim) >
      requiredGroupInputTokens({ content: claim.content, guidance: [] }),
  );
  assert.throws(
    () =>
      teamGroupHistory(
        { content: '原问题', guidance: ['超长引导'.repeat(1000)], context: [] },
        { contextWindow: 1024, contextOutputReserve: 256 },
      ),
    { name: 'ContextHistoryTooLargeError' },
  );
});
