import assert from 'node:assert/strict';
import test from 'node:test';
import {
  inviteReplyName,
  inviteReplySchema,
} from '../../../shared/games/limea-world/chat-invite.ts';
import { initialDirector } from '../../../shared/games/limea-world/director.ts';
import { staff } from '../../../shared/games/limea-world/world.ts';
import { chatAnswer, prompt, proposalReply } from './agents.ts';
import { initialCommerce } from './commerce.ts';
import {
  inviteRoles,
  isFollowup,
  nextSpeaker,
  pendingSpeakers,
  recordSpeech,
} from './discussion.ts';
import { openBusiness } from './economy.ts';
import { canSubmitProposal, initial, plan, resolveTurn, turnMessages } from './rules.ts';

function company() {
  const state = initial(
    '回声',
    staff.map((role) => ({ role, name: role, characterId: role, instruction: '', model: 'test' })),
    48,
  );
  state.director = initialDirector();
  return state;
}
const question = { kind: 'ask', role: 'meeting', text: '先做试用吗？' } as const;
const reply = (note: string) => chatAnswer({ note });
const table = { title: '表内数字', columns: ['渠道', '定价'], rows: [['视频', '39']] };

test('点名只向第四版普通会议开放，正文、引用和特殊流程不追加发言', () => {
  const s = company();
  const ask = (text: string, attachmentId?: string) =>
    recordSpeech(
      plan(s, { ...question, text, attachmentId }, 'ask', 0),
      'assistant',
      reply('引用 @产品策划 请补充'),
    );
  const ordinary = ask('比较一下这两份企划');
  assert.deepEqual(pendingSpeakers(ordinary), ['product', 'studio', 'growth']);
  assert.deepEqual(inviteRoles(s, ordinary, 'product'), ['assistant']);
  assert.deepEqual(inviteRoles(s, ordinary, 'studio'), []);
  for (const t of [
    ask('都在吗？'),
    ask('发帖到贴吧：发布前先征求意见'),
    ask('列出配图'),
    ask('批准 #1'),
    ask('驳回 #2'),
    ask('把 #1 提案的预算改到 5000 元'),
    ask('设计上还有什么想法？', 'attached'),
    plan(s, { ...question, role: 'product' }, 'chat', 0),
  ])
    assert.deepEqual(inviteRoles(s, t, 'product'), [], t.id);
  delete s.director;
  assert.deepEqual(inviteRoles(s, ordinary, 'product'), []);
  const schema = inviteReplySchema(['assistant']);
  assert.equal(schema.safeParse({ note: '请再算一遍', role: 'assistant' }).success, true);
  for (const data of [
    { role: 'assistant', note: ' ' },
    { role: 'assistant', note: '问'.repeat(361) },
    { role: 'growth', note: '请回答' },
    { role: 'assistant', note: '请回答', proposalId: 1 },
  ])
    assert.equal(schema.safeParse(data).success, false);
});

test('先完成首轮，点名只给已经答复的其他模型席位，不能重复邀请或超过两次', () => {
  const s = company();
  s.people = s.people.filter((p) => p.role !== 'product');
  let t = plan(s, question, 'discuss', 0);
  assert.deepEqual(inviteRoles(s, t, 'assistant'), []);
  t = recordSpeech(t, 'assistant', reply('预留两天'));
  assert.deepEqual(inviteRoles(s, t, 'studio'), ['assistant']);
  assert.throws(() => recordSpeech(t, 'studio', reply('请补充'), 'growth'));
  assert.throws(() => recordSpeech(t, 'studio', reply('请补充'), 'studio'));
  t = recordSpeech(t, 'studio', reply('助理，何时给客户试用？'), 'assistant');
  assert.deepEqual(pendingSpeakers(t), ['growth', 'assistant']);
  assert.equal(isFollowup(t), false);
  assert.equal(nextSpeaker(t), 'growth');
  assert.deepEqual(inviteRoles(s, t, 'growth'), ['studio']);
  assert.throws(() => recordSpeech(t, 'growth', reply('请补充'), 'assistant'));
  assert.throws(() => recordSpeech(t, 'assistant', reply('提前答复')));
  t = recordSpeech(t, 'growth', reply('制作主管，来得及吗？'), 'studio');
  assert.deepEqual(pendingSpeakers(t), ['assistant', 'studio']);
  assert.equal(isFollowup(t), true);
  assert.deepEqual(inviteRoles(s, t, 'assistant'), []);
  assert.throws(() => recordSpeech(t, 'assistant', reply('运营，怎么推？'), 'growth'));
  const lines = turnMessages(s, t, 'assistant');
  assert.deepEqual(
    lines.map((m) => m.role),
    ['owner', ...staff],
  );
  assert.match(lines[2]!.text, /够本/);
  t = recordSpeech(t, 'assistant', reply('明天'));
  assert.deepEqual(pendingSpeakers(t), ['studio']);
  assert.equal(canSubmitProposal(s, t, 'studio'), false);
  // 本地继续保留已完成的补充，不替未答复的制作主管虚构第二次回答。
  const local = resolveTurn(s, t);
  assert.equal(local.messages.length, 6);
  assert.equal(local.messages.at(-1)?.text, '明天');
  assert.equal(local.messages.at(-1)?.followupFrom, 'studio');
});

test('同一条市场调查在私聊隔离历史，在会议补充中能看见提问和后续发言', () => {
  const s = openBusiness(company());
  s.commerce = initialCommerce();
  s.messages.push({ room: 'assistant', role: 'owner', day: 1, text: '私下约定' });
  const text = '帮我比较一下 .com 和 .top，哪个连续用两期便宜？';
  const direct = plan(s, { kind: 'ask', role: 'assistant', text }, 'chat', 0);
  assert.deepEqual(inviteRoles(s, direct, 'assistant'), []);
  const privateReply = prompt(s, direct, 'assistant', true, true);
  assert.match(privateReply, /names\.world/);
  assert.doesNotMatch(privateReply, /私下约定|invite_reply/);

  let t = plan(s, { ...question, text }, 'meeting', 0);
  t = recordSpeech(t, 'assistant', reply('首期价格不能代表总成本'));
  assert.deepEqual(inviteRoles(s, t, 'product'), ['assistant']);
  t = recordSpeech(t, 'product', reply('助理，能否给出续费差价？'), 'assistant');
  t = recordSpeech(t, 'studio', reply('还要考虑交付时间'));
  t = recordSpeech(t, 'growth', reply('预计两周后结束宣传'));
  const supplement = prompt(s, t, 'assistant', true, false, inviteRoles(s, t, 'assistant'));
  assert.match(supplement, /回答 product/);
  assert.match(supplement, /能否给出续费差价/);
  assert.match(supplement, /两周后结束宣传/);
  assert.doesNotMatch(supplement, /私下约定|search_world|submit_proposal/);
});

test('补充可继续点名，后发者只见正式文字，首轮提案不因补充丢失或重复提交', () => {
  const s = company();
  s.messages.push({ room: 'product', role: 'owner', day: 1, text: '私聊折扣' });
  let t = plan(s, question, 'discuss', 0);
  t = recordSpeech(t, 'assistant', reply('暂不开放购买'));
  const draft = proposalReply(
    {
      note: '我建议先试售。',
      proposal: {
        title: '校园图册',
        description: '摄影工具',
        readme: '内部企划书原文',
        author: 'product',
        cost: 4000,
        price: 29,
        channel: 'forum',
      },
    },
    'product',
  );
  t = recordSpeech(t, 'product', { ...draft.reply, proposal: draft.proposal });
  t = recordSpeech(t, 'studio', { ...reply('可以按时交付'), table });
  const roles = inviteRoles(s, t, 'growth');
  const before = prompt(s, t, 'growth', true, true, roles);
  assert.ok(before.includes(inviteReplyName));
  assert.match(before, /多次核实/);
  assert.doesNotMatch(before, /私聊折扣|内部企划书原文|表内数字/);
  t = recordSpeech(t, 'growth', reply('产品策划，试售怎么定价？'), 'product');
  assert.equal(canSubmitProposal(s, t, 'product'), false);
  const followup = prompt(s, t, 'product', true, false, inviteRoles(s, t, 'product'));
  assert.match(followup, /回答 growth/);
  assert.match(followup, /试售怎么定价/);
  assert.match(followup, /我建议先试售/);
  assert.doesNotMatch(followup, /私聊折扣|内部企划书原文|表内数字|submit_proposal/);
  const next = recordSpeech(t, 'product', { ...reply('定价 29，运营怎么看？'), table }, 'growth');
  assert.equal(nextSpeaker(t), 'product');
  assert.equal(nextSpeaker(next), 'growth');
  const latest = prompt(s, next, 'growth', false, false, inviteRoles(s, next, 'growth'));
  assert.match(latest, /回答 product/);
  assert.match(latest, /定价 29/);
  assert.doesNotMatch(latest, /表内数字|invite_reply/);
  const done = recordSpeech(next, 'growth', reply('建议先按这个价试一天'));
  assert.equal(nextSpeaker(done), undefined);
  const resolved = resolveTurn(s, done);
  assert.equal(resolved.projects.length, s.projects.length + 1);
  assert.equal(resolved.projects.at(-1)?.readme, '内部企划书原文');
  const meeting = resolved.messages.slice(1);
  assert.deepEqual(
    meeting.map((m) => m.role),
    ['owner', ...staff, 'product', 'growth'],
  );
  assert.equal(meeting.filter((m) => m.proposalId !== undefined).length, 1);
  assert.equal(meeting[2]?.proposalId, 3);
  assert.deepEqual(meeting[5]?.table, table);
  assert.equal(meeting[5]?.followupFrom, 'growth');
  assert.equal(meeting[6]?.followupFrom, 'product');
  assert.equal(resolved.log.filter((l) => l.purpose === 'pitch').length, 1);
  assert.equal(resolved.log.filter((l) => l.purpose === 'talk').length, 6);
  assert.deepEqual(resolved.ledger, []);
});
