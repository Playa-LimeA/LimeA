import assert from 'node:assert/strict';
import test from 'node:test';
import {
  initial,
  plan,
  resolveTurn,
} from '../../../../../../application/games/limea-world/rules.ts';
import { meetingSummary } from './meeting-summary.ts';

function meeting(text: string) {
  const state = initial('海岛', [], 25);
  const turn = plan(state, { kind: 'ask', role: 'meeting', text }, 'test', 0);
  return resolveTurn(state, turn).messages;
}

test('同日只摘录最新会议，保留完整议题和本地答复中的经营依据', () => {
  const subject = '现金够用吗？\n请分别给出你们的建议。';
  const previous = meeting('第一次会议').map((m) => ({ ...m, text: '上一轮发言' }));
  const direct = initial('海岛', [], 25);
  const turn = plan(direct, { kind: 'ask', role: 'product', text: '私下报价' }, 'chat', 0);
  const chat = resolveTurn(direct, turn).messages;
  assert.equal(meetingSummary(chat), null);
  assert.deepEqual(meetingSummary([...previous, ...chat, ...meeting(subject), ...chat]), {
    subject,
    notes: [
      { role: 'assistant', text: '预留 20000 元工资与房租后还剩 80000 元。' },
      { role: 'product', text: '至少要卖出 311 份才够本。' },
      { role: 'studio', text: '可以并行做内容和工具，给每位负责人留足工期。' },
      { role: 'growth', text: '先发小规模演示，别把浏览量当成成交。' },
    ],
  });
});

test('会议小结保留建议，去掉标题和列表标记、引用及表格附件', () => {
  const messages = meeting('# **预算会**');
  messages[1].text =
    '> 老板 · 上轮建议先投放\n\n## 支出\n1. 建议先预留 **两万元**。\n2. 余款下周再定。';
  messages[1].table = { title: '明细', columns: ['项目', '金额'], rows: [['试用', '500']] };
  const result = meetingSummary(messages);
  assert.equal(result?.subject, '预算会');
  assert.deepEqual(result?.notes[0], { role: 'assistant', text: '建议先预留 两万元。' });
});

test('点名补充后小结按原岗位顺序采用各自的最新意见，缺少首轮时不补齐', () => {
  const round = meeting('先做试用吗？');
  const answer = { ...round[2], followupFrom: 'growth' as const, text: '建议先做试用。' };
  const response = { ...round[1], followupFrom: 'product' as const, text: '我反对免费试用。' };
  const summary = meetingSummary([...meeting('上一个问题'), ...round, answer, response]);
  assert.equal(summary?.subject, '先做试用吗？');
  assert.deepEqual(
    summary?.notes.map((n) => n.role),
    ['assistant', 'product', 'studio', 'growth'],
  );
  assert.deepEqual(summary?.notes.slice(0, 2), [
    { role: 'assistant', text: '我反对免费试用。' },
    { role: 'product', text: '建议先做试用。' },
  ]);
  assert.equal(meetingSummary([...round.slice(1), answer]), null);
  assert.equal(meetingSummary([...round.slice(0, 2), answer, ...round.slice(3)]), null);
  assert.equal(meetingSummary([...round, { ...answer, day: 2 }]), null);
});

test('所有房间共用 100 条历史，被截掉会议议题后不再生成小结', () => {
  let state = initial('海岛', [], 25);
  state.messages = meeting('要不要投放？');
  for (let i = 0; i < 48; i++) {
    const ask = { kind: 'ask', role: 'assistant', text: '核对现金' } as const;
    state = resolveTurn(state, plan(state, ask, String(i), 0));
  }
  assert.equal(state.messages.length, 100);
  assert.equal(state.messages[0].role, 'assistant');
  assert.equal(meetingSummary(state.messages), null);
});

test('不回退到同日旧会议，也不用私聊、跨日或错序发言补齐最新一轮', () => {
  const previous = meeting('定价');
  const [owner, assistant, product, studio, growth] = meeting('渠道');
  assert.equal(meetingSummary([...previous, owner, assistant]), null);
  assert.equal(meetingSummary([owner, product, assistant, studio, growth]), null);
  assert.equal(meetingSummary([owner, assistant, product, studio, { ...growth, day: 2 }]), null);
  assert.equal(
    meetingSummary([owner, assistant, product, studio, { ...growth, room: 'growth' }]),
    null,
  );
});

test('优先保留分歧和小数金额，过长摘录不拆分表情', () => {
  const messages = meeting('我们能接受多少成本？');
  messages[1].text = '建议再看看。我不同意立即投放。';
  messages[2].text = '收到！单份成本是 12.50 元。可以降价。';
  const prefix = '啊'.repeat(34) + '👩‍💻';
  messages[3].text = prefix + '还要再讨论。';
  const result = meetingSummary(messages);
  assert.equal(result?.notes[0].text, '我不同意立即投放。');
  assert.equal(result?.notes[1].text, '单份成本是 12.50 元。');
  assert.equal(result?.notes[2].text, prefix + '…');
});
