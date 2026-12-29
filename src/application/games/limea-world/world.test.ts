import { departmentStaff } from '../../../shared/games/limea-world/staffing.ts';
import { mailIntent } from './mail-intent.ts';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { supportedPacks } from '../../../shared/games/limea-world/pack-versions.ts';
import { openPack } from '../../../shared/games/limea-world/pack-format.ts';
import { packWebCatalog } from '../../../shared/games/limea-world/web-directory.ts';
import { createWebLookup, verifiedCatalog } from './web-lookup.ts';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { openDatabase } from '../../../infrastructure/database/open-database.ts';
import type { GameStore, SyncGameStore } from '../../ports/game-store.ts';
import type { GameModelGateway } from '../kernel/model-calls.ts';
import { gameCenterRequestSchema } from '../../../shared/contracts/game-center.ts';
import { postAssets } from '../../../shared/games/limea-world/post-assets.ts';
import '../../../shared/games/limea-world/post-svg.test.ts';
import type {
  ChatProposal,
  ChatRevision,
} from '../../../shared/games/limea-world/chat-proposal.ts';
import {
  monthlyPayroll,
  worldRequestSchema,
  type WorldRequest,
  type WorldView,
  type Command,
} from '../../../shared/games/limea-world/world.ts';
import { withTrustedCreateFields } from '../../../main/settings/game-center-models.ts';
import { createWorldService } from './service.ts';
import { canSubmitProposal, initial, plan, resolveTurn, type Intent } from './rules.ts';
import { decisionTarget } from './proposal-decision.ts';
import { revisionTarget, validateRevision } from './proposal-revision.ts';
import { decisionReply, materials, prompt, responseFor } from './agents.ts';
import { openBusiness } from './economy.ts';

const output = {
  title: '试售',
  note: '一份新方案',
  pick: 0,
  score: 72,
  cost: 6000,
  price: 39,
  channel: 'forum',
} as const;
async function fixture(t: TestContext, request: GameModelGateway['request']) {
  const dir = await mkdtemp(join(tmpdir(), 'limea-world-service-'));
  const db = await openDatabase({
    databasePath: join(dir, 'test.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  const sync = db.store as unknown as SyncGameStore;
  const store = Object.fromEntries(
    (Object.keys(sync) as (keyof SyncGameStore)[])
      .filter((k) => k.includes('Game'))
      .map((k) => [
        k,
        async (...args: unknown[]) => (sync[k] as (...a: unknown[]) => unknown)(...args),
      ]),
  ) as unknown as GameStore;
  let version: WorldView | undefined;
  const make = () =>
    createWorldService({
      store,
      model: { describe: async () => ({ label: 'test', imageInput: false }), request },
      log: assert.fail,
      characters: {
        list: async () => [
          {
            characterId: 'c1',
            name: '卡一',
            revision: 2,
            description: '',
            avatar: null,
            portrait: null,
          },
        ],
      },
      emit: (v) => {
        version = v;
      },
    });
  let svc = make();
  t.after(async () => {
    svc.close();
    db.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  async function run(input: WorldRequest) {
    const res = await svc.request(worldRequestSchema.parse(input));
    if (res.op !== 'match' || res.game !== 'limea-world') throw new Error('not a world');
    return res.view;
  }
  function action(w: WorldView, command: Command, clientActionId: string = randomUUID()) {
    return run({ op: 'act', matchId: w.id, sequence: w.sequence, command, clientActionId });
  }
  return {
    store,
    databasePath: join(dir, 'test.sqlite'),
    run,
    action,
    latest: () => version!,
    async restart() {
      svc.close();
      svc = make();
      await svc.recover();
    },
    async wait(done: (v: WorldView) => boolean) {
      await t.waitFor(() => assert.ok(version && done(version)), { timeout: 5000 });
      return version!;
    },
  };
}
test('旧版一次性销售原型保留原结局，动作重放、过期序号与重开共用真实存档', async (t) => {
  const f = await fixture(t, async () => assert.fail());
  const start = await f.run({ op: 'create-match', company: '海岛', assignments: [] });
  const cmd = { kind: 'approve', project: 1, channel: 'forum' } as const;
  const key = randomUUID();
  let w = await f.action(start, cmd, key);
  assert.equal(w.cash, 91000);
  assert.equal((await f.action(start, cmd, key)).ledger.length, 1);
  await assert.rejects(f.action(start, { kind: 'advance' }), /game-conflict/);
  await assert.rejects(f.action(w, cmd), /game-rule/);
  await f.restart();
  const paused = await f.run({ op: 'get-match', matchId: w.id });
  assert.equal(paused.status, 'paused');
  w = await f.run({ op: 'resume', matchId: w.id });
  for (let i = 2; i <= 30; i++) w = await f.action(w, { kind: 'advance' });
  assert.equal(w.status, 'finished');
  assert.equal(w.projects[0]?.status, 'sold');
  assert.equal(w.cash, 71000 + w.projects[0]!.revenue);
  assert.equal(w.ledger.length, 3);
  assert.equal(w.calls, 0);
  await assert.rejects(f.action(w, { kind: 'advance' }), /game-not-active/);
});
test('提案图文随存档恢复，修订只带目标原文，市场与发布只收到摘要', async (t) => {
  const draft = '## 内测计划\n\n![通勤](images/city.webp)\n\n' + '交付范围。'.repeat(80);
  const revised = '## 试用条件\n\n- **内部验证**第一版';
  const requests: Parameters<GameModelGateway['request']>[0][] = [];
  const f = await fixture(t, async (req) => {
    requests.push(req);
    const readme = [draft, revised][requests.length - 1];
    return { value: readme ? { ...output, cost: 3000, readme } : output };
  });
  const start = await f.run({
    op: 'create-match',
    company: '海岛',
    assignments: [
      { role: 'studio', characterId: 'c1', instruction: '' },
      { role: 'buyer', characterId: 'c1', instruction: '' },
    ],
  });
  await f.action(start, { kind: 'pitch', role: 'studio' });
  const proposed = await f.wait((v) => !v.task && v.projects.length === 3);
  assert.equal(proposed.projects[2]?.readme, draft);
  const request = requests[0]!;
  assert.match(request.prompt, /GitHub Markdown/);
  assert.match(request.prompt, /images\/city\.webp/);
  const proposal = z.fromJSONSchema(request.outputSchema);
  assert.ok(proposal.safeParse({ ...output, readme: draft }).success);
  assert.ok(proposal.safeParse(output).success);
  assert.ok(!proposal.safeParse({ ...output, readme: '图'.repeat(2001) }).success);

  await f.restart();
  const resumed = await f.run({ op: 'resume', matchId: start.id });
  assert.equal(resumed.projects[2]?.readme, draft);
  await f.action(resumed, { kind: 'revise', project: 3, brief: '增加试用条件' });
  const updated = await f.wait((v) => !v.task && v.calls === 2);
  assert.equal(requests[1]!.prompt.match(/内测计划/g)?.length, 1);
  assert.equal(updated.projects[2]?.readme, revised);
  const approved = await f.action(updated, { kind: 'approve', project: 3, channel: 'forum' });
  const progress = await f.action(approved, { kind: 'advance' });
  await f.action(progress, { kind: 'advance' });
  const released = await f.wait((v) => !v.task && v.day === 3);
  assert.equal(released.calls, 3);
  assert.ok(requests.every((r) => r.onReplyPreview === undefined));
  const buyer = requests[2]!;
  assert.match(buyer.prompt, /一份新方案/);
  assert.doesNotMatch(buyer.prompt, /readme|内部验证|内测计划/);
  assert.ok(!z.fromJSONSchema(buyer.outputSchema).safeParse({ ...output, readme: draft }).success);
  assert.equal(released.projects[2]?.readme, revised);
  assert.equal(released.posts.at(-1)?.text, '海岛 发布《试售》。一份新方案');
});
test('本地修改保留图文，旧式模型只给摘要时不混用旧正文或样例正文', () => {
  let s = initial('海岛', [], 40);
  const original = s.projects[0]!.readme;
  assert.ok(original);
  const revision = { kind: 'revise', project: 1, brief: '先做试用版' } as const;
  s = resolveTurn(s, plan(s, revision, 'local', 0));
  assert.equal(s.projects[0]?.readme, original);
  assert.match(s.projects[0]!.description, /先做试用版/);
  const turn = plan(s, revision, 'model', 0);
  turn.answers.product = output;
  s = resolveTurn(s, turn);
  assert.equal(s.projects[0]?.description, output.note);
  assert.equal(s.projects[0]?.readme, undefined);
  const pitch = plan(s, { kind: 'pitch', role: 'product' }, 'model', 0);
  pitch.answers.product = output;
  assert.equal(resolveTurn(s, pitch).projects.at(-1)?.readme, undefined);
});
test('逐日提案与同轮市场、团队对话使用各自的答复格式', () => {
  const s = initial('海岛', [], 25);
  s.day = 3;
  const advance = plan(s, { kind: 'advance' }, 'day', 0);
  const ask = plan(s, { kind: 'ask', role: 'product', text: '进展如何' }, 'talk', 0);
  const answer = { ...output, readme: '## 自动提案' };
  assert.ok(!responseFor(ask, 'product').safeParse(answer).success);
  assert.ok(!responseFor(advance, 'video').safeParse(answer).success);
  advance.answers.product = responseFor(advance, 'product').parse(answer);
  const next = resolveTurn(s, advance);
  assert.equal(next.projects.at(-1)?.readme, answer.readme);
  assert.doesNotMatch(JSON.stringify(materials(next, ask, 'product')), /readme|自动提案/);
});
test('卡片修订与授权模型由宿主确定，失败只重试未完成岗位，支持本地继续', async (t) => {
  const ids: string[] = [];
  const f = await fixture(t, async (req) => {
    assert.equal(req.selection?.offeringId, 'trusted');
    assert.equal(req.character?.revision, 2);
    ids.push(req.prompt);
    if (ids.length === 2) req.onReplyPreview?.('无效答复');
    return { value: ids.length === 2 ? {} : output };
  });
  const trusted = withTrustedCreateFields(
    gameCenterRequestSchema.parse({
      op: 'game',
      game: 'limea-world',
      input: {
        op: 'create-match',
        company: '测试公司',
        assignments: ['assistant', 'product'].map((role) => ({
          role,
          characterId: 'c1',
          instruction: '测试',
        })),
        models: { c1: { profileId: 'p', offeringId: 'forged' } },
      },
    }),
    '老板',
    { c1: { profileId: 'p', offeringId: 'trusted' } },
  );
  if (trusted.op !== 'game' || trusted.game !== 'limea-world') assert.fail();
  const w = await f.run(trusted.input);
  await f.action(w, { kind: 'ask', role: 'meeting', text: '谈谈定价' });
  const failed = await f.wait((v) => !!v.task?.failed);
  assert.equal(failed.messages.length, 0);
  assert.equal(failed.task?.room, 'meeting');
  assert.equal(failed.task?.preview, undefined);
  assert.deepEqual(
    failed.task?.pendingMessages?.map((m) => m.text),
    ['谈谈定价', output.note],
  );
  assert.match(ids[1]!, /一份新方案/);
  await f.action(failed, { kind: 'retry' });
  const finished = await f.wait((v) => !v.task);
  assert.equal(finished.messages.length, 5);
  assert.equal(ids.length, 3);
  assert.equal(ids[1], ids[2]);
  assert.equal(finished.calls, 3);
});
test('私聊首段即时可见，后续显示累计正文，纠正清空，只有正式答复写入历史', async (t) => {
  const active = Promise.withResolvers<Parameters<GameModelGateway['request']>[0]>();
  const done = Promise.withResolvers<{ value: typeof output }>();
  const f = await fixture(t, async (req) => {
    active.resolve(req);
    return done.promise;
  });
  const start = await f.run({
    op: 'create-match',
    company: '海岛',
    assignments: [{ role: 'assistant', characterId: 'c1', instruction: '' }],
  });
  const pending = await f.action(start, { kind: 'ask', role: 'assistant', text: '怎么做' });
  const { onReplyPreview: preview } = await active.promise;
  assert.ok(preview);
  preview('初');
  const first = f.latest().task?.preview;
  assert.equal(first?.text, '初');
  preview('初稿');
  preview('初稿待改');
  const draft = await f.wait((v) => v.task?.preview?.text === '初稿待改');
  assert.ok(draft.task!.preview!.revision > first.revision);
  assert.equal(draft.sequence, pending.sequence);
  assert.deepEqual(draft.task?.pendingMessages, pending.task?.pendingMessages);
  assert.deepEqual(draft.messages, []);

  preview('初稿待改，未完成');
  preview('');
  const reset = f.latest().task?.preview;
  assert.equal(reset?.text, '');
  assert.ok(reset.revision > draft.task!.preview!.revision);
  preview('一份');
  assert.equal(f.latest().task?.preview?.text, '一份');
  done.resolve({ value: output });
  const finished = await f.wait((v) => !v.task);
  assert.equal(finished.sequence, pending.sequence + 1);
  assert.deepEqual(
    finished.messages.map((m) => m.text),
    ['怎么做', output.note],
  );
});
const cashTable = {
  title: '现金分配明细',
  columns: ['项目', '金额'],
  rows: [
    ['工资与房租', '20,000 元'],
    ['可用资金', '80,000 元'],
  ],
};

const submission: ChatProposal = {
  note: '按咱们私下商量的底价做了初稿，等你确认。',
  proposal: {
    author: 'studio',
    title: '随身校色板',
    description: '手机拍摄时对齐色彩，按套收费。',
    readme: '## 内部试销\n\n先找三家工作室试用。\n\n![相机](images/camera.webp)',
    cost: 4600,
    price: 49,
    channel: 'forum',
  },
};

test('聊天提交一次就生成待批企划，重开后审批才扣款，市场只看到公开简介', async (t) => {
  const requests: Parameters<GameModelGateway['request']>[0][] = [];
  const f = await fixture(t, async (req) => {
    requests.push(req);
    return { value: req.submitProposal ? req.submitProposal(submission) : output };
  });
  const start = await f.run({
    op: 'create-match',
    company: '海岛',
    assignments: [
      { role: 'product', characterId: 'c1', instruction: '' },
      { role: 'buyer', characterId: 'c1', instruction: '' },
    ],
  });
  const request = { kind: 'ask', role: 'product', text: '给我写一份校色工具提案' } as const;
  const key = randomUUID();
  await f.action(start, request, key);
  const done = await f.wait((v) => !v.task || v.task.failed);
  assert.equal(done.task, null);
  assert.match(requests[0]!.prompt, /submit_proposal/);
  assert.doesNotMatch(JSON.stringify(requests[0]!.outputSchema), /proposal|readme/);
  assert.equal(done.calls, 1);
  assert.equal(done.cash, start.cash);
  assert.equal(done.ledger.length, 0);
  assert.equal(done.projects.length, 3);
  const { author, status, days, readme, description } = done.projects[2]!;
  assert.equal(author, 'product');
  assert.equal(status, 'idea');
  assert.equal(days, 2);
  assert.equal(readme, submission.proposal.readme);
  assert.equal(description, submission.proposal.description);
  assert.equal(done.messages[1]?.proposalId, 3);
  assert.equal(done.messages[1]?.text, submission.note);
  assert.equal((await f.action(start, request, key)).projects.length, 3);
  await f.restart();
  const resumed = await f.run({ op: 'resume', matchId: done.id });
  assert.deepEqual(resumed.messages, done.messages);
  assert.deepEqual(resumed.projects, done.projects);
  const approved = await f.action(resumed, { kind: 'approve', project: 3, channel: 'forum' });
  assert.equal(approved.cash, start.cash - submission.proposal.cost);
  const next = await f.action(approved, { kind: 'advance' });
  await f.action(next, { kind: 'advance' });
  const sold = await f.wait((v) => !v.task && v.day === 3);
  assert.equal(requests[1]?.submitProposal, undefined);
  assert.match(requests[1]!.prompt, /手机拍摄时对齐色彩/);
  assert.doesNotMatch(requests[1]!.prompt, /submit_proposal|私下商量|内部试销/);
  assert.doesNotMatch(JSON.stringify(sold.posts), /私下商量|内部试销/);
});

test('助理私聊可代内容运营起草，普通答复不能夹带提案，达到待批上限后收起工具', async (t) => {
  const draft = { ...submission, proposal: { ...submission.proposal, author: 'growth' } } as const;
  const requests: Parameters<GameModelGateway['request']>[0][] = [];
  const f = await fixture(t, async (req) => {
    requests.push(req);
    if (requests.length === 1) return { value: { ...output, proposal: draft.proposal } };
    return { value: req.submitProposal ? req.submitProposal(draft) : output };
  });
  const start = await f.run({
    op: 'create-match',
    company: '海岛',
    assignments: [{ role: 'assistant', characterId: 'c1', instruction: '' }],
  });
  const ask = { kind: 'ask', role: 'assistant', text: '代内容运营提交一份新提案' } as const;
  await f.action(start, ask);
  const failed = await f.wait((v) => v.task?.failed === true);
  assert.equal(failed.projects.length, 2);
  await f.action(failed, { kind: 'retry' });
  let done = await f.wait((v) => !v.task);
  assert.equal(done.projects[2]?.author, 'growth');
  assert.equal(done.projects[2]?.price, 0);
  assert.equal(done.messages[1]?.role, 'assistant');
  for (let i = 0; i < 3; i++) done = await f.action(done, { kind: 'pitch', role: 'product' });
  await f.action(done, ask);
  const full = await f.wait((v) => !v.task && v.messages.length === 4);
  assert.equal(full.projects.length, 6);
  assert.equal(requests[2]?.submitProposal, undefined);
  assert.doesNotMatch(requests[2]!.prompt, /submit_proposal|内部试销/);
  assert.equal(full.messages.at(-1)?.proposalId, undefined);
});

test('会议中的提案随整轮落盘，取消撤销暂存，重开后只重试未发言的成员', async (t) => {
  const requests: Parameters<GameModelGateway['request']>[0][] = [];
  const f = await fixture(t, async (req) => {
    requests.push(req);
    if (requests.length === 2 || requests.length === 4) throw new Error('disconnected');
    return { value: req.submitProposal ? req.submitProposal(submission) : output };
  });
  const start = await f.run({
    op: 'create-match',
    company: '海岛',
    assignments: [
      { role: 'studio', characterId: 'c1', instruction: '' },
      { role: 'growth', characterId: 'c1', instruction: '' },
    ],
  });
  const ask = { kind: 'ask', role: 'meeting', text: '请制作主管交一份校色工具提案' } as const;
  await f.action(start, ask);
  const pending = await f.wait((v) => v.task?.failed === true);
  assert.equal(pending.projects.length, 2);
  assert.equal(pending.messages.length, 0);
  assert.equal(pending.task?.pendingMessages?.at(-1)?.text, submission.note);
  assert.doesNotMatch(JSON.stringify(pending.task), /proposalId|内部试销/);
  const cancelled = await f.action(pending, { kind: 'cancel' });
  assert.deepEqual(cancelled.projects, start.projects);
  assert.deepEqual(cancelled.messages, start.messages);
  await f.action(cancelled, ask);
  await f.wait((v) => v.task?.failed === true && requests.length === 4);
  await f.restart();
  const resumed = await f.run({ op: 'resume', matchId: start.id });
  await f.action(resumed, { kind: 'retry' });
  const done = await f.wait((v) => !v.task && v.messages.length === 5);
  assert.deepEqual(
    requests.map((r) => !!r.submitProposal),
    [true, false, true, false, false],
  );
  assert.doesNotMatch(requests[4]!.prompt, /内部试销|submit_proposal/);
  assert.equal(done.projects.length, 3);
  assert.equal(done.projects[2]?.readme, submission.proposal.readme);
  assert.deepEqual(
    done.messages.filter((m) => m.proposalId).map((m) => m.role),
    ['studio'],
  );
});

test('本地模拟只响应本轮明确的征集，单轮只交一份，遵守月度项目上限', () => {
  let state = initial('海岛', [], 123);
  function ask(text: string) {
    const turn = plan(state, { kind: 'ask', role: 'meeting', text }, randomUUID(), 0);
    state = resolveTurn(state, turn);
  }
  for (const text of [
    '帮我盘点一下待批提案',
    '不用写新方案',
    '给我看看提案',
    '你上次写的提案怎么样了？',
    '我没让你写提案',
    '给我一份提案列表',
    '别再写提案了',
    '请修改已有提案',
    '> 老板 · 帮我写一份新提案\n\n先讨论一下',
    '他说「帮我写一份提案」',
  ])
    ask(text);
  assert.equal(state.projects.length, 2);
  ask('请内容运营写一份短视频提案');
  assert.equal(state.projects.length, 3);
  assert.equal(state.messages.at(-1)?.proposalId, 3);
  assert.equal(state.projects[2]?.author, 'growth');
  assert.equal(state.cash, 100000);
  ask('请制作主管写一个视频剪辑工具提案');
  assert.equal(state.projects[3]?.author, 'studio');
  ask('帮我写一份图像识别提案，预算 5000 元');
  assert.equal(state.projects[4]?.author, 'product');
  ask('Draft a new proposal for me');
  assert.equal(state.projects[5]?.status, 'idea');
  ask('帮我写一份新提案');
  assert.equal(state.projects.length, 6);
  assert.match(state.messages.at(-3)!.text, /已有 6 份/);
  state.projects = Array.from({ length: 60 }, (_, i) => ({
    ...state.projects[0]!,
    id: i + 1,
    status: 'sold',
  }));
  const turn = plan(
    state,
    { kind: 'ask', role: 'product', text: '帮我写一份提案' },
    randomUUID(),
    0,
  );
  assert.equal(canSubmitProposal(state, turn, 'product'), false);
  assert.equal(resolveTurn(state, turn).projects.length, 60);
});

test('上月已满 60 份的旧档可在新月提交并批准第 61 号，工具仍须匹配指定编号', () => {
  const state = openBusiness(initial('海岛', [], 123));
  state.projects = Array.from({ length: 60 }, (_, i) => {
    const p = { ...state.projects[0]!, id: i + 1, status: 'rejected' as const };
    delete p.proposedDay;
    return p;
  });
  const pitch = { kind: 'pitch', role: 'product' } as const;
  assert.throws(() => plan(state, pitch, 'prior', 0), /game-rule/);
  state.day = 31;
  const next = resolveTurn(state, plan(state, pitch, 'new', 0));
  assert.equal(next.projects.at(-1)!.proposedDay, 31);
  const turn = plan(next, { kind: 'ask', role: 'product', text: '批准 #61' }, 'approval', 0);
  const confirm = (projectId: number) =>
    decisionReply(next, turn, 'product', 'approve', { projectId, note: '按原计划开工。' });
  assert.throws(() => confirm(60), /game-decision-unavailable/);
  const { reply, approval } = confirm(61);
  turn.answers.product = { ...reply, approval };
  const approved = resolveTurn(next, turn);
  assert.equal(approved.projects.at(-1)!.status, 'active');
  assert.equal(approved.cash, next.cash - next.projects.at(-1)!.cost);
});

test('私聊只调整原卡片的预算和工期，修订回执独立存档，审批按最新金额扣款', async (t) => {
  const calls: Parameters<GameModelGateway['request']>[0][] = [];
  const f = await fixture(t, async (req) => {
    calls.push(req);
    if (calls.length === 1)
      return {
        value: req.submitProposal!({
          ...submission,
          proposal: { ...submission.proposal, cost: 9000 },
        }),
      };
    if (calls.length === 2)
      return {
        value: req.reviseProposal!({
          projectId: 3,
          note: '分两轮试销，细节留在团队。',
          changes: { cost: 4800 },
        }),
      };
    return { value: output };
  });
  const w = await f.run({
    op: 'create-match',
    company: '海岛',
    assignments: [{ role: 'studio', characterId: 'c1', instruction: '' }],
  });
  await f.action(w, { kind: 'ask', role: 'studio', text: '写个校色工具提案' });
  const before = await f.wait((v) => !v.task && v.projects.length === 3);
  const cmd = { kind: 'ask', role: 'studio', text: '这个提案预算有点高，帮我改一下' } as const;
  const key = randomUUID();
  await f.action(before, cmd, key);
  const after = await f.wait((v) => !v.task && v.messages.length === 4);
  assert.equal(calls[1]!.submitProposal, undefined);
  assert.match(calls[1]!.prompt, /revise_proposal/);
  assert.match(calls[1]!.prompt, /内部试销/);
  assert.doesNotMatch(calls[1]!.prompt, /submit_proposal/);
  assert.equal(after.calls, 2);
  assert.equal(after.cash, before.cash);
  assert.deepEqual(after.ledger, []);
  assert.deepEqual(
    after.projects,
    before.projects.map((p) => (p.id === 3 ? { ...p, cost: 4800, days: 2 } : p)),
  );
  assert.deepEqual(
    after.messages.filter((m) => m.proposalId).map((m) => m.proposalId),
    [3, 3],
  );
  assert.deepEqual(after.messages[3]?.proposalRevision, { previousCost: 9000, cost: 4800 });
  assert.equal(after.log.filter((x) => x.purpose === 'revise').length, 1);
  assert.equal((await f.action(before, cmd, key)).messages.length, 4);
  await f.restart();
  const loaded = await f.run({ op: 'resume', matchId: w.id });
  assert.deepEqual(loaded.messages, after.messages);
  assert.deepEqual(loaded.projects, after.projects);
  const active = await f.action(loaded, { kind: 'approve', project: 3, channel: 'forum' });
  assert.equal(active.cash, before.cash - 4800);
  await f.action(active, cmd);
  const blocked = await f.wait((v) => !v.task && v.messages.length === 6);
  assert.deepEqual(blocked.projects, active.projects);
  assert.equal(calls[2]?.reviseProposal, undefined);
  assert.equal(calls[2]?.submitProposal, undefined);
  assert.doesNotMatch(calls[2]!.prompt, /内部试销/);
});

test('会议修订在整轮完成后生效，取消、暂停恢复和重试不会重复修改或外传原文', async (t) => {
  const requests: Parameters<GameModelGateway['request']>[0][] = [];
  const f = await fixture(t, async (req) => {
    requests.push(req);
    if (requests.length === 2 || requests.length === 4) throw new Error('offline');
    if (req.reviseProposal)
      return {
        value: req.reviseProposal({
          projectId: 1,
          note: '重新整理了交付范围。',
          changes: {
            title: '小班合影',
            readme: '## 新的内部范围',
            description: '提供班级合影试用。',
            price: 25,
            channel: 'video',
          },
        }),
      };
    return { value: output };
  });
  const start = await f.run({
    op: 'create-match',
    company: '海岛',
    assignments: [
      { role: 'product', characterId: 'c1', instruction: '' },
      { role: 'growth', characterId: 'c1', instruction: '' },
    ],
  });
  const ask = {
    kind: 'ask',
    role: 'meeting',
    text: '请修订《咔嚓合影》的标题、正文、简介、价格和渠道',
  } as const;
  await f.action(start, ask);
  const failed = await f.wait((v) => v.task?.failed === true);
  assert.deepEqual(failed.projects, start.projects);
  assert.doesNotMatch(JSON.stringify(failed.task), /新的内部范围|proposalRevision/);
  const cancelled = await f.action(failed, { kind: 'cancel' });
  assert.deepEqual(cancelled.projects, start.projects);
  assert.equal(cancelled.messages.length, 0);
  await f.action(cancelled, ask);
  await f.wait((v) => v.task?.failed === true && requests.length === 4);
  await f.restart();
  const resumed = await f.run({ op: 'resume', matchId: start.id });
  await f.action(resumed, { kind: 'retry' });
  const done = await f.wait((v) => !v.task && v.messages.length === 5);
  assert.deepEqual(
    requests.map((r) => !!r.reviseProposal),
    [true, false, true, false, false],
  );
  assert.ok(requests.every((r) => !r.submitProposal));
  assert.match(requests[0]!.prompt, /班长/);
  assert.doesNotMatch(requests[4]!.prompt, /班长|新的内部范围/);
  assert.deepEqual(done.projects, [
    {
      ...start.projects[0],
      title: '小班合影',
      readme: '## 新的内部范围',
      description: '提供班级合影试用。',
      price: 25,
      channel: 'video',
    },
    start.projects[1],
  ]);
  assert.equal(done.messages.filter((m) => m.proposalRevision).length, 1);
  assert.equal(done.messages[2]?.proposalId, 1);
});

test('明确引用旧卡优先于最近的提案，助理可代改，满额、错号、跨岗、已驳回与否定请求均受约束', () => {
  let s = initial('海岛', [], 123);
  for (let i = 0; i < 4; i++) {
    s = resolveTurn(
      s,
      plan(s, { kind: 'ask', role: 'product', text: '帮我写一份新提案' }, randomUUID(), 0),
    );
  }
  assert.equal(s.projects.length, 6);
  const ask = (text: string, role: 'assistant' | 'product' | 'meeting' | 'growth' = 'product') =>
    plan(s, { kind: 'ask', role, text }, randomUUID(), 0);
  const quote = '> 产品策划 · 提案 #3《旧名字》\n\n';
  const change = ask(quote + '请把预算改到 5,000 元');
  assert.equal(revisionTarget(s, change, 'product')?.id, 3);
  assert.equal(revisionTarget(s, ask('把3号的预算改到5000元'), 'product')?.id, 3);
  assert.equal(canSubmitProposal(s, change, 'product'), false);
  assert.equal(revisionTarget(s, ask('把 #3 的预算改为 4800 元', 'assistant'), 'assistant')?.id, 3);
  assert.equal(
    revisionTarget(s, ask('请将 3 号提案预算降到 4800 元', 'growth'), 'growth'),
    undefined,
  );
  assert.equal(revisionTarget(s, ask('这个提案预算有点高，帮我改一下'), 'product')?.id, 6);
  assert.equal(
    revisionTarget(s, ask('把这个提案预算降到 5000 元', 'meeting'), 'product'),
    undefined,
  );
  for (const text of [
    quote + '先别改，看看就好',
    '别把预算降到 5000 元',
    '把这个提案预算降到5000元可行吗？',
    quote + '这份企划能改吗？',
    '> 产品策划 · 预算改到5000元\n\n只讨论',
    '把 #3 和 #4 的预算降低',
    '把《不存在》的预算改成 4000 元',
    '请修改 #55 的预算',
    '把三号提案的预算改到5000元',
    '把 55 号的预算改到5000元',
    '请降低公司成本',
    '如果预算降到5000元，会影响工期吗？',
    '之前为什么把预算改到 5000 元？',
    '如何降低公司成本？',
  ]) {
    const turn = ask(text);
    assert.equal(revisionTarget(s, turn, 'product'), undefined, text);
    assert.deepEqual(resolveTurn(s, turn).projects, s.projects, text);
  }
  const edited = resolveTurn(s, change);
  assert.equal(edited.projects[2]?.cost, 5000);
  assert.equal(edited.projects[2]?.days, 2);
  assert.equal(edited.projects[5]?.cost, 9000);
  assert.equal(edited.projects[2]?.description, s.projects[2]?.description);
  assert.deepEqual(resolveTurn(s, ask('请压缩提案的篇幅')).projects, s.projects);
  assert.deepEqual(resolveTurn(s, ask('请降低这个提案的风险')).projects, s.projects);
  s = edited;
  s = resolveTurn(s, ask('这个提案预算有点高，帮我调低一些'));
  assert.equal(s.projects[2]?.cost, 4000);
  s = resolveTurn(s, ask('预算再减少 1000 元'));
  assert.equal(s.projects[2]?.cost, 3000);
  s = resolveTurn(s, plan(s, { kind: 'reject', project: 3 }, 'reject', 0));
  assert.deepEqual(resolveTurn(s, ask('这个提案预算改到 4500 元')).projects, s.projects);
});

test('助理不能改错目标，工具调用失败后本地继续也不猜测预算', async (t) => {
  const calls: Parameters<GameModelGateway['request']>[0][] = [];
  const f = await fixture(t, async (req) => {
    calls.push(req);
    return {
      value: req.reviseProposal!({
        note: '建议减少不必要的支出。',
        projectId: calls.length === 1 ? 2 : 1,
        changes: { cost: 5000 },
      }),
    };
  });
  const start = await f.run({
    op: 'create-match',
    company: '海岛',
    assignments: [{ role: 'assistant', characterId: 'c1', instruction: '' }],
  });
  const cmd = { kind: 'ask', role: 'assistant', text: '把 #1 的预算降到 5000 元' } as const;
  await f.action(start, cmd);
  const failed = await f.wait((v) => v.task?.failed === true);
  assert.equal(calls[0]?.submitProposal, undefined);
  assert.ok(calls[0]?.reviseProposal);
  const done = await f.action(failed, { kind: 'local' });
  assert.deepEqual(done.projects, start.projects);
  assert.equal(done.messages.at(-1)?.proposalId, undefined);
  assert.match(done.messages.at(-1)!.text, /保持不变/);
  await f.action(done, cmd);
  const edited = await f.wait((v) => !v.task && v.messages.length === 4);
  assert.deepEqual(edited.projects, [
    { ...start.projects[0], cost: 5000, days: 2 },
    start.projects[1],
  ]);
  assert.equal(edited.messages.at(-1)?.role, 'assistant');
  assert.equal(edited.messages.at(-1)?.proposalId, 1);
});

test('提案工具拒绝目标不符、越界、空改、身份与状态注入，不能由普通回复伪造', () => {
  const s = initial('海岛', [], 21);
  const turn = plan(s, { kind: 'ask', role: 'product', text: '调整预算' }, 'ask', 0);
  const input = { note: '改好了', projectId: 1, changes: { cost: 3500 } };
  assert.equal(
    responseFor(turn, 'product').safeParse({ ...output, revision: input }).success,
    false,
  );
  for (const changes of [
    {},
    { cost: 9000 },
    { cost: 200 },
    { price: 0 },
    { readme: '' },
    { author: 'growth' },
    { status: 'sold' },
    { cost: 5000, days: 1 },
  ])
    assert.throws(() => validateRevision(s.projects[0]!, { ...input, changes } as ChatRevision));
  assert.throws(() => validateRevision(s.projects[1]!, input));
  assert.throws(() =>
    validateRevision(s.projects[1]!, { ...input, projectId: 2, changes: { price: 40 } }),
  );
});

test('批准只接受老板本轮的明确指令，不能由引文、条件、反问或同名提案触发', () => {
  const state = initial('海岛', [], 123);
  const ask = (text: string) =>
    plan(state, { kind: 'ask', role: 'product', text }, randomUUID(), 0);
  const approve = '这个方案可以，就按这个来吧';
  // 产品策划恰好只有一个待办也不能推断批准。
  const missing = resolveTurn(state, ask(approve));
  assert.match(missing.messages.at(-1)!.text, /引用/);
  assert.equal(missing.cash, state.cash);
  state.messages.push({
    room: 'product',
    role: 'product',
    day: 1,
    text: '请看提案。',
    proposalId: 1,
  });
  state.projects[1]!.title = '就按这个来吧';
  for (const text of [
    approve,
    '这个可以，就这么做吧',
    '可以，开工吧',
    '批准立项',
    '请批准这份提案',
    '就按这个来吧',
    'Approve this proposal',
  ]) {
    const turn = ask(text);
    const target = decisionTarget(state, turn, 'product');
    assert.equal(target?.kind, 'approve', text);
    assert.equal(target?.project.id, 1, text);
    assert.equal(canSubmitProposal(state, turn, 'product'), false);
    assert.equal(revisionTarget(state, turn, 'product'), undefined);
    const active = resolveTurn(state, turn);
    assert.equal(active.projects[0]?.status, 'active');
    assert.equal(active.cash, state.cash - 9000);
    assert.deepEqual(active.messages.at(-1)?.proposalApproval, { cost: 9000, due: 4 });
  }
  for (const text of [
    '这个方案可以',
    '不错',
    '你觉得应该批准吗？',
    '批准 #1？',
    '这个方案可以，就按这个来吧？',
    '先别立项',
    '如果预算再降一点就开工',
    '有人说就按这个来吧',
    '“批准 #1”',
    '> 老板 · 就按这个来吧\n\n说说风险',
    '> 负责人 · 之前讨论过\n\n批准',
    '批准 #1 和 #2',
    '批准《找不到》',
    '批准 #50',
    '预算改到5000元再立项',
  ]) {
    const turn = ask(text);
    assert.equal(decisionTarget(state, turn, 'product'), undefined, text);
    const next = resolveTurn(state, turn);
    assert.deepEqual(next.ledger, [], text);
    assert.equal(next.projects[0]?.status, 'idea', text);
  }
  for (const [title, text] of [
    ['不', '不批准'],
    ['不要', '不要批准'],
    ['吗', '批准吗'],
  ] as const) {
    state.projects[0]!.title = title;
    assert.equal(decisionTarget(state, ask(text), 'product'), undefined);
    assert.equal(resolveTurn(state, ask(text)).cash, state.cash);
  }
});

test('批准原卡沿用最新修订，引用、会话和负责人有边界，冲突或失效不转批其它项目', () => {
  const state = initial('海岛', [], 123);
  const ask = (text: string, role: 'assistant' | 'product' | 'meeting' | 'growth' = 'assistant') =>
    plan(state, { kind: 'ask', role, text }, randomUUID(), 0);
  const quote = '> 助理 · 提案 #1《咔嚓合影》\n\n';
  state.messages.push(
    { room: 'assistant', role: 'assistant', day: 1, text: '第一份。', proposalId: 1 },
    { room: 'assistant', role: 'assistant', day: 1, text: '第二份。', proposalId: 2 },
  );
  assert.equal(decisionTarget(state, ask('就按这个来吧', 'meeting'), 'product'), undefined);
  const target = decisionTarget(state, ask('就按这个来吧'), 'assistant');
  assert.equal(target?.kind, 'approve');
  assert.equal(target?.project.id, 2);
  assert.equal(decisionTarget(state, ask('批准 #1', 'growth'), 'growth'), undefined);
  assert.equal(decisionTarget(state, ask(quote + '批准 #2'), 'assistant'), undefined);
  const revised = resolveTurn(state, ask(quote + '把预算改到 5000 元'));
  const approved = resolveTurn(revised, ask('就按这个来吧'));
  assert.deepEqual(approved.projects, [
    { ...state.projects[0], cost: 5000, days: 2, due: 3, status: 'active' },
    state.projects[1],
  ]);
  assert.equal(approved.cash, state.cash - 5000);
  assert.deepEqual(resolveTurn(approved, ask('就按这个来吧')).ledger, approved.ledger);
  const rejected = resolveTurn(state, plan(state, { kind: 'reject', project: 1 }, 'reject', 0));
  assert.deepEqual(resolveTurn(rejected, ask(quote + '就按这个来吧')).projects, rejected.projects);
});

test('驳回需要本轮明确决定，意见、改价、疑问、暂缓和引用他人的话不能触发', () => {
  const state = initial('海岛', [], 123);
  const ask = (text: string) =>
    plan(state, { kind: 'ask', role: 'product', text }, randomUUID(), 0);
  const reject = '这个方案不行，咱们不做了';
  const missing = resolveTurn(state, ask(reject));
  assert.match(missing.messages.at(-1)!.text, /引用/);
  assert.deepEqual(missing.projects, state.projects);
  state.messages.push({ room: 'product', role: 'product', day: 1, text: '请看。', proposalId: 1 });
  for (const text of [
    reject,
    '这份提案驳回吧',
    '请把这个方案驳回',
    '这个项目我们不做了',
    '驳回《咔嚓合影》',
    '否决 1 号',
    'Reject this proposal',
  ]) {
    const turn = ask(text);
    const target = decisionTarget(state, turn, 'product');
    assert.equal(target?.kind, 'reject', text);
    assert.equal(target?.project.id, 1, text);
    assert.equal(canSubmitProposal(state, turn, 'product'), false);
    assert.equal(revisionTarget(state, turn, 'product'), undefined);
    const done = resolveTurn(state, turn);
    assert.deepEqual(done.projects, [
      { ...state.projects[0], status: 'rejected' },
      state.projects[1],
    ]);
    assert.equal(done.messages.at(-1)?.proposalRejection, true);
  }
  for (const text of [
    '这个方案不行',
    '这个预算不行，改到 5000 元',
    '先不做了',
    '暂时不做了',
    '不要驳回',
    '不批准',
    '如果不行就驳回',
    '这个不做了吗',
    '驳回 #1？',
    '有人说不做了',
    '> 老板 · 驳回 #1\n\n聊一下',
    '> 负责人 · 讨论过了\n\n驳回吧',
    '驳回 #1 和 #2',
    '驳回《不存在》',
    '驳回 #50',
  ]) {
    const turn = ask(text);
    assert.equal(decisionTarget(state, turn, 'product'), undefined, text);
    const done = resolveTurn(state, turn);
    assert.equal(done.projects[0]?.status, 'idea', text);
    assert.equal(done.messages.at(-1)?.proposalRejection, undefined, text);
  }
});

test('驳回只处理目标原卡，不受现金、交期或档期限制，不影响其他提案或已立项项目', () => {
  const base = initial('海岛', [], 123);
  const state = resolveTurn(base, plan(base, { kind: 'pitch', role: 'product' }, 'pitch', 0));
  state.projects[2]!.status = 'active';
  state.day = 30;
  state.cash = 0;
  state.messages.push(
    { room: 'assistant', role: 'assistant', day: 1, text: '第一份。', proposalId: 1 },
    { room: 'assistant', role: 'assistant', day: 1, text: '第二份。', proposalId: 2 },
  );
  const ask = (text: string, role: 'assistant' | 'meeting' | 'growth' = 'assistant') =>
    plan(state, { kind: 'ask', role, text }, randomUUID(), 0);
  const quote = '> 助理 · 提案 #1《咔嚓合影》\n\n';
  for (const turn of [
    ask('不做了', 'meeting'),
    ask('驳回 #1', 'growth'),
    ask(quote + '驳回 #2'),
    ask('驳回 #3'),
  ]) {
    assert.deepEqual(resolveTurn(state, turn).projects, state.projects);
  }
  const manual = resolveTurn(state, plan(state, { kind: 'reject', project: 1 }, 'manual', 0));
  const done = resolveTurn(state, ask(quote + '咱们不做了'));
  assert.deepEqual(done.projects, manual.projects);
  assert.equal(done.messages.at(-1)?.proposalId, 1);
  assert.equal(done.day, state.day);
  assert.equal(done.cash, state.cash);
  assert.deepEqual(done.ledger, state.ledger);
  const repeat = resolveTurn(done, ask('驳回吧'));
  assert.deepEqual(repeat.projects, done.projects);
  assert.match(repeat.messages.at(-1)!.text, /已驳回/);
  assert.equal(repeat.messages.at(-1)?.proposalRejection, undefined);
});

test('聊天批准与手动批准共用现金、交期和档期限制，混合会议未调用工具不代扣', () => {
  const base = initial('海岛', [], 123);
  const busy = resolveTurn(base, plan(base, { kind: 'pitch', role: 'product' }, 'pitch', 0));
  busy.projects[2]!.status = 'active';
  for (const state of [{ ...base, cash: 8999 }, { ...base, day: 28 }, busy]) {
    const turn = plan(state, { kind: 'ask', role: 'product', text: '批准 #1' }, 'ask', 0);
    assert.equal(decisionTarget(state, turn, 'product'), undefined);
    assert.throws(
      () => plan(state, { kind: 'approve', project: 1, channel: 'forum' }, 'manual', 0),
      /game-rule/,
    );
    const done = resolveTurn(state, turn);
    assert.deepEqual(done.projects, state.projects);
    assert.deepEqual(done.ledger, []);
    assert.match(done.messages.at(-1)!.text, /现金不足|时间不够|其他项目/);
  }
  const meeting = plan(base, { kind: 'ask', role: 'meeting', text: '批准 #1' }, 'meeting', 0);
  meeting.actors = ['growth'];
  meeting.failed = true;
  assert.deepEqual(resolveTurn(base, meeting).ledger, []);
});

for (const [verb, tool, other] of [
  ['批准', 'approveProposal', 'rejectProposal'],
  ['驳回', 'rejectProposal', 'approveProposal'],
] as const) {
  const approve = verb === '批准';
  test(`私聊${verb}刚提交的方案，重放、重开和再次操作都只生效一次`, async (t) => {
    const requests: Parameters<GameModelGateway['request']>[0][] = [];
    const note = approve ? '校色板按原计划开工。' : '这版校色板不做了。';
    const f = await fixture(t, async (req) => {
      requests.push(req);
      if (requests.length === 1) return { value: req.submitProposal!(submission) };
      return { value: req[tool]?.({ projectId: 3, note }) ?? output };
    });
    const start = await f.run({
      op: 'create-match',
      company: '海岛',
      assignments: [{ role: 'studio', characterId: 'c1', instruction: '' }],
    });
    await f.action(start, { kind: 'ask', role: 'studio', text: '写一份校色工具提案' });
    const before = await f.wait((v) => !v.task && v.projects.length === 3);
    const text = approve ? '这个方案可以，就按这个来吧' : '这个方案不行，咱们不做了';
    const ask = { kind: 'ask', role: 'studio', text } as const;
    const key = randomUUID();
    await f.action(before, ask, key);
    const done = await f.wait((v) => !v.task && v.messages.length === 4);
    assert.equal(requests[0]?.[tool], undefined);
    assert.match(requests[1]!.prompt, approve ? /approve_proposal/ : /reject_proposal/);
    assert.equal(requests[1]?.[other], undefined);
    assert.equal(requests[1]?.beginTableReply, undefined);
    assert.equal(requests[1]?.submitProposal, undefined);
    assert.equal(requests[1]?.reviseProposal, undefined);
    assert.equal(done.calls, 2);
    assert.equal(done.day, start.day);
    assert.deepEqual(done.projects, [
      ...start.projects,
      { ...before.projects[2], status: approve ? 'active' : 'rejected', due: approve ? 3 : 0 },
    ]);
    assert.equal(done.cash, approve ? start.cash - 4600 : start.cash);
    assert.deepEqual(
      done.ledger,
      approve ? [{ day: 1, label: submission.proposal.title, amount: -4600 }] : [],
    );
    assert.equal(done.messages.at(-1)?.text, note);
    assert.equal(done.messages.at(-1)?.proposalId, 3);
    assert.deepEqual(
      done.messages.at(-1)?.proposalApproval,
      approve ? { cost: 4600, due: 3 } : undefined,
    );
    assert.equal(done.messages.at(-1)?.proposalRejection, approve ? undefined : true);
    const replay = await f.action(before, ask, key);
    assert.deepEqual(replay.ledger, done.ledger);
    assert.deepEqual(replay.messages, done.messages);
    await f.restart();
    const resumed = await f.run({ op: 'resume', matchId: done.id });
    assert.deepEqual(resumed.messages, done.messages);
    assert.deepEqual(resumed.projects, done.projects);
    await assert.rejects(
      f.action(resumed, { kind: 'approve', project: 3, channel: 'video' }),
      /game-rule/,
    );
    await f.action(resumed, ask);
    const repeated = await f.wait((v) => !v.task && v.messages.length === 6);
    assert.equal(requests[2]?.[tool], undefined);
    assert.deepEqual(repeated.projects, done.projects);
    assert.deepEqual(repeated.ledger, done.ledger);
    assert.equal(repeated.cash, done.cash);
    assert.equal(repeated.messages.at(-1)?.proposalApproval, undefined);
    assert.equal(repeated.messages.at(-1)?.proposalRejection, undefined);
  });

  test(`${verb}工具拒绝错号、空回复和额外字段，失败后本地继续或只口头确认都不改变提案`, async (t) => {
    const invalid = [
      { projectId: 2, note: verb + '另一份。' },
      { projectId: 1, note: '  ' },
      { projectId: 1, note: '顺便调整预算。', cost: 1000 },
    ];
    const requests: Parameters<GameModelGateway['request']>[0][] = [];
    const f = await fixture(t, async (req) => {
      requests.push(req);
      const input = invalid[requests.length - 1];
      return { value: input ? req[tool]!(input) : { ...output, note: '已经' + verb + '。' } };
    });
    const start = await f.run({
      op: 'create-match',
      company: '海岛',
      assignments: [{ role: 'assistant', characterId: 'c1', instruction: '' }],
    });
    let w = start;
    const ask = { kind: 'ask', role: 'assistant', text: verb + ' #1' } as const;
    for (let i = 0; i < invalid.length; i++) {
      await f.action(w, ask);
      const failed = await f.wait((v) => v.task?.failed === true && requests.length === i + 1);
      w = await f.action(failed, { kind: 'local' });
      assert.deepEqual(w.projects, start.projects);
      assert.deepEqual(w.ledger, []);
    }
    await f.action(w, ask);
    const done = await f.wait((v) => !v.task && v.messages.length > w.messages.length);
    assert.ok(requests.every((req) => req[tool] && !req[other]));
    assert.deepEqual(done.projects, start.projects);
    assert.equal(done.cash, start.cash);
    assert.deepEqual(done.ledger, []);
    assert.ok(done.messages.every((m) => !m.proposalApproval && !m.proposalRejection));
  });

  test(`会议${verb}等整轮完成才生效，取消丢弃暂存，重开后只重试未完成成员`, async (t) => {
    const requests: Parameters<GameModelGateway['request']>[0][] = [];
    const f = await fixture(t, async (req) => {
      requests.push(req);
      if (requests.length === 2 || requests.length === 4) throw new Error('offline');
      return { value: req[tool]?.({ projectId: 1, note: '按决定处理合影提案。' }) ?? output };
    });
    const start = await f.run({
      op: 'create-match',
      company: '海岛',
      assignments: [
        { role: 'product', characterId: 'c1', instruction: '' },
        { role: 'growth', characterId: 'c1', instruction: '' },
      ],
    });
    const ask = { kind: 'ask', role: 'meeting', text: verb + '《咔嚓合影》' } as const;
    await f.action(start, ask);
    const failed = await f.wait((v) => v.task?.failed === true);
    assert.deepEqual(failed.projects, start.projects);
    assert.equal(failed.cash, start.cash);
    assert.deepEqual(failed.ledger, []);
    assert.ok(
      failed.task?.pendingMessages?.every((m) => !m.proposalApproval && !m.proposalRejection),
    );
    const cancelled = await f.action(failed, { kind: 'cancel' });
    assert.deepEqual(cancelled.projects, start.projects);
    assert.deepEqual(cancelled.messages, []);
    assert.deepEqual(cancelled.ledger, []);
    await f.action(cancelled, ask);
    await f.wait((v) => v.task?.failed === true && requests.length === 4);
    await f.restart();
    const resumed = await f.run({ op: 'resume', matchId: start.id });
    assert.equal(resumed.cash, start.cash);
    assert.deepEqual(resumed.projects, start.projects);
    await f.action(resumed, { kind: 'retry' });
    const done = await f.wait((v) => !v.task && v.messages.length === 5);
    assert.deepEqual(
      requests.map((r) => !!r[tool]),
      [true, false, true, false, false],
    );
    assert.ok(requests.every((r) => !r.submitProposal && !r.reviseProposal && !r[other]));
    assert.equal(done.cash, approve ? start.cash - 9000 : start.cash);
    assert.deepEqual(done.ledger, approve ? [{ day: 1, label: '咔嚓合影', amount: -9000 }] : []);
    assert.deepEqual(done.projects, [
      { ...start.projects[0], status: approve ? 'active' : 'rejected', due: approve ? 4 : 0 },
      start.projects[1],
    ]);
    const receipts = done.messages.filter((m) => m.proposalApproval || m.proposalRejection);
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0]?.role, 'product');
    assert.equal(receipts[0]?.proposalId, 1);
    assert.deepEqual(receipts[0]?.proposalApproval, approve ? { cost: 9000, due: 4 } : undefined);
    assert.equal(receipts[0]?.proposalRejection, approve ? undefined : true);
  });
}

const noteIssue = { kind: 'ask', role: 'growth', text: '在小红薯发布笔记：鲸的海边日记' } as const;
const beachNote = {
  channel: 'notes',
  title: '鲸的海边日记',
  text: '正文',
  assetId: 'deepseek',
} as const;
const forumIssue = { kind: 'ask', role: 'meeting', text: '在贴吧发帖：今天聊聊海边' } as const;
const beachThread = {
  channel: 'forum',
  title: '今天聊聊海边',
  text: '你们去过哪些海滩？',
} as const;

test('本地投稿在五站复用本轮选图，冲突先澄清，普通聊天和草稿不发布', () => {
  const state = initial('海岛', [], 123);
  const attachmentId = randomUUID();
  const ask = (text: string) =>
    resolveTurn(state, plan(state, { ...noteIssue, text, attachmentId }, randomUUID(), 0));
  for (const [instruction, channel] of [
    ['在小红薯发布笔记', 'notes'],
    ['在抖映发视频', 'shorts'],
    ['在B站投稿', 'video'],
    ['在知呼提问', 'question'],
    ['在论坛发帖', 'forum'],
  ]) {
    const done = ask(instruction + '：夏日');
    assert.deepEqual(done.posts.at(-1), {
      day: state.day,
      author: 'growth',
      channel,
      title: '夏日',
      text: '夏日',
      libraryId: attachmentId,
    });
    assert.equal(done.messages.at(-1)?.postIndex, state.posts.length);
    assert.ok(!JSON.stringify(done.messages).includes(attachmentId));
  }
  for (const text of [
    '在贴吧发帖：夏日，纯文字',
    '在B站投稿：夏日，配SVG海报',
    '用 gpt 配图，在贴吧发帖：夏日',
  ]) {
    const done = ask(text);
    assert.deepEqual(done.posts, state.posts);
    assert.match(done.messages.at(-1)!.text, /取消选图/);
  }
  for (const text of ['今天怎么样？', '在贴吧发帖：夏日，先给我看', '> 在贴吧发帖：夏日\n先不发']) {
    assert.deepEqual(ask(text).posts, state.posts);
  }
});

test('私聊拒绝无图冒用、换图或忽略附件，只有合法本轮选图可落入动态', async (t) => {
  const attachmentId = randomUUID();
  const selected = { ...noteIssue, attachmentId };
  const attached = { ...beachNote, assetId: 'attached' } as const;
  const drafts = [attached, beachNote, beachThread, attached];
  const requests: Parameters<GameModelGateway['request']>[0][] = [];
  const f = await fixture(t, async (req) => {
    requests.push(req);
    return { value: req.publishPost?.({ note: '收到。', post: drafts.shift()! }) ?? output };
  });
  const start = await f.run({
    op: 'create-match',
    company: '海岛',
    assignments: [{ role: 'growth', characterId: 'c1', instruction: '' }],
  });
  await assert.rejects(
    f.action(start, { ...selected, attachmentId: 'file:///image.png' }),
    z.ZodError,
  );
  let current = start;
  for (const command of [noteIssue, selected, { ...selected, text: forumIssue.text }]) {
    await f.action(current, command);
    const failed = await f.wait((v) => !!v.task?.failed);
    assert.deepEqual(failed.posts, start.posts);
    current = await f.action(failed, { kind: 'cancel' });
  }
  await f.action(current, selected);
  const done = await f.wait((v) => !v.task && v.posts.length > start.posts.length);
  assert.deepEqual(done.posts.at(-1), {
    day: start.day,
    author: 'growth',
    channel: 'notes',
    title: beachNote.title,
    text: beachNote.text,
    libraryId: attachmentId,
  });
  assert.match(requests.at(-1)!.prompt, /post\.assetId="attached"/);
  assert.equal(requests.at(-1)?.listAssets, undefined);
  await f.action(done, { ...selected, text: '下一步做什么？' });
  const chat = await f.wait((v) => !v.task && v.messages.length === 4);
  assert.deepEqual(chat.posts, done.posts);
  assert.equal(requests.at(-1)?.publishPost, undefined);
  assert.ok(!JSON.stringify(requests).includes(attachmentId));
});

test('选图会议对所有成员隐藏编号，后续发言失败只在重启重试完成后发布一次', async (t) => {
  const attachmentId = randomUUID();
  const requests: Parameters<GameModelGateway['request']>[0][] = [];
  const f = await fixture(t, async (req) => {
    requests.push(req);
    if (requests.length === 2) throw new Error('offline');
    return {
      value:
        req.publishPost?.({ note: '收到。', post: { ...beachThread, assetId: 'attached' } }) ??
        output,
    };
  });
  const start = await f.run({
    op: 'create-match',
    company: '海岛',
    assignments: [
      { role: 'product', characterId: 'c1', instruction: '' },
      { role: 'studio', characterId: 'c1', instruction: '' },
    ],
  });
  await f.action(start, { ...forumIssue, attachmentId });
  const failed = await f.wait((v) => !!v.task?.failed);
  assert.deepEqual(failed.posts, start.posts);
  await f.restart();
  const resumed = await f.run({ op: 'resume', matchId: start.id });
  await f.action(resumed, { kind: 'retry' });
  const done = await f.wait((v) => !v.task && v.messages.length === 5);
  assert.deepEqual(done.posts, [
    ...start.posts,
    { day: start.day, author: 'product', ...beachThread, libraryId: attachmentId },
  ]);
  assert.deepEqual(
    requests.map((req) => !!req.publishPost),
    [true, false, false],
  );
  assert.ok(!JSON.stringify(requests).includes(attachmentId));
  await f.restart();
  const loaded = await f.run({ op: 'resume', matchId: done.id });
  assert.deepEqual(loaded.posts, done.posts);
});

test('本地按关键词列出角色图片和提示词，带图提案仍交给提案工具', () => {
  const state = initial('海岛', [], 123);
  const ask = (text: string) =>
    resolveTurn(state, plan(state, { kind: 'ask', role: 'growth', text }, randomUUID(), 0));
  const images = ask('列出 AI 娘配图');
  assert.deepEqual(images.messages.at(-1)?.assets, {
    ids: ['deepseek', 'claude', 'gpt', 'gemini', 'qwen'],
    prompts: false,
  });
  const words = ask('列出 DeepSeek 提示词');
  assert.deepEqual(words.messages.at(-1)?.assets, { ids: ['deepseek'], prompts: true });
  assert.equal(
    ask('List assets').messages.at(-1)?.assets?.ids.length,
    Object.keys(postAssets).length,
  );
  assert.equal(ask('列出火星配图').messages.at(-1)?.assets, undefined);
  const proposal = ask('给我写一份带图片的提案');
  assert.equal(proposal.messages.at(-1)?.assets, undefined);
  assert.equal(proposal.messages.at(-1)?.proposalId, state.projects.length + 1);
  for (const result of [images, words, proposal]) assert.deepEqual(result.posts, state.posts);
});

test('请人润色、修改文案或暂缓发布不会发帖，正文里的 SVG 和配图指令分开处理', () => {
  const state = initial('海岛', [], 123);
  const ask = (text: string) =>
    resolveTurn(state, plan(state, { kind: 'ask', role: 'growth', text }, randomUUID(), 0));
  assert.match(ask('在小红薯发布笔记：只发文字，不配图').messages.at(-1)!.text, /需要配图/);
  for (const text of [
    '在贴吧发帖前先润色：咱团队首次上新',
    '请帮我把在小红薯发帖的文案改一下：夏日蔬果',
    '在贴吧发帖：今天开业，暂时别发',
    '在小红薯发布笔记：只发文字，不配图',
    '在贴吧和小红书发帖：今天开业',
    '> 在贴吧发帖：这只是引用\n\n你觉得这句话怎么样？',
  ]) {
    const done = ask(text);
    assert.deepEqual(done.posts, state.posts, text);
    assert.equal(done.messages.at(-1)?.postIndex, undefined, text);
  }
  for (const [text, channel, content, assetId] of [
    ['在知呼提问：知识库怎么搭建，不配图', 'question', '知识库怎么搭建', undefined],
    ['在贴吧发帖：SVG 语法谁会', 'forum', 'SVG 语法谁会', undefined],
    ['用小红书发个帖子：夏日夜市，配图 deepseek', 'notes', '夏日夜市', 'deepseek'],
    ['用 qwen 配图，帮我在抖音上发一条视频：和 Claude 喝茶', 'shorts', '和 Claude 喝茶', 'qwen'],
    ['Use image gpt, Post on XHS: Library', 'notes', 'Library', 'gpt'],
  ] as const) {
    const result = ask(text);
    assert.equal(result.posts.length, state.posts.length + 1, text);
    const published = result.posts.at(-1)!;
    assert.equal(published.channel, channel, text);
    assert.equal(published.text, content, text);
    assert.equal(published.assetId, assetId, text);
    assert.equal(published.svg, undefined, text);
  }
});

test('手绘封面随公开稿保存，发帖模型不接收私聊与账本，市场不接收图形源码和内部回执', async (t) => {
  const svg = '<svg viewBox="0 0 960 540"><circle cx="480" cy="270" r="200" fill="#abc"/></svg>';
  const requests: Parameters<GameModelGateway['request']>[0][] = [];
  const f = await fixture(t, async (req) => {
    requests.push(req);
    return {
      value: req.publishPost?.({
        note: '内部回执',
        post: { channel: 'video', title: '夏日发布会', text: '周六见！', svg },
      }) ?? { ...output, note: '内部讨论内容' },
    };
  });
  const start = await f.run({
    op: 'create-match',
    company: '海岛',
    assignments: [{ role: 'assistant', characterId: 'c1', instruction: '' }],
  });
  await f.action(start, { kind: 'ask', role: 'assistant', text: '不要公开我的备忘' });
  const prior = await f.wait((v) => !v.task && v.messages.length === 2);
  await f.action(prior, {
    kind: 'ask',
    role: 'assistant',
    text: '在B站发布视频：夏日发布会，配SVG海报',
  });
  const done = await f.wait((v) => !v.task && v.messages.length === 4);
  assert.doesNotMatch(requests[1]!.prompt, /我的备忘|内部讨论内容|"cash"|"projects"/);
  assert.match(done.posts.at(-1)?.svg ?? '', /<circle/);
  assert.equal(done.posts.at(-1)?.author, 'assistant');
  assert.equal(done.messages.at(-1)?.postIndex, start.posts.length);
  const state = { ...initial('海岛', [], 123), posts: done.posts, messages: done.messages };
  const market = materials(state, plan(state, { kind: 'advance' }, randomUUID(), 2), 'forum');
  assert.match(JSON.stringify(market), /夏日发布会/);
  assert.doesNotMatch(JSON.stringify(market), /内部回执|内部讨论内容|circle|我的备忘/);
});

test('单独查千问提示词只开放一次查询，聊天附件保存编号，后续对话不携带提示词', async (t) => {
  const requests: Parameters<GameModelGateway['request']>[0][] = [];
  let result = '';
  const f = await fixture(t, async (req) => {
    requests.push(req);
    if (requests.length === 1) result = await req.listAssets!({ query: '千问', kind: 'prompt' });
    return { value: { ...output, note: '素材已整理。' } };
  });
  const start = await f.run({
    op: 'create-match',
    company: '海岛',
    assignments: [{ role: 'growth', characterId: 'c1', instruction: '' }],
  });
  await f.action(start, { kind: 'ask', role: 'growth', text: '列出千问提示词' });
  const done = await f.wait((v) => !v.task || v.task.failed);
  assert.equal(done.task, null);
  assert.equal(done.calls, 2);
  assert.ok(result.includes(postAssets.qwen[1]));
  assert.equal(requests[0]?.publishPost, undefined);
  assert.equal(requests[0]?.submitProposal, undefined);
  assert.equal(requests[0]?.beginTableReply, undefined);
  assert.deepEqual(done.messages.at(-1)?.assets, { ids: ['qwen'], prompts: true });
  assert.ok(!JSON.stringify(done.messages).includes(postAssets.qwen[1]));
  assert.deepEqual(done.posts, start.posts);
  await f.action(done, { kind: 'ask', role: 'growth', text: '接下来做什么？' });
  await f.wait((v) => !v.task && v.messages.length === 4);
  assert.equal(requests[1]?.listAssets, undefined);
  assert.match(requests[1]!.prompt, /素材已整理/);
  assert.ok(!requests[1]!.prompt.includes(postAssets.qwen[1]));
});

test('私聊先查素材再发布图文，分别记账，重放与重启只有一条动态和回执', async (t) => {
  const requests: Parameters<GameModelGateway['request']>[0][] = [];
  const note = '内部回执';
  let assets = '';
  const f = await fixture(t, async (req) => {
    requests.push(req);
    assets = await req.listAssets!({ query: '鲸' }, [{ inputTokens: 15 }]);
    return { value: req.publishPost!({ note, post: beachNote }), usage: [{ inputTokens: 32 }] };
  });
  const settled = t.mock.method(f.store, 'settleGameModelCall');
  const start = await f.run({
    op: 'create-match',
    company: '海岛',
    assignments: [{ role: 'growth', characterId: 'c1', instruction: '' }],
  });
  const key = randomUUID();
  await f.action(start, noteIssue, key);
  const done = await f.wait((v) => !v.task || v.task.failed);
  assert.equal(done.task, null);
  assert.match(assets, /deepseek/);
  assert.match(requests[0]!.prompt, /publish_post/);
  assert.match(requests[0]!.prompt, /list_assets/);
  assert.equal(requests[0]!.beginTableReply, undefined);
  assert.equal(requests[0]!.submitProposal, undefined);
  assert.equal(done.calls, 2);
  const records = settled.mock.calls.map((c) => c.arguments[0]);
  assert.notEqual(records[0]!.callId, records[1]!.callId);
  assert.deepEqual(
    records.map((r) => r.usage),
    [[{ inputTokens: 15 }], [{ inputTokens: 32 }]],
  );
  assert.deepEqual(done.posts, [
    ...start.posts,
    { day: start.day, author: 'growth', ...beachNote },
  ]);
  assert.equal(done.messages.at(-1)?.postIndex, start.posts.length);
  assert.equal(done.messages.at(-1)?.text, note);
  assert.equal(done.day, start.day);
  assert.equal(done.cash, start.cash);
  assert.deepEqual(done.projects, start.projects);
  assert.deepEqual(done.ledger, start.ledger);
  const replay = await f.action(start, noteIssue, key);
  assert.deepEqual(replay.posts, done.posts);
  assert.deepEqual(replay.messages, done.messages);
  await f.restart();
  const resumed = await f.run({ op: 'resume', matchId: done.id });
  assert.deepEqual(resumed.posts, done.posts);
  assert.deepEqual(resumed.messages, done.messages);
  assert.equal(resumed.calls, 2);
  assert.equal(requests.length, 1);
});

test('发帖拒绝错站、缺图或不安全的矢量图，失败本地继续和口头答应均不发布', async (t) => {
  const invalid = [
    beachThread,
    { ...beachNote, assetId: undefined },
    { ...beachNote, assetId: undefined, svg: '<svg viewBox="0 0 10 10"><script/></svg>' },
  ];
  const requests: Parameters<GameModelGateway['request']>[0][] = [];
  const f = await fixture(t, async (req) => {
    const post = invalid[requests.length];
    requests.push(req);
    const note = '已经发布。';
    return { value: post ? req.publishPost!({ note, post }) : { ...output, note } };
  });
  const start = await f.run({
    op: 'create-match',
    company: '海岛',
    assignments: [{ role: 'growth', characterId: 'c1', instruction: '' }],
  });
  let w = start;
  for (let i = 0; i < invalid.length; i++) {
    await f.action(w, noteIssue);
    const failed = await f.wait((v) => requests.length === i + 1 && !!v.task?.failed);
    assert.ok(requests[i]?.publishPost);
    assert.deepEqual(failed.posts, start.posts);
    w = await f.action(failed, { kind: 'local' });
    assert.deepEqual(w.posts, start.posts);
  }
  await f.action(w, noteIssue);
  const done = await f.wait((v) => !v.task && v.messages.length > w.messages.length);
  assert.deepEqual(done.posts, start.posts);
  assert.ok(done.messages.every((m) => m.postIndex === undefined));
  assert.notEqual(done.messages.at(-1)?.text, '已经发布。');
});

test('会议无运营时只有首个绑定成员可发纯文字帖，取消丢弃暂存，重启只重试后续发言', async (t) => {
  const publishers: boolean[] = [];
  const f = await fixture(t, async (req) => {
    publishers.push(!!req.publishPost);
    if (publishers.length === 2 || publishers.length === 4) throw new Error('offline');
    return { value: req.publishPost?.({ post: beachThread, note: '收到。' }) ?? output };
  });
  const start = await f.run({
    op: 'create-match',
    company: '海岛',
    assignments: [
      { role: 'product', characterId: 'c1', instruction: '' },
      { role: 'studio', characterId: 'c1', instruction: '' },
    ],
  });
  await f.action(start, forumIssue);
  const failed = await f.wait((v) => !!v.task?.failed);
  assert.deepEqual(failed.posts, start.posts);
  assert.ok(failed.task?.pendingMessages?.every((m) => m.postIndex === undefined));
  const cancelled = await f.action(failed, { kind: 'cancel' });
  assert.deepEqual(cancelled.posts, start.posts);
  assert.deepEqual(cancelled.messages, []);
  await f.action(cancelled, forumIssue);
  await f.wait((v) => !!v.task?.failed && publishers.length === 4);
  await f.restart();
  const resumed = await f.run({ op: 'resume', matchId: start.id });
  assert.deepEqual(resumed.posts, start.posts);
  await f.action(resumed, { kind: 'retry' });
  const done = await f.wait((v) => !v.task && v.messages.length === 5);
  assert.deepEqual(publishers, [true, false, true, false, false]);
  assert.deepEqual(done.posts, [
    ...start.posts,
    { day: start.day, author: 'product', ...beachThread },
  ]);
  assert.deepEqual(
    done.messages.filter((m) => m.postIndex !== undefined).map((m) => m.role),
    ['product'],
  );
});

test('私聊表格与正文分步记账并一起存档，下一次提问只带正文', async (t) => {
  const requests: Parameters<GameModelGateway['request']>[0][] = [];
  const f = await fixture(t, async (req) => {
    requests.push(req);
    if (requests.length === 1) await req.beginTableReply!(cashTable, [{ inputTokens: 15 }]);
    return {
      value: { ...output, note: '## 现金\n可用 **8 万元**。' },
      usage: [{ inputTokens: 32 }],
    };
  });
  const settled = t.mock.method(f.store, 'settleGameModelCall');
  const start = await f.run({
    op: 'create-match',
    company: '海岛',
    assignments: [{ role: 'assistant', characterId: 'c1', instruction: '' }],
  });
  await f.action(start, { kind: 'ask', role: 'assistant', text: '请用表格分析可用现金' });
  const done = await f.wait((v) => !v.task || v.task.failed);
  assert.equal(done.task, null);
  assert.match(requests[0]!.prompt, /禁止输出任何表格/);
  assert.match(requests[0]!.prompt, /render_table/);
  assert.doesNotMatch(JSON.stringify(requests[0]!.outputSchema), /"table"/);
  assert.equal(done.calls, 2);
  const records = settled.mock.calls.map((c) => c.arguments[0]);
  assert.notEqual(records[0]!.callId, records[1]!.callId);
  assert.deepEqual(
    records.map((r) => r.usage),
    [[{ inputTokens: 15 }], [{ inputTokens: 32 }]],
  );
  assert.deepEqual(
    done.messages.map((m) => m.table),
    [undefined, cashTable],
  );
  await f.restart();
  const loaded = await f.run({ op: 'resume', matchId: done.id });
  assert.equal(loaded.calls, 2);
  assert.deepEqual(loaded.messages, done.messages);
  await f.action(loaded, { kind: 'ask', role: 'assistant', text: '好，继续' });
  const next = await f.wait((v) => !v.task && v.messages.length === 4);
  assert.match(requests[1]!.prompt, /可用 \*\*8 万元/);
  assert.doesNotMatch(requests[1]!.prompt, /现金分配明细/);
  assert.equal(next.messages.at(-1)?.table, undefined);
  assert.equal(next.calls, 3);
});
const testLimit = 7;
async function reserveCalls(
  f: Awaited<ReturnType<typeof fixture>>,
  start: WorldView,
  remaining: number,
) {
  await f.action(start, { kind: 'call-limit', callLimit: testLimit });
  await recordCalls(f, start, testLimit - remaining);
  await f.restart();
  return f.run({ op: 'resume', matchId: start.id });
}

async function recordCalls(f: Awaited<ReturnType<typeof fixture>>, start: WorldView, n: number) {
  for (let i = 0; i < n; i++) {
    const callId = randomUUID();
    await f.store.beginGameModelCall({
      callId,
      matchId: start.id,
      round: 1,
      seatId: 'assistant',
      purpose: 'world-ask',
      now: Date.now(),
    });
    await f.store.settleGameModelCall({ callId, status: 'settled', now: Date.now() });
  }
}

test('会议优先运营发帖，只有最后一次额度仍能直接发布，不能再查图', async (t) => {
  const requests: Parameters<GameModelGateway['request']>[0][] = [];
  const f = await fixture(t, async (req) => {
    requests.push(req);
    return { value: req.publishPost?.({ post: beachThread, note: '收到。' }) ?? output };
  });
  const start = await f.run({
    op: 'create-match',
    company: '海岛',
    assignments: [
      { role: 'assistant', characterId: 'c1', instruction: '' },
      { role: 'growth', characterId: 'c1', instruction: '' },
    ],
  });
  const loaded = await reserveCalls(f, start, 2);
  await f.action(loaded, forumIssue);
  const done = await f.wait((v) => !v.task && v.messages.length === 5);
  assert.equal(done.calls, testLimit);
  assert.deepEqual(
    requests.map((r) => !!r.publishPost),
    [false, true],
  );
  assert.ok(requests.every((r) => !r.listAssets));
  assert.doesNotMatch(requests[1]!.prompt, /list_assets/);
  assert.deepEqual(done.posts, [
    ...start.posts,
    { day: start.day, author: 'growth', ...beachThread },
  ]);
  assert.equal(done.messages.at(-1)?.postIndex, start.posts.length);
});

test('会议表格给后续席位保留额度，最后一次还能提交提案', async (t) => {
  const requests: Parameters<GameModelGateway['request']>[0][] = [];
  const f = await fixture(t, async (req) => {
    requests.push(req);
    await req.beginTableReply?.(cashTable);
    return { value: req.submitProposal ? req.submitProposal(submission) : output };
  });
  const start = await f.run({
    op: 'create-match',
    company: '海岛',
    assignments: [
      { role: 'assistant', characterId: 'c1', instruction: '' },
      { role: 'product', characterId: 'c1', instruction: '' },
    ],
  });
  const loaded = await reserveCalls(f, start, 3);
  await f.action(loaded, {
    kind: 'ask',
    role: 'meeting',
    text: '助理列出预算表，产品策划交一份提案',
  });
  const done = await f.wait((v) => !v.task && v.messages.length === 5);
  assert.equal(done.calls, testLimit);
  assert.deepEqual(
    requests.map((req) => !!req.beginTableReply),
    [true, false],
  );
  assert.doesNotMatch(requests[1]!.prompt, /render_table|现金分配明细/);
  assert.deepEqual(done.messages[1]?.table, cashTable);
  assert.equal(done.messages[2]?.table, undefined);
  assert.equal(requests[0]?.submitProposal, undefined);
  assert.equal(done.messages[2]?.proposalId, 3);
});
test('续写失败后重试和取消都不会保留上次附表', async (t) => {
  const done = Promise.withResolvers<{ value: typeof output }>();
  const active = Promise.withResolvers<AbortSignal>();
  let count = 0;
  const f = await fixture(t, async (req) => {
    count++;
    if (count === 2) return { value: output };
    await req.beginTableReply!(cashTable);
    if (count === 1) throw new Error('model-output-blocked');
    active.resolve(req.signal);
    return done.promise;
  });
  const start = await f.run({
    op: 'create-match',
    company: '海岛',
    assignments: [{ role: 'assistant', characterId: 'c1', instruction: '' }],
  });
  const ask = { kind: 'ask', role: 'assistant', text: '现金情况？' } as const;
  await f.action(start, ask);
  const failed = await f.wait((v) => !!v.task?.failed);
  assert.equal(failed.calls, 2);
  assert.doesNotMatch(JSON.stringify(failed), /现金分配明细/);
  await f.action(failed, { kind: 'retry' });
  const retry = await f.wait((v) => !v.task);
  assert.equal(retry.calls, 3);
  assert.equal(retry.messages.at(-1)?.table, undefined);
  await f.action(retry, ask);
  const signal = await active.promise;
  const cancelled = await f.action(f.latest(), { kind: 'cancel' });
  assert.ok(signal.aborted);
  done.resolve({ value: output });
  await new Promise((resolve) => setImmediate(resolve));
  const after = await f.run({ op: 'get-match', matchId: start.id });
  assert.equal(cancelled.calls, 5);
  assert.deepEqual(after.messages, retry.messages);
});
test('会议逐席引用本轮已完成的模型与本地发言，私聊只读本房间', async (t) => {
  const prompts: string[] = [];
  const f = await fixture(t, async (req) => {
    prompts.push(req.prompt);
    return {
      value: {
        ...output,
        note: ['私下报价', '先售十份', '同意试售', '留两份'][prompts.length - 1],
      },
    };
  });
  const start = await f.run({
    op: 'create-match',
    company: '测试公司',
    assignments: [
      { role: 'product', characterId: 'c1', instruction: '' },
      { role: 'growth', characterId: 'c1', instruction: '' },
    ],
  });
  const privateTurn = await f.action(start, { kind: 'ask', role: 'product', text: '先核对底价' });
  assert.equal(privateTurn.task?.room, 'product');
  assert.deepEqual(
    privateTurn.task.pendingMessages?.map((m) => m.text),
    ['先核对底价'],
  );
  const direct = await f.wait((v) => !v.task && v.messages.length === 2);
  const meeting = await f.action(direct, { kind: 'ask', role: 'meeting', text: '确认市场计划' });
  assert.deepEqual(
    meeting.task?.pendingMessages?.map((m) => m.role),
    ['owner', 'assistant'],
  );
  const done = await f.wait((v) => !v.task && v.messages.length === 7);
  assert.deepEqual(done.messages.slice(2, 4), meeting.task?.pendingMessages);
  assert.match(prompts[1]!, /Group transcript/);
  assert.match(prompts[1]!, /预留 20000 元/);
  assert.doesNotMatch(prompts[1]!, /私下报价|先核对底价|天发薪|先售十份|同意试售/);
  assert.match(prompts[2]!, /先售十份/);
  assert.match(prompts[2]!, /天发薪/);
  assert.doesNotMatch(prompts[2]!, /私下报价|先核对底价|同意试售/);
  await f.action(done, { kind: 'ask', role: 'product', text: '给我留几份' });
  const latest = await f.wait((v) => !v.task && v.messages.length === 9);
  assert.match(prompts[3]!, /私下报价/);
  assert.doesNotMatch(prompts[3]!, /确认市场计划|先售十份|同意试售/);
  assert.equal(latest.calls, 4);
});
test('会议换人、暂停和重启清除预览，重试隔离迟到片段，取消撤回暂存发言', async (t) => {
  const late = Promise.withResolvers<{ value: typeof output }>();
  const calls: Parameters<GameModelGateway['request']>[0][] = [];
  const f = await fixture(t, async (req) => {
    calls.push(req);
    if (calls.length !== 1) return late.promise;
    req.onReplyPreview?.('助理草稿');
    return { value: output };
  });
  const start = await f.run({
    op: 'create-match',
    company: '海岛',
    assignments: [
      { role: 'assistant', characterId: 'c1', instruction: '' },
      { role: 'studio', characterId: 'c1', instruction: '' },
    ],
  });
  await f.action(start, { kind: 'ask', role: 'meeting', text: '计划讨论' });
  const pending = await f.wait((v) => v.task?.role === 'studio' && calls.length === 2);
  assert.equal(pending.task?.preview, undefined);
  assert.doesNotMatch(calls[1]!.prompt, /助理草稿/);
  assert.deepEqual(
    pending.task?.pendingMessages?.map((m) => m.role),
    ['owner', 'assistant', 'product'],
  );
  calls[0]!.onReplyPreview!('助理迟到片段');
  assert.equal(f.latest().task?.preview, undefined);
  calls[1]!.onReplyPreview!('制作草稿');
  assert.equal(f.latest().task?.preview?.text, '制作草稿');
  const paused = await f.run({ op: 'pause', matchId: start.id });
  assert.equal(paused.task?.preview, undefined);
  await f.restart();
  const resumed = await f.run({ op: 'resume', matchId: start.id });
  assert.deepEqual(resumed.task?.pendingMessages, pending.task?.pendingMessages);
  assert.ok(resumed.task?.failed);
  assert.equal(resumed.task.preview, undefined);
  assert.equal(calls.length, 2);
  await f.action(resumed, { kind: 'retry' });
  await f.wait((v) => v.task?.role === 'studio' && calls.length === 3);
  calls[2]!.onReplyPreview!('重试草稿');
  calls[1]!.onReplyPreview!('旧请求迟到片段');
  assert.equal(f.latest().task?.preview?.text, '重试草稿');
  const cancelled = await f.action(f.latest(), { kind: 'cancel' });
  assert.ok(calls[2]!.signal.aborted);
  assert.equal(cancelled.task, null);
  assert.equal(cancelled.messages.length, 0);
  calls[2]!.onReplyPreview!('取消后迟到片段');
  late.resolve({ value: output });
  await new Promise((resolve) => setImmediate(resolve));
  const after = await f.run({ op: 'get-match', matchId: start.id });
  assert.deepEqual(after, cancelled);
  assert.deepEqual(f.latest(), cancelled);
  assert.equal(calls.length, 3);
});
test('中断中的外部调用在重启后不重发，迟到结果不能替代本地决定', async (t) => {
  let signal: AbortSignal | undefined;
  const deferred = Promise.withResolvers<{ value: typeof output }>();
  let count = 0;
  const f = await fixture(t, async (req) => {
    signal = req.signal;
    count++;
    return deferred.promise;
  });
  const w = await f.run({
    op: 'create-match',
    company: '晚风',
    assignments: [{ role: 'product', characterId: 'c1', instruction: '' }],
  });
  await f.action(w, { kind: 'pitch', role: 'product' });
  await t.waitFor(() => assert.ok(signal), { timeout: 3000 });
  await f.run({ op: 'pause', matchId: w.id });
  assert.ok(signal?.aborted);
  await f.restart();
  const resumed = await f.run({ op: 'resume', matchId: w.id });
  assert.equal(resumed.task?.failed, true);
  const result = await f.action(resumed, { kind: 'local' });
  assert.equal(result.projects.length, 3);
  deferred.resolve({ value: output });
  await new Promise((resolve) => setImmediate(resolve));
  const checked = await f.run({ op: 'get-match', matchId: w.id });
  assert.deepEqual(checked, result);
  assert.equal(count, 1);
});
test('取消模型请求后可以继续经营，迟到的提案不会进入下一天', async (t) => {
  const signal = Promise.withResolvers<AbortSignal>();
  const late = Promise.withResolvers<{ value: typeof output }>();
  const f = await fixture(t, async (req) => {
    signal.resolve(req.signal);
    return late.promise;
  });
  const w = await f.run({
    op: 'create-match',
    company: '午后',
    assignments: [{ role: 'product', characterId: 'c1', instruction: '' }],
  });
  const pending = await f.action(w, { kind: 'pitch', role: 'product' });
  const active = await signal.promise;
  const cancelled = await f.action(pending, { kind: 'cancel' });
  assert.ok(active.aborted);
  assert.equal(cancelled.task, null);
  const next = await f.action(cancelled, { kind: 'advance' });
  late.resolve({ value: output });
  await new Promise((resolve) => setImmediate(resolve));
  const after = await f.run({ op: 'get-match', matchId: w.id });
  assert.deepEqual(after, next);
  assert.equal(after.projects.length, 2);
  assert.equal(after.day, 2);
});
test('竞品与市场看不到内网，匿名候选允许所有消费者弃选', () => {
  const resolveDay = (s: ReturnType<typeof initial>, cmd: Intent) => {
    return resolveTurn(s, plan(s, cmd, 'test', 0));
  };
  let s = initial('暂不披露', [], 45);
  s = resolveDay(s, { kind: 'ask', role: 'assistant', text: '只有我和助理知道的期限' });
  const meeting = plan(s, { kind: 'ask', role: 'meeting', text: '如何定价' }, 'talk', 0);
  const direct = plan(s, { kind: 'ask', role: 'assistant', text: '何时到期' }, 'direct', 0);
  assert.doesNotMatch(JSON.stringify(materials(s, meeting, 'assistant')), /只有我和助理/);
  assert.match(JSON.stringify(materials(s, direct, 'assistant')), /只有我和助理/);
  s = resolveDay(s, { kind: 'approve', project: 1, channel: 'forum' });
  s = resolveDay(s, { kind: 'advance' });
  s = resolveDay(s, { kind: 'advance' });
  const turn = plan(s, { kind: 'advance' }, 'launch', 0);
  for (const r of ['buyer', 'press', 'forum', 'rivalA'] as const) {
    const details = JSON.stringify(materials(s, turn, r));
    assert.doesNotMatch(details, /暂不披露|只有我和助理|cash|ledger|cost/);
  }
  assert.doesNotMatch(JSON.stringify(materials(s, turn, 'product')), /只有我和助理/);
  turn.answers = { buyer: output, teams: output, fans: output };
  const released = resolveTurn(s, turn).projects[0]!;
  assert.equal(released.orders, 0);
  assert.ok(released.reach > 0);
});
test('竞品采用模型首次有效起名，保留旧存档名，排除占位词和重名', () => {
  let state = initial(
    '海岛',
    [
      { role: 'rivalA', characterId: 'c1', instruction: '', name: '甲', model: '模型' },
      { role: 'rivalB', characterId: 'c2', instruction: '', name: '乙', model: '模型' },
    ],
    55,
  );
  assert.deepEqual(
    state.rivals.map((r) => r.name),
    ['软件公司', '内容公司'],
  );
  const advance = (name: string) => {
    const turn = plan(state, { kind: 'advance' }, 'test', 0);
    const role = state.day % 2 ? 'rivalB' : 'rivalA';
    const text = prompt(state, turn, role);
    turn.answers[role] = { ...output, title: name };
    state = resolveTurn(state, turn);
    return text;
  };
  const first = advance('今日简报');
  assert.match(first, /百渡贴吧/);
  assert.match(first, /Blibili/);
  assert.match(first, /小红薯/);
  assert.doesNotMatch(first, /谷鸽|Guge|OpenAY|AnthroPeak|英维达/i);
  assert.match(first, /为自己的小公司/);
  for (const name of ['谷鸽', '小红薯', 'Guge', '海岛', 'OpenAY', 'AnthroPeak', '英维达', 'openay'])
    advance(name);
  assert.deepEqual(
    state.rivals.map((r) => r.name),
    ['软件公司', '内容公司'],
  );
  advance('折纸软件');
  advance('折纸软件');
  assert.deepEqual(
    state.rivals.map((r) => r.name),
    ['折纸软件', '内容公司'],
  );
  assert.match(advance('再取一个名字'), /公司名固定为"折纸软件"/);
  advance('有风短片');
  assert.deepEqual(
    state.rivals.map((r) => r.name),
    ['折纸软件', '有风短片'],
  );
  assert.match(
    state.posts.find((post) => post.day === state.day && post.author === 'rivalB')!.text,
    /有风短片/,
  );
  state.rivals[0]!.name = '旧存档企业';
  advance('再取一个名字');
  assert.equal(state.rivals[0]!.name, '旧存档企业');
});

test('只检索本局公开帖子，不返回内部资料、素材或其他存档的帖子', () => {
  const state = initial('试点公司', [], 1);
  const path = '/post/live-' + state.posts.length;
  state.posts.push({
    author: 'studio',
    channel: 'forum',
    day: 1,
    title: '热带鱼观察',
    text: '大海的颜色',
    libraryId: '内部素材',
    svg: '私有图片',
  });
  const web = createWebLookup([], state, true);
  const answer = web.lookup({ query: '贴吧 热带鱼' });
  assert.ok(answer.includes('baidu.world' + path));
  assert.match(answer, /试点公司/);
  assert.doesNotMatch(answer, /内部素材|私有图片/);
  assert.match(web.lookup({ domain: 'baidu.world', path }), /大海的颜色/);
  assert.doesNotMatch(web.lookup({ domain: 'zhihu.world', path }), /热带鱼/);
  assert.doesNotMatch(
    createWebLookup([], initial('其他公司', [], 2), true).lookup({ query: '热带鱼' }),
    /观察/,
  );
  assert.throws(() => web.lookup({ domain: 'edge.world' }), /game-unknown-world-site/);
  assert.throws(() => web.lookup({ domain: 'https://tide.world' }), /game-unknown-world-site/);
});

test('篡改搜索目录不能开局或恢复，校验失败不写入存档', async (t) => {
  const f = await fixture(t, async () => assert.fail());
  const create = { op: 'create-match', company: '海岛' } as const;
  await assert.rejects(
    f.run({ ...create, assignments: [], webCatalog: '[]' }),
    /game-invalid-request/,
  );
  assert.equal((await f.store.listGameMatches({ game: 'limea-world', limit: 30 })).length, 0);
  const start = await f.run({ ...create, assignments: [] });
  await f.run({ op: 'pause', matchId: start.id });
  await assert.rejects(
    f.run({ op: 'resume', matchId: start.id, webCatalog: '[]' }),
    /game-invalid-request/,
  );
  assert.equal((await f.run({ op: 'get-match', matchId: start.id })).status, 'paused');
});

test('私聊搜索后只可读一次站点，逐步结算，重试和取消隔离上次搜索', async (t) => {
  const step = Promise.withResolvers<void>();
  const late = Promise.withResolvers<{ value: typeof output }>();
  const seen: Parameters<GameModelGateway['request']>[0][] = [];
  const f = await fixture(t, async (req) => {
    seen.push(req);
    assert.ok(req.web);
    await req.web.lookup({ query: '澄湾' });
    assert.throws(() => req.submitProposal!(submission), /game-proposal-unavailable/);
    await assert.rejects(req.web.lookup({ query: '再次查找' }), /game-search-unavailable/);
    if (seen.length === 1) throw new Error('model-output-blocked');
    if (seen.length === 3) {
      step.resolve();
      return late.promise;
    }
    await req.web.lookup({ domain: 'baidu.world' });
    await assert.rejects(req.web.lookup({ domain: 'zhihu.world' }), /game-search-unavailable/);
    return { value: output };
  });
  const start = await f.run({
    op: 'create-match',
    company: '海岛',
    assignments: [{ role: 'assistant', characterId: 'c1', instruction: '' }],
  });
  const ask = { kind: 'ask', role: 'assistant', text: '帮我查一下' } as const;
  await f.action(start, ask);
  const failed = await f.wait((v) => !!v.task?.failed);
  assert.equal(failed.calls, 2);
  await f.action(failed, { kind: 'retry' });
  const done = await f.wait((v) => !v.task);
  assert.equal(done.calls, 5);
  assert.equal(done.messages.at(-1)?.text, output.note);
  await f.action(done, ask);
  await step.promise;
  const cancelled = await f.action(f.latest(), { kind: 'cancel' });
  assert.equal(cancelled.calls, 7);
  await assert.rejects(seen.at(-1)!.web!.lookup({ domain: 'baidu.world' }), /game-paused/);
  late.resolve({ value: output });
  assert.deepEqual(cancelled.messages, done.messages);
});

test('开会只有一次富余调用时先查后答，仍给下一位预留发言', async (t) => {
  const seen: (boolean | undefined)[] = [];
  const f = await fixture(t, async (req) => {
    seen.push(req.web?.canReadAfterSearch);
    if (req.web) {
      await req.web.lookup({ query: '交通' });
      await assert.rejects(req.web.lookup({ domain: 'baidu.world' }), /game-search-unavailable/);
    }
    return { value: output };
  });
  const start = await f.run({
    op: 'create-match',
    company: '海岛',
    assignments: [
      { role: 'assistant', characterId: 'c1', instruction: '' },
      { role: 'product', characterId: 'c1', instruction: '' },
    ],
  });
  const loaded = await reserveCalls(f, start, 3);
  await f.action(loaded, { kind: 'ask', role: 'meeting', text: '查一下交通' });
  const done = await f.wait((v) => !v.task && v.messages.length === 5);
  assert.deepEqual(seen, [false, undefined]);
  assert.equal(done.calls, testLimit);
});

const packPaths = [process.env.LIMEA_WORLD_PACK, process.env.LIMEA_WORLD_PREVIOUS_PACK].filter(
  (path): path is string => !!path,
);
const worldPackTest = { skip: !packPaths.length && '指定 LIMEA_WORLD_PACK 验证经营第四版' };
const analystModel = { profileId: 'budget-profile', offeringId: 'affordable' };
async function directorCatalog() {
  const blob = new Blob([await readFile(packPaths[0]!)]);
  return packWebCatalog(
    (
      await openPack(
        blob,
        supportedPacks.find((p) => p.bytes === blob.size)!,
      )
    ).files,
  );
}
const directorNewGame = {
  op: 'create-match',
  company: '回声',
  market: 'director',
  assignments: [],
} as const;

test(
  '商业存档逐月扣薪，重放、暂停与重启都不会重复扣款，欠薪两天后才停业',
  worldPackTest,
  async (t) => {
    const f = await fixture(t, async () => assert.fail());
    const webCatalog = await directorCatalog();
    let w = await f.run({ ...directorNewGame, webCatalog, assignments: [] });
    const advance = { kind: 'advance' } as const;
    for (let month = 1; month <= 6; month++) {
      const end = month * 30;
      while (w.day < end) w = await f.action(w, advance);
      assert.equal(w.day, end);
      assert.equal(w.market!.wageReserve, month === 6 ? 0 : 20000);
      const key = randomUUID();
      const before = w;
      w = await f.action(w, advance, key);
      assert.deepEqual(await f.action(before, advance, key), w);
      assert.equal(w.status, 'active');
      assert.equal(w.day, end + 1);
      assert.equal(w.market!.months!.length, month);
      assert.equal(w.market!.months!.at(-1)!.profit, -20000);
      assert.equal(w.market!.profit, -20000 * month);
      assert.equal(w.cash, Math.max(0, 100000 - 20000 * month));
      assert.equal(w.market!.reports.length, Math.min(end, 90));
      assert.equal(
        w.ledger.reduce((sum, r) => sum + r.amount, 100000),
        w.cash,
      );
      await f.restart();
      const again = await f.run({ op: 'resume', matchId: w.id, webCatalog });
      assert.equal(again.day, w.day);
      assert.deepEqual(again.market, w.market);
      w = again;
    }
    assert.equal(w.market!.arrears, 20000);
    await assert.rejects(f.action(w, { kind: 'hire', candidate: 'product-1' }), /game-rule/);
    w = await f.action(w, { kind: 'ask', role: 'assistant', text: '还要交多少工资？' });
    assert.match(w.messages.at(-1)!.text, /20000.*第 182 天/);
    w = await f.action(w, advance);
    assert.equal(w.status, 'active');
    assert.equal(w.day, 182);
    w = await f.action(w, advance);
    assert.equal(w.status, 'finished');
    assert.equal(w.market!.verdict, 'default');
    await assert.rejects(f.action(w, advance), /game-not-active/);
    await f.restart();
    assert.equal((await f.run({ op: 'get-match', matchId: w.id })).closed, true);
    const db = new DatabaseSync(f.databasePath, { readOnly: true });
    try {
      const rows = db
        .prepare(
          "SELECT day, amount FROM world_transfers WHERE match_id=? AND kind='payroll' ORDER BY day",
        )
        .all(w.id);
      assert.deepEqual(
        rows.map((r) => [r.day, r.amount]),
        [30, 60, 90, 120, 150].map((day) => [day, 2000000]),
      );
    } finally {
      db.close();
    }
  },
);

test('开局方向只替换本地首批提案，旧请求仍为综合创业', () => {
  const original = initial('澄湾', [], 1);
  assert.deepEqual(initial('澄湾', [], 1, 'mixed'), original);
  assert.deepEqual(
    original.projects.map((p) => p.title),
    ['咔嚓合影', '周五去哪儿'],
  );
  const software = initial('澄湾', [], 1, 'software');
  const media = initial('澄湾', [], 1, 'media');
  assert.deepEqual(software.projects[0], original.projects[0]);
  assert.deepEqual({ ...media.projects[0], id: 2 }, original.projects[1]);
  assert.match(software.projects[1]!.readme!, /桌面上的一扇窗/);
  assert.match(media.projects[1]!.readme!, /先录三场雨/);
  for (const s of [software, media]) {
    assert.deepEqual({ ...s, projects: original.projects }, original);
    for (const p of s.projects) {
      assert.equal(p.status, 'idea');
      assert.deepEqual(
        [p.kind, p.cost, p.price, p.channel],
        s === software ? ['product', 9000, 29, 'forum'] : ['content', 3000, 0, 'video'],
      );
    }
  }
  assert.equal(
    worldRequestSchema.safeParse({ ...directorNewGame, opening: 'unknown' }).success,
    false,
  );
});

test('新局按方向落档，重启与立项不会重新生成首批提案', worldPackTest, async (t) => {
  const webCatalog = await directorCatalog();
  const f = await fixture(t, async () => assert.fail());
  const request = { ...directorNewGame, webCatalog, assignments: [] };
  await assert.rejects(
    f.run({ ...request, market: 'commerce', opening: 'media' }),
    /game-invalid-request/,
  );
  for (const opening of ['mixed', 'software', 'media'] as const) {
    const w = await f.run({ ...request, opening });
    const expected =
      opening === 'mixed'
        ? ['咔嚓合影', '周五去哪儿']
        : opening === 'software'
          ? ['咔嚓合影', '像素日落']
          : ['周五去哪儿', '白噪电台'];
    assert.deepEqual(
      w.projects.map((p) => p.title),
      expected,
    );
    assert.equal(w.calls, 0);
    const p = w.projects[1]!;
    const approved = await f.action(w, { kind: 'approve', project: p.id, channel: p.channel });
    assert.equal(approved.cash, w.cash - p.cost);
    await f.restart();
    const resumed = await f.run({ op: 'resume', matchId: w.id, webCatalog });
    assert.deepEqual(resumed.projects, approved.projects);
    assert.equal(resumed.calls, 0);
    await f.run({ op: 'pause', matchId: w.id });
  }
});

const meetingAssignments = (['assistant', 'product', 'studio', 'growth'] as const).map((role) => ({
  role,
  characterId: 'c1',
  instruction: '',
}));

test('单次发言上限只能为 1 到 20 的整数，旧版不接受此设置', async (t) => {
  const f = await fixture(t, async () => assert.fail());
  for (const speechCallLimit of [0, -1, 1.5, null, '5', 21]) {
    assert.equal(
      worldRequestSchema.safeParse({ ...directorNewGame, speechCallLimit }).success,
      false,
    );
  }
  assert.ok(worldRequestSchema.safeParse({ ...directorNewGame, speechCallLimit: 20 }).success);
  await assert.rejects(
    f.run({ op: 'create-match', company: '旧版', assignments: [], speechCallLimit: 2 }),
    /game-invalid-request/,
  );
});

test('发言可超过五次，修改和重启后按新上限收回工具和纠正机会', worldPackTest, async (t) => {
  const webCatalog = await directorCatalog();
  const seen: number[] = [];
  const f = await fixture(t, async (req) => {
    const expected = seen.length === 0 ? 7 : 2;
    seen.push(req.timeoutMs);
    for (let i = 1; i < expected; i++) await req.web!.lookup({ query: '跟拍' + i });
    assert.deepEqual(req.worldTools!(), []);
    assert.equal(await req.beginReplyCorrection!([]), false);
    await assert.rejects(req.web!.lookup({ query: '超额' }), /game-search-unavailable/);
    return { value: { note: '查询结束。' } };
  });
  let w = await f.run({
    ...directorNewGame,
    webCatalog,
    assignments: meetingAssignments,
    speechCallLimit: 7,
  });
  const ask = { kind: 'ask', role: 'assistant', text: '讨论摄影市场' } as const;
  await f.action(w, ask);
  w = await f.wait((v) => !v.task || v.task.failed);
  assert.equal(w.task, null);
  assert.equal(w.calls, 7);
  const settings = { kind: 'director', model: null, limits: w.director!.limits } as const;
  await assert.rejects(f.action(w, { ...settings, speechCallLimit: 0 }));
  w = await f.action(w, { ...settings, speechCallLimit: 2 });
  w = await f.action(w, { ...settings, callLimit: 100 });
  await f.restart();
  w = await f.run({ op: 'resume', matchId: w.id, webCatalog });
  assert.equal(w.director?.speechCallLimit, 2);
  await f.action(w, ask);
  w = await f.wait((v) => !v.task || v.task.failed);
  assert.equal(w.task, null);
  assert.equal(w.usage?.team, 9);
  assert.deepEqual(seen, [7 * 45000, 2 * 45000]);
});

test('默认不限可跨过第 120 次，整局与分类取较小值，调额重试不清零', worldPackTest, async (t) => {
  const webCatalog = await directorCatalog();
  const seen: Parameters<GameModelGateway['request']>[0][] = [];
  const f = await fixture(t, async (req) => {
    seen.push(req);
    if (seen.length === 1) await req.beginTableReply!(cashTable);
    return { value: { note: '交付时间已核对。' } };
  });
  let w = await f.run({ ...directorNewGame, webCatalog, assignments: meetingAssignments });
  assert.equal(w.callLimit, null);
  const resume = async () => {
    await f.restart();
    return f.run({ op: 'resume', matchId: w.id, webCatalog });
  };
  await recordCalls(f, w, 120);
  w = await resume();
  const ask = { kind: 'ask', role: 'assistant', text: '算一下交付时间，列张表' } as const;
  await f.action(w, ask);
  w = await f.wait((v) => !v.task || v.task.failed);
  assert.equal(w.task, null);
  assert.equal(w.calls, 122);
  assert.equal(w.usage?.team, 122);
  const set = (callLimit: number | null, team: number | null) =>
    f.action(w, {
      kind: 'director',
      model: null,
      callLimit,
      limits: { team, world: null, site: 0, daily: null },
    });
  await assert.rejects(set(121, null), /game-rule/);
  await assert.rejects(set(null, 121), /game-rule/);
  w = await set(123, 300);
  w = await resume();
  assert.equal(w.director!.limits.team, 300);
  await f.action(w, ask);
  w = await f.wait((v) => !v.task || v.task.failed);
  assert.equal(w.calls, 123);
  assert.equal(seen[1]!.beginTableReply, undefined);
  w = await f.action(w, ask);
  assert.equal(w.task?.failed, true);
  await assert.rejects(f.action(w, { kind: 'retry' }), /game-rule/);
  w = await set(null, 0);
  await assert.rejects(f.action(w, { kind: 'retry' }), /game-rule/);
  assert.equal(seen.length, 2);
  w = await set(null, null);
  await f.action(w, { kind: 'retry' });
  w = await f.wait((v) => !v.task);
  assert.equal(w.calls, 124);
  assert.equal(w.usage!.team, 124);
  assert.equal(seen.length, 3);
});

test('开局总预算为零时不请求模型，会议重试须留足每位成员的调用次数', worldPackTest, async (t) => {
  const f = await fixture(t, async () => ({ value: { note: '收到' } }));
  let w = await f.run({
    ...directorNewGame,
    webCatalog: await directorCatalog(),
    assignments: meetingAssignments,
    callLimit: 0,
  });
  w = await f.action(w, { kind: 'ask', role: 'meeting', text: '大家好' });
  assert.equal(w.task?.failed, true);
  assert.equal(w.calls, 0);
  const adjust = (callLimit: number) =>
    f.action(w, { kind: 'director', model: null, callLimit, limits: w.director!.limits });
  w = await adjust(3);
  await assert.rejects(f.action(w, { kind: 'retry' }), /game-rule/);
  w = await adjust(4);
  await f.action(w, { kind: 'retry' });
  w = await f.wait((v) => !v.task);
  assert.equal(w.calls, 4);
});

test('原默认档去掉配额，旧档自定义额度保留，新设的相同数字不会被误认', worldPackTest, async (t) => {
  const f = await fixture(t, async () => assert.fail());
  const webCatalog = await directorCatalog();
  const initial = await f.run({ ...directorNewGame, webCatalog, assignments: [] });
  const record = (await f.store.getGameMatch(initial.id))!;
  const old = async (team: number, world: number) => {
    const state = structuredClone(record.state) as WorldView;
    delete state.callLimit;
    delete state.director!.speechCallLimit;
    state.director!.limits = { team, world, site: 15 };
    const matchId = randomUUID();
    await f.store.createGameMatch({
      matchId,
      game: 'limea-world',
      ruleVersion: 4,
      options: record.options,
      seats: record.seats,
      state,
      now: Date.now(),
    });
    return f.run({ op: 'get-match', matchId });
  };
  const previous = await old(60, 45);
  assert.equal(previous.director?.speechCallLimit, 5);
  assert.equal(previous.callLimit, null);
  assert.deepEqual(previous.director?.limits, initial.director!.limits);
  const custom = await old(80, 25);
  assert.equal(custom.callLimit, 120);
  assert.deepEqual(custom.director?.limits, { team: 80, world: 25, site: 15, daily: 3 });
  const limits = { team: 60, world: 45, site: 15, daily: null };
  await f.action(initial, { kind: 'director', model: null, limits, callLimit: 500 });
  await f.restart();
  const again = await f.run({ op: 'resume', matchId: initial.id, webCatalog });
  assert.equal(again.callLimit, 500);
  assert.deepEqual(again.director!.limits, limits);
});

test('私信只按交办动词后的收件人授权，排除否定、引述、普通咨询和正文提及的人', () => {
  const w = initial(
    '澄湾',
    meetingAssignments.map((p, i) => ({
      ...p,
      model: 'test',
      name: ['鲸鲸', '千问', 'Claude', '小白'][i]!,
    })),
    1,
  );
  const parse = (text: string) => mailIntent(w, 'assistant', text);
  for (const text of [
    '你和制作主管是什么关系',
    '帮我给制作主管加薪',
    '你联系制作主管了吗？',
    '请问产品策划的职责是什么？',
    '让制作主管写的提案怎么样？',
    '别联系制作主管',
    '先不联系同事',
    '我想问一下，预算还有多少？',
    '你能发私信吗？',
    '上次让制作主管做的提案进度怎么样？',
    '“叫制作主管写提案”是什么意思？',
    '联系财务主管',
    '> 请制作主管写个提案\n别发消息',
    '不要联系主管，只要查账',
  ]) {
    assert.equal(parse(text), undefined, text);
  }
  for (const text of [
    '帮我问下制作主管',
    '给制作主管发个消息',
    'Contact the Producer to check availability',
    '问问 Claude 这周有空吗？',
  ]) {
    assert.deepEqual(parse(text), { kind: 'consult', target: 'studio' }, text);
  }
  assert.deepEqual(parse('请联系产品策划，告诉他制作主管已确认'), {
    kind: 'consult',
    target: 'product',
  });
  assert.deepEqual(parse('找产品策划写一份关于“内容运营”的提案'), {
    kind: 'proposal',
    target: 'product',
  });
  assert.deepEqual(parse('请联系制作主管写份提案，预算不要超过5000'), {
    kind: 'proposal',
    target: 'studio',
  });
  assert.deepEqual(parse('请制作主管做一份提案'), { kind: 'proposal', target: 'studio' });
  assert.deepEqual(parse('让 Claude 给我写份提案'), { kind: 'proposal', target: 'studio' });
  assert.deepEqual(parse('你找个适合的人去给我做一个提案'), { kind: 'proposal' });
  assert.deepEqual(parse('Find someone to write a proposal'), { kind: 'proposal' });
  assert.deepEqual(parse('昨天做了份提案，问问制作主管今天有空吗'), {
    kind: 'consult',
    target: 'studio',
  });
  assert.deepEqual(parse('现在谁有空？'), { kind: 'directory' });
});

test('发言一次仍可直接发信，两次可查询一次再发信，收件人单独答复', worldPackTest, async (t) => {
  const webCatalog = await directorCatalog();
  for (const speechCallLimit of [1, 2]) {
    const f = await fixture(t, async (req) => {
      if (req.mail?.send) {
        if (speechCallLimit === 1) assert.equal(req.mail.workload, undefined);
        else {
          await req.mail.workload!();
          await assert.rejects(req.mail.colleagues!(), /game-mail-unavailable/);
        }
        return { value: req.mail.send({ role: 'studio', kind: 'consult', content: '周末档期' }) };
      }
      return { value: req.mail!.reply!({ kind: 'deliver', content: '周末有空。' }) };
    });
    const start = await f.run({
      ...directorNewGame,
      webCatalog,
      assignments: meetingAssignments,
      speechCallLimit,
      callLimit: 4,
    });
    await f.action(start, { kind: 'ask', role: 'assistant', text: '问问制作主管周末档期' });
    const w = await f.wait((v) => !v.task || v.task.failed);
    assert.equal(w.task, null);
    assert.equal(w.calls, speechCallLimit + 1);
    assert.equal(w.handoffs?.[0]?.letters.at(-1)?.content, '周末有空。');
  }
});

test('只剩两次调用时留给收件人答复，正文回信截短，不能再追问或转派', worldPackTest, async (t) => {
  const requests: Parameters<GameModelGateway['request']>[0][] = [];
  const f = await fixture(t, async (req) => {
    requests.push(req);
    if (requests.length === 1)
      return { value: req.mail!.send!({ role: 'studio', kind: 'consult', content: '周末档期' }) };
    return { value: { note: '字'.repeat(358) + '🙂！' } };
  });
  const start = await f.run({
    ...directorNewGame,
    webCatalog: await directorCatalog(),
    assignments: meetingAssignments,
  });
  const ready = await f.action(start, {
    kind: 'director',
    model: null,
    limits: { team: 2, world: 103, site: 15 },
  });
  await f.action(ready, { kind: 'ask', role: 'assistant', text: '问问制作主管周末档期' });
  const w = await f.wait((v) => !v.task || v.task.failed);
  assert.equal(w.task, null);
  assert.equal(w.usage?.team, 2);
  assert.equal(requests[0]!.mail?.workload, undefined);
  assert.equal(requests[1]!.mail?.send, undefined);
  assert.ok(!requests[1]!.mail?.replies?.includes('clarify'));
  assert.equal(w.handoffs?.[0]?.letters.at(-1)?.content, '字'.repeat(358) + '…');
});

test(
  '私信交接只传简报，追问回到原发件人，重启续办仅由接单人提交一份待批提案',
  worldPackTest,
  async (t) => {
    const requests: Parameters<GameModelGateway['request']>[0][] = [];
    let workload = '';
    const f = await fixture(t, async (req) => {
      requests.push(req);
      switch (requests.length) {
        case 1:
          await req.mail!.colleagues!();
          workload = await req.mail!.workload!();
          return {
            value: req.mail!.send!({
              role: 'studio',
              kind: 'proposal',
              content: '给影楼做一版筛片工具',
            }),
          };
        case 2:
          return { value: req.mail!.reply!({ kind: 'clarify', content: '要导出名单吗？' }) };
        case 3:
          return { value: req.mail!.reply!({ kind: 'answer', content: '需要导出，预算 5000。' }) };
        case 4:
          throw new Error('private-model-request-failed');
        default:
          return { value: req.submitProposal!(submission) };
      }
    });
    const webCatalog = await directorCatalog();
    let w = await f.run({ ...directorNewGame, webCatalog, assignments: meetingAssignments });
    w = await f.action(w, { kind: 'hire', candidate: 'studio-1' });
    w = await f.action(w, { kind: 'rest', worker: 'manager-product' });
    await f.action(w, {
      kind: 'ask',
      role: 'assistant',
      text: '助理专属暗号。上次聊的毕业照批修工具，找个合适的人给我做份提案，预算 5000。',
    });
    w = await f.wait((v) => !v.task || v.task.failed);
    assert.equal(w.task?.role, 'studio');
    assert.match(workload, /"available":true/);
    assert.match(workload, /"resting":true/);
    assert.doesNotMatch(workload, /dailyWage|raiseDue|raisedDay/);
    assert.equal(w.task?.handoff?.letters.length, 3);
    assert.equal(w.projects.length, 2);
    assert.deepEqual(w.messages, []);
    assert.ok(requests[0]!.mail?.roles.includes('studio'));
    assert.equal(requests[0]!.submitProposal, undefined);
    assert.doesNotMatch(requests[1]!.prompt, /助理专属暗号|100000|wageReserve|咔嚓合影/);
    assert.match(requests[1]!.prompt, /给影楼做一版筛片工具/);
    assert.match(requests[2]!.prompt, /要导出名单吗/);
    assert.match(requests[2]!.prompt, /助理专属暗号/);
    assert.equal(requests[2]!.submitProposal, undefined);
    await f.restart();
    w = await f.run({ op: 'resume', matchId: w.id, webCatalog });
    await f.action(w, { kind: 'retry' });
    w = await f.wait((v) => !v.task || v.task.failed);
    assert.equal(w.task, null);
    assert.equal(w.usage?.team, 7);
    assert.equal(requests.length, 5);
    assert.match(requests[4]!.prompt, /预算 5000/);
    assert.doesNotMatch(requests[4]!.prompt, /助理专属暗号/);
    assert.ok(!requests[4]!.mail?.replies?.includes('clarify'));
    assert.equal(w.projects.length, 3);
    assert.equal(w.projects[2]?.author, 'studio');
    assert.equal(w.projects[2]?.status, 'idea');
    assert.equal(w.projects[2]?.readme, submission.proposal.readme);
    assert.equal(w.cash, 100000);
    assert.equal(w.handoffs?.[0]?.letters.length, 4);
    assert.equal(w.handoffs?.[0]?.proposalId, 3);
    assert.equal(w.messages[1]?.proposalId, 3);
    assert.equal(w.messages[1]?.handoffId, 1);
    assert.ok(
      requests
        .slice(1)
        .every(
          (r) => !r.mail?.send && !r.approveProposal && !r.publishPost && !r.web && !r.inviteReply,
        ),
    );
    await assert.rejects(
      f.action(w, { kind: 'ask', role: 'assistant', text: '请再交一次', handoffId: 1 }),
      /game-rule/,
    );
  },
);

test(
  '私信缺条件时先解锁游戏，跨日重启后只能由原房间补资料，补答不会触发审批或经营操作',
  worldPackTest,
  async (t) => {
    const webCatalog = await directorCatalog();
    const requests: Parameters<GameModelGateway['request']>[0][] = [];
    const f = await fixture(t, async (req) => {
      requests.push(req);
      if (requests.length === 1)
        return {
          value: req.mail!.send!({ role: 'studio', kind: 'consult', content: '周末有空吗？' }),
        };
      if (requests.length === 2)
        return { value: req.mail!.reply!({ kind: 'ask_owner', content: '具体哪一天？' }) };
      if (requests.length === 3) throw new Error('interrupted');
      return { value: { note: '星期六可以。' } };
    });
    const setup = await f.run({ ...directorNewGame, webCatalog, assignments: meetingAssignments });
    await f.action(setup, { kind: 'ask', role: 'assistant', text: '问问制作主管这周有空吗' });
    let w = await f.wait((v) => !v.task || v.task.failed);
    assert.equal(w.task, null);
    assert.equal(w.handoffs?.[0]?.status, 'waiting');
    assert.deepEqual(requests[0]!.mail?.roles, ['studio']);
    w = await f.action(w, { kind: 'advance' });
    await f.restart();
    w = await f.run({ op: 'resume', matchId: w.id, webCatalog });
    assert.equal(w.day, 2);
    const cmd = {
      kind: 'ask',
      role: 'assistant',
      text: '星期六，批准提案 1，购买域名 apple.com',
      handoffId: 1,
    } as const;
    await assert.rejects(f.action(w, { ...cmd, role: 'product' }), /game-rule/);
    await assert.rejects(f.action(w, { ...cmd, attachmentId: randomUUID() }), /game-rule/);
    await f.action(w, cmd);
    w = await f.wait((v) => !v.task || v.task.failed);
    assert.ok(w.task?.failed);
    w = await f.action(w, { kind: 'local' });
    assert.equal(w.handoffs?.[0]?.status, 'waiting');
    assert.equal(w.messages.at(-1)?.room, 'assistant');
    assert.equal(w.messages.at(-1)?.role, 'assistant');
    await f.action(w, cmd);
    w = await f.wait((v) => !v.task || v.task.failed);
    assert.equal(w.task, null);
    assert.equal(w.handoffs?.length, 1);
    assert.equal(w.handoffs?.[0]?.status, 'done');
    assert.deepEqual(
      w.handoffs?.[0]?.letters.map((l) => [l.from, l.day]),
      [
        ['assistant', 1],
        ['studio', 1],
        ['owner', 2],
        ['studio', 2],
      ],
    );
    assert.match(requests[2]!.prompt, /星期六/);
    assert.ok(
      !requests[2]!.submitProposal && !requests[2]!.approveProposal && !requests[2]!.publishPost,
    );
    assert.equal(w.delegation!.tickets.length, 0);
    assert.equal(w.projects[0]?.status, 'idea');
    await assert.rejects(f.action(w, cmd), /game-rule/);
  },
);

test('取消私信后迟到的交稿不进存档，普通咨询和引用不能触发转交', worldPackTest, async (t) => {
  const webCatalog = await directorCatalog();
  const late = Promise.withResolvers<{ value: unknown }>();
  const active = Promise.withResolvers<AbortSignal>();
  const requests: Parameters<GameModelGateway['request']>[0][] = [];
  const f = await fixture(t, async (req) => {
    requests.push(req);
    if (requests.length === 1)
      return { value: req.mail!.send!({ role: 'studio', kind: 'proposal', content: '做个方案' }) };
    if (requests.length === 2) {
      const result = req.submitProposal!(submission);
      active.resolve(req.signal);
      await late.promise;
      return { value: result };
    }
    return { value: { note: '明白' } };
  });
  const start = await f.run({ ...directorNewGame, webCatalog, assignments: meetingAssignments });
  await f.action(start, { kind: 'ask', role: 'assistant', text: '找合适的人写份提案' });
  const pending = await f.wait((v) => v.task?.role === 'studio' || v.task?.failed === true);
  assert.equal(pending.task?.role, 'studio');
  const sig = await active.promise;
  let w = await f.action(f.latest(), { kind: 'cancel' });
  assert.equal(sig.aborted, true);
  late.resolve({ value: null });
  for (const text of [
    '> 找合适的人写份提案\n先别联系同事',
    '不要问问制作主管这周有空吗',
    '今天的工作安排是什么？',
  ]) {
    await f.action(w, { kind: 'ask', role: 'assistant', text });
    w = await f.wait((v) => !v.task || v.task.failed);
    assert.equal(w.task, null);
    assert.equal(requests.at(-1)?.mail?.send, undefined);
  }
  assert.equal(w.handoffs, undefined);
  assert.equal(w.projects.length, 2);
  assert.equal(w.messages.length, 6);
});

test('主管招聘、并行与两人排期跨重启保留，月末工资逐分入账', worldPackTest, async (t) => {
  const webCatalog = await directorCatalog();
  const f = await fixture(t, async () => assert.fail());
  let w = await f.run({ ...directorNewGame, webCatalog, assignments: [] });
  const base = w.staffing!;
  assert.deepEqual(base.hires, []);
  const hire = { kind: 'hire', candidate: 'product-1' } as const;
  const key = randomUUID();
  const hired = await f.action(w, hire, key);
  assert.deepEqual((await f.action(w, hire, key)).staffing, hired.staffing);
  w = hired;
  await assert.rejects(f.action(w, hire), /game-rule/);
  w = await f.action(w, { kind: 'pitch', role: 'product' });
  w = await f.action(w, { kind: 'approve', project: 1, workers: 2, channel: 'forum' });
  assert.equal(w.projects[0]?.days, 2);
  assert.equal(w.projects[0]?.workerIds?.length, 2);
  await assert.rejects(f.action(w, { kind: 'approve', project: 3, channel: 'forum' }), /game-rule/);
  w = await f.action(w, { kind: 'hire', candidate: 'product-2' });
  w = await f.action(w, { kind: 'approve', project: 3, channel: 'forum' });
  await f.restart();
  w = await f.run({ op: 'resume', matchId: w.id, webCatalog });
  assert.equal(w.staffing?.hires.length, 2);
  assert.equal(w.projects[0]?.due, 2);
  assert.deepEqual(w.projects[2]?.workerIds, ['product-2']);
  while (w.day < 30) w = await f.action(w, { kind: 'advance' });
  assert.equal(w.market?.wageReserve, 20000 + 30 * (150 + 240));
  w = await f.action(w, { kind: 'advance' });
  assert.equal(w.day, 31);
  assert.equal(w.status, 'active');
  assert.equal(w.market!.months![0]!.payroll, 20000 + 30 * (150 + 240));
  assert.equal(w.market?.arrears, 0);
  assert.equal(w.calls, 0);
});

async function raiseRequest(t: TestContext) {
  const webCatalog = await directorCatalog();
  const f = await fixture(t, async () => assert.fail());
  let w = await f.run({ ...directorNewGame, webCatalog, assignments: [] });
  const worker = 'product-1';
  const resume = async () => {
    await f.restart();
    return f.run({ op: 'resume', matchId: w.id, webCatalog });
  };
  w = await f.action(w, { kind: 'hire', candidate: worker });
  w = await f.action(w, { kind: 'pitch', role: 'product' });
  for (const project of [1, 3]) {
    w = await f.action(w, { kind: 'rest', worker: 'manager-product' });
    w = await f.action(w, { kind: 'approve', project, channel: 'forum' });
    assert.deepEqual(w.projects[project - 1]?.workerIds, [worker]);
    await assert.rejects(f.action(w, { kind: 'rest', worker }), /game-rule/);
    for (let day = 0; day < 3; day++) w = await f.action(w, { kind: 'advance' });
  }
  return { f, resume, worker };
}

test('离职交接中读档仍按原工期交付，离职后读档不恢复雇佣和未来工资', worldPackTest, async (t) => {
  const { f, resume, worker } = await raiseRequest(t);
  let w = await resume();
  w = await f.action(w, { kind: 'advance' });
  w = await f.action(w, { kind: 'rest', worker: 'manager-product' });
  w = await f.action(w, { kind: 'pitch', role: 'product' });
  w = await f.action(w, { kind: 'approve', project: 4, channel: 'forum' });
  assert.deepEqual(w.projects[3]?.workerIds, [worker]);
  while (w.day < 10) w = await f.action(w, { kind: 'advance' });
  w = await resume();
  assert.equal(w.staffing?.care?.[worker]?.leaving, true);
  assert.equal(w.projects[3]?.status, 'active');
  await assert.rejects(f.action(w, { kind: 'raise', worker }), /game-rule/);
  await f.action(w, { kind: 'advance' });
  w = await resume();
  assert.equal(w.staffing?.care?.[worker]?.leftDay, 10);
  assert.equal(w.projects[3]?.status, 'sold');
  assert.equal(monthlyPayroll(w), 21500);
  await assert.rejects(f.action(w, { kind: 'hire', candidate: worker }), /game-rule/);
});

test('精力、调薪期限和新工资跨重启保留，重发命令不重复加薪', worldPackTest, async (t) => {
  const { f, resume, worker } = await raiseRequest(t);
  let w = await resume();
  const hire = () => departmentStaff(w, 'product').find((m) => m.id === worker)!;
  assert.equal(w.day, 7);
  assert.equal(hire().energy, 16);
  assert.equal(hire().raiseDue, 9);
  w = await f.action(w, { kind: 'ask', role: 'assistant', text: '谁要加薪？精力怎么样？' });
  assert.match(w.messages.at(-1)!.text, /林知夏.*16.*第 9 天/);
  assert.equal(hire().raisedDay, undefined);
  w = await f.action(w, { kind: 'rest', worker });
  w = await resume();
  assert.equal(hire().resting, true);
  w = await f.action(w, { kind: 'advance' });
  assert.equal(hire().energy, 61);
  w = await f.action(w, { kind: 'advance' });
  const raise = { kind: 'raise', worker } as const;
  const key = randomUUID();
  const after = await f.action(w, raise, key);
  assert.deepEqual((await f.action(w, raise, key)).staffing, after.staffing);
  w = await resume();
  assert.equal(hire().raisedDay, 9);
  assert.equal(hire().raiseDue, undefined);
  assert.equal(hire().dailyWage, 180);
  await assert.rejects(f.action(w, raise), /game-rule/);
  const total = 20000 + 8 * 150 + 22 * 180;
  assert.equal(monthlyPayroll(w), total);
  assert.equal(w.market?.wageReserve, 0);
  while (w.day < 30) w = await f.action(w, { kind: 'advance' });
  assert.equal(w.market?.wageReserve, total);
  w = await f.action(w, { kind: 'advance' });
  assert.equal(w.status, 'active');
  assert.equal(w.day, 31);
  assert.equal(monthlyPayroll(w), 20000 + 30 * 180);
  assert.equal(w.market?.arrears, 0);
  assert.equal(w.ledger.find((e) => e.label === '工资与房租')?.amount, -total);
  assert.equal(w.calls, 0);
});

test('单次上限为一次时会议不能续答，仍能点名其他成员补充', worldPackTest, async (t) => {
  let calls = 0;
  const f = await fixture(t, async (req) => {
    calls++;
    assert.ok(!req.web && !req.beginTableReply && !req.beginReplyCorrection);
    if (calls === 2)
      return {
        value: req.inviteReply!.submit({ role: 'assistant', note: '助理，现金能撑多久？' }),
      };
    return { value: { note: '发言' + calls } };
  });
  const start = await f.run({
    ...directorNewGame,
    webCatalog: await directorCatalog(),
    assignments: meetingAssignments,
    speechCallLimit: 1,
    callLimit: 5,
  });
  await f.action(start, { kind: 'ask', role: 'meeting', text: '大家讨论首发计划' });
  const w = await f.wait((v) => !v.task || v.task.failed);
  assert.equal(w.task, null);
  assert.equal(w.calls, 5);
  assert.equal(calls, 5);
});

test('点名排到首轮之后，补充可追问其他成员，重开后只重试最后一位', worldPackTest, async (t) => {
  const requests: Parameters<GameModelGateway['request']>[0][] = [];
  const f = await fixture(t, async (req) => {
    requests.push(req);
    switch (requests.length) {
      case 2:
        return {
          value: req.inviteReply!.submit({ role: 'assistant', note: '助理，现金能撑多久？' }),
        };
      case 5:
        return {
          value: req.inviteReply!.submit({ role: 'product', note: '现金够一月，产品能提前吗？' }),
        };
      case 6:
        throw new Error('game-reply-invalid-tool');
      default:
        return { value: { note: '发言' + requests.length } };
    }
  });
  const webCatalog = await directorCatalog();
  let w = await f.run({ ...directorNewGame, webCatalog, assignments: meetingAssignments });
  await f.action(w, { kind: 'ask', role: 'meeting', text: '大家讨论首发计划' });
  w = await f.wait((v) => !v.task || v.task.failed);
  assert.equal(w.task?.step, 6);
  assert.equal(w.task?.total, 6);
  assert.equal(w.task?.role, 'product');
  assert.equal(w.task?.followupFrom, 'assistant');
  assert.equal(w.task?.pendingMessages?.at(-1)?.followupFrom, 'product');
  assert.equal(w.messages.length, 0);
  assert.deepEqual(requests[1]?.inviteReply?.roles, ['assistant']);
  assert.match(requests[4]!.prompt, /现金能撑多久/);
  assert.match(requests[4]!.prompt, /发言4/);
  await f.restart();
  w = await f.run({ op: 'resume', matchId: w.id, webCatalog });
  assert.equal(w.task?.followupFrom, 'assistant');
  await f.action(w, { kind: 'retry' });
  w = await f.wait((v) => !v.task || v.task.failed);
  assert.equal(w.task, null);
  assert.equal(w.calls, 7);
  assert.deepEqual(
    w.messages.map((m) => m.text),
    [
      '大家讨论首发计划',
      '发言1',
      '助理，现金能撑多久？',
      '发言3',
      '发言4',
      '现金够一月，产品能提前吗？',
      '发言7',
    ],
  );
  assert.deepEqual(
    w.messages.slice(-2).map((m) => [m.role, m.followupFrom]),
    [
      ['assistant', 'product'],
      ['product', 'assistant'],
    ],
  );
  assert.match(requests[6]!.prompt, /产品能提前吗/);
  assert.ok(requests.slice(4).every((r) => !r.web && !r.submitProposal && !r.publishPost));
  assert.ok(requests.slice(5).every((r) => !r.inviteReply));
});

test(
  '多次查站和制表逐步记账，不能并发抢额度、在查站后写入或继续第六步',
  worldPackTest,
  async (t) => {
    const activities: unknown[] = [];
    const f = await fixture(t, async (req) => {
      assert.ok(req.web && req.submitProposal && req.worldTools);
      const first = req.web.lookup({ query: '澄湾' });
      await assert.rejects(req.web.lookup({ domain: 'baidu.world' }), /game-search-unavailable/);
      await first;
      activities.push(f.latest().task?.activity);
      assert.throws(() => req.submitProposal!(submission), /game-proposal-unavailable/);
      assert.ok(!req.worldTools().some((n) => n.includes('proposal')));
      await req.web.lookup({ domain: 'baidu.world' });
      activities.push(f.latest().task?.activity);
      await req.web.lookup({ query: '摄影' });
      activities.push(f.latest().task?.activity);
      await req.beginTableReply!(cashTable);
      activities.push(f.latest().task?.activity);
      assert.deepEqual(req.worldTools(), []);
      await assert.rejects(req.web.lookup({ query: '再查' }), /game-search-unavailable/);
      return { value: { note: '建议先试拍。' } };
    });
    const w = await f.run({
      ...directorNewGame,
      webCatalog: await directorCatalog(),
      assignments: meetingAssignments,
    });
    await f.action(w, { kind: 'ask', role: 'product', text: '看看本地的摄影需求，整理个表' });
    const done = await f.wait((v) => !v.task || v.task.failed);
    assert.equal(done.task, null);
    assert.deepEqual(activities, ['search', 'read', 'search', 'table']);
    assert.equal(done.usage?.team, 5);
    assert.deepEqual(done.messages.at(-1)?.table, cashTable);
    assert.equal(done.projects.length, w.projects.length);
  },
);

test(
  '会议制表后纠正只占一次续答，清掉旧草稿并保存完整长消息，后续成员只收到节选',
  worldPackTest,
  async (t) => {
    const long = '先试拍。' + '资料'.repeat(270) + '省略部分' + '数据'.repeat(180) + '来源是晨报。';
    const requests: Parameters<GameModelGateway['request']>[0][] = [];
    const f = await fixture(t, async (req) => {
      requests.push(req);
      if (requests.length !== 1) return { value: { note: '认同' } };
      assert.equal(await req.beginReplyCorrection!([]), false);
      await req.beginTableReply!(cashTable);
      req.onReplyPreview!('无效草稿');
      assert.equal(f.latest().task?.preview?.text, '无效草稿');
      assert.equal(await req.beginReplyCorrection!([]), true);
      assert.equal(f.latest().task?.activity, 'correct');
      assert.equal(f.latest().task?.preview?.text, '');
      assert.deepEqual(req.worldTools!(), []);
      assert.equal(await req.beginReplyCorrection!([]), false);
      req.onReplyPreview!(long);
      assert.equal(f.latest().task?.preview?.text, long);
      return { value: { note: long } };
    });
    const webCatalog = await directorCatalog();
    const start = await f.run({ ...directorNewGame, webCatalog, assignments: meetingAssignments });
    await f.action(start, { kind: 'ask', role: 'meeting', text: '大家分析试拍预算，按表讨论' });
    const done = await f.wait((v) => !v.task || v.task.failed);
    assert.equal(done.task, null);
    assert.equal(done.usage?.team, 6);
    assert.equal(requests.length, 4);
    assert.match(requests[1]!.prompt, /先试拍。.*来源是晨报。/);
    assert.doesNotMatch(requests[1]!.prompt, /省略部分|无效草稿/);
    await f.restart();
    const loaded = await f.run({ op: 'resume', matchId: start.id, webCatalog });
    assert.equal(loaded.messages[1]?.text, long);
    assert.deepEqual(loaded.messages[1]?.table, cashTable);
    assert.equal(loaded.messages.length, 5);
  },
);

test('团队额度仅多一次时，首位查阅后其他人仍能发言且不再追加点名', worldPackTest, async (t) => {
  const requests: Parameters<GameModelGateway['request']>[0][] = [];
  const f = await fixture(t, async (req) => {
    requests.push(req);
    if (requests.length === 1) {
      await req.web!.lookup({ domain: 'baidu.world' });
      assert.deepEqual(req.worldTools!(), []);
      assert.equal(await req.beginReplyCorrection!([]), false);
    }
    return { value: { note: '意见' + requests.length } };
  });
  let w = await f.run({
    ...directorNewGame,
    webCatalog: await directorCatalog(),
    assignments: meetingAssignments,
  });
  w = await f.action(w, {
    kind: 'director',
    model: null,
    limits: { team: 5, world: 100, site: 15 },
  });
  await f.action(w, { kind: 'ask', role: 'meeting', text: '讨论下一步行动' });
  w = await f.wait((v) => !v.task || v.task.failed);
  assert.equal(w.task, null);
  assert.equal(w.usage?.team, 5);
  assert.equal(requests.length, 4);
  assert.ok(requests.slice(1).every((r) => !r.inviteReply && !r.web && !r.beginTableReply));
});

test('连续查阅达到发言上限后只可答复，取消撤回首轮和已排队的点名', worldPackTest, async (t) => {
  const requests: Parameters<GameModelGateway['request']>[0][] = [];
  const late = Promise.withResolvers<{ value: { note: string } }>();
  const f = await fixture(t, async (req) => {
    requests.push(req);
    if (requests.length === 2)
      return {
        value: req.inviteReply!.submit({ role: 'assistant', note: '助理，能否再核一下账？' }),
      };
    if (requests.length === 3) {
      for (const query of ['跟拍', '摄影', '合影', '修图']) await req.web!.lookup({ query });
      return late.promise;
    }
    return { value: { note: '先听听大家的意见' } };
  });
  const start = await f.run({
    ...directorNewGame,
    webCatalog: await directorCatalog(),
    assignments: meetingAssignments,
  });
  await f.action(start, { kind: 'ask', role: 'meeting', text: '讨论摄影市场' });
  const reading = await f.wait((v) => v.task?.preview?.revision === 4 || !!v.task?.failed);
  assert.equal(reading.task?.activity, 'search');
  assert.equal(reading.task?.total, 5);
  const reader = requests[2]!;
  assert.deepEqual(reader.worldTools!(), []);
  await assert.rejects(reader.web!.lookup({ query: '超额查询' }), /game-search-unavailable/);
  assert.throws(
    () => reader.inviteReply!.submit({ role: 'product', note: '产品，怎么看？' }),
    /game-invite-unavailable/,
  );
  const cancelled = await f.action(reading, { kind: 'cancel' });
  assert.ok(reader.signal.aborted);
  late.resolve({ value: { note: '过期答复' } });
  assert.equal(cancelled.usage?.team, 7);
  assert.deepEqual(cancelled.messages, start.messages);
  await f.action(cancelled, { kind: 'ask', role: 'assistant', text: '在吗？' });
  const done = await f.wait((v) => !v.task || v.task.failed);
  assert.equal(done.task, null);
  assert.equal(done.usage?.team, 8);
  assert.deepEqual(
    done.messages.map((m) => m.text),
    ['在吗？', '先听听大家的意见'],
  );
});

test('四人会议只用正文回应问候，出错后重开存档只重试中断的员工', worldPackTest, async (t) => {
  const inputs: Parameters<GameModelGateway['request']>[0][] = [];
  const f = await fixture(t, async (req) => {
    inputs.push(req);
    if (inputs.length === 2) throw new Error('game-reply-invalid-tool');
    return { value: { note: '在场回复' + inputs.length } };
  });
  const webCatalog = await directorCatalog();
  const roles = ['assistant', 'product', 'studio', 'growth'] as const;
  let w = await f.run({
    ...directorNewGame,
    webCatalog,
    assignments: roles.map((role) => ({ role, characterId: 'c1', instruction: '' })),
  });
  const { cash, projects, posts } = w;
  await f.action(w, { kind: 'ask', role: 'meeting', text: '都在吗？' });
  w = await f.wait((v) => !!v.task?.failed);
  assert.equal(w.task?.failure, 'format');
  assert.equal(w.task?.role, 'product');
  assert.equal(w.calls, 2);
  await f.restart();
  w = await f.run({ op: 'resume', matchId: w.id, webCatalog });
  assert.equal(w.task?.failure, 'format');
  w = await f.action(w, { kind: 'retry' });
  assert.equal(w.task?.failure, undefined);
  w = await f.wait((v) => !v.task || v.task.failed);
  assert.equal(w.task, null);
  assert.equal(w.calls, 5);
  assert.equal(w.usage!.team, 5);
  assert.equal(w.cash, cash);
  assert.deepEqual(w.projects, projects);
  assert.deepEqual(w.posts, posts);
  assert.deepEqual(
    w.messages.slice(-5).map((m) => m.text),
    ['都在吗？', '在场回复1', '在场回复3', '在场回复4', '在场回复5'],
  );
  for (const req of inputs) {
    assert.ok(req.worldChat && req.singleAttempt);
    assert.deepEqual(req.outputSchema.required, ['note']);
    assert.match(req.prompt, /plugin_0000000000000000_respond/);
    assert.doesNotMatch(req.prompt, /cost=3000|search_world|submit_proposal|"market"|"cash"/);
    assert.ok(!req.web && !req.beginTableReply && !req.submitProposal && !req.publishPost);
  }
  assert.match(inputs[2]!.prompt, /在场回复1/);
  await f.action(w, { kind: 'ask', role: 'assistant', text: '在吗？帮我查一下澄湾的新品' });
  w = await f.wait((v) => !v.task || v.task.failed);
  assert.equal(w.task, null);
  assert.ok(inputs[5]!.web && inputs[5]!.beginTableReply);
});

test('模型请求、配置、超时和未知错误只向玩家提供固定的错误类别', async (t) => {
  const cases = [
    [new Error('private-model-request-failed'), 'request'],
    [new Error('game-model-unavailable'), 'unavailable'],
    [new DOMException('sensitive', 'TimeoutError'), 'timeout'],
    [new Error('sensitive'), undefined],
  ] as const;
  let i = 0;
  const f = await fixture(t, async () => {
    throw cases[i++]![0];
  });
  let w = await f.run({
    op: 'create-match',
    company: '海岛',
    assignments: [{ role: 'assistant', characterId: 'c1', instruction: '' }],
  });
  for (const [, failure] of cases) {
    await f.action(
      w,
      w.task ? { kind: 'retry' } : { kind: 'ask', role: 'assistant', text: '你好' },
    );
    w = await f.wait((v) => !!v.task?.failed);
    assert.equal(w.task?.failure, failure);
    assert.doesNotMatch(JSON.stringify(w), /sensitive/);
  }
  w = await f.action(w, { kind: 'cancel' });
  assert.equal(w.task, null);
  assert.equal(w.calls, cases.length);
});
function assess(prompt: string) {
  const batch = JSON.parse(prompt.split('\n').at(-1)!) as import('./judgements.ts').JudgementBatch;
  return {
    judgements: batch.cases.map((c) => ({
      key: c.key,
      level: 1,
      confidence: 'high',
      audience: '小型影楼',
      evidence: [c.evidence[0]!.id],
      reason: '支持合影',
      review: '同类工具支持合影后复核',
    })),
  };
}

test('第四版未配模型也能完成委托并完整经营一个月，重启不重复支付', worldPackTest, async (t) => {
  const f = await fixture(t, async () => assert.fail('纯本地局'));
  const webCatalog = await directorCatalog();
  let w = await f.run({ ...directorNewGame, assignments: [], webCatalog });
  assert.equal((await f.store.getGameMatch(w.id))!.ruleVersion, 4);
  assert.deepEqual(w.director?.limits, { team: null, world: null, site: null, daily: null });
  const ask = { kind: 'ask', role: 'assistant', text: '帮我花 10 元注册 qimu.top' } as const;
  w = await f.action(w, ask);
  assert.equal(w.delegation!.tickets[0]?.status, 'pending');
  w = await f.action(w, { kind: 'delegate', action: 'authorize', id: 1 });
  assert.equal(w.cash, 100000);
  await f.restart();
  w = await f.run({ op: 'resume', matchId: w.id, webCatalog });
  assert.equal(w.delegation!.tickets[0]?.status, 'authorized');
  w = await f.action(w, { ...ask, text: '帮我花 10 元注册 nope.top' });
  w = await f.action(w, { kind: 'delegate', action: 'authorize', id: 2 });
  w = await f.action(w, { kind: 'delegate', action: 'revoke', id: 2 });
  w = await f.action(w, { kind: 'approve', channel: 'forum', project: 1 });
  const key = randomUUID();
  const day = await f.action(w, { kind: 'advance' }, key);
  assert.deepEqual(await f.action(w, { kind: 'advance' }, key), day);
  assert.equal(day.cash, 90990);
  assert.equal(day.delegation!.tickets[0]?.paid, 10);
  assert.equal(day.delegation!.tickets[1]?.status, 'revoked');
  assert.equal(day.commerce!.hosting.domains.length, 1);
  await assert.rejects(f.action(day, { kind: 'delegate', id: 1, action: 'execute' }), /game-rule/);
  w = day;
  for (let i = 1; i < 30; i++) w = await f.action(w, { kind: 'advance' });
  assert.equal(w.calls, 0);
  assert.equal(w.status, 'active');
  assert.equal(w.day, 31);
  assert.equal(w.market!.reports.length, 30);
  assert.equal(w.director!.judgements[0]!.source, 'local');
  assert.deepEqual(w.usage, { team: 0, world: 0, site: 0, today: 0 });
  await f.restart();
  assert.deepEqual((await f.run({ op: 'get-match', matchId: w.id })).director, w.director);
});

test('第四版各岗隔离，续查消耗当日额度，后岗失败时只恢复未完成的部分', worldPackTest, async (t) => {
  const webCatalog = await directorCatalog();
  const invocations: Parameters<GameModelGateway['request']>[0][] = [];
  const f = await fixture(t, async (input) => {
    invocations.push(input);
    if (invocations.length === 1) {
      await input.web!.lookup({ query: '毕业照' });
    } else if (invocations.length === 2) return { value: { judgements: [] } };
    return { value: assess(input.prompt) };
  });
  let w = await f.run({
    ...directorNewGame,
    assignments: [],
    webCatalog,
    worldModel: analystModel,
  });
  w = await f.action(w, {
    kind: 'director',
    model: analystModel,
    limits: { team: null, world: null, site: null, daily: 3 },
  });
  w = await f.action(w, { kind: 'ask', role: 'assistant', text: '保密计划天马行空' });
  w = await f.action(w, { kind: 'approve', channel: 'forum', project: 1 });
  w = await f.action(w, { kind: 'advance' });
  w = await f.action(w, { kind: 'approve', channel: 'video', project: 2 });
  w = await f.action(w, { kind: 'advance' });
  assert.equal(w.day, 3);
  assert.equal(w.calls, 0);
  const pending = await f.action(w, { kind: 'advance' });
  assert.ok(pending.task?.work);
  w = await f.wait((v) => !!v.task?.failed);
  assert.deepEqual(w.usage, { team: 0, site: 0, world: 3, today: 3 });
  assert.equal(w.day, 3);
  assert.equal(w.director!.judgements.length, 1);
  assert.equal(invocations[0]!.web!.canReadAfterSearch, false);
  assert.equal(invocations[1]!.web, undefined);
  for (const input of invocations) {
    assert.equal(input.singleAttempt, true);
    assert.equal(input.strictSelection, true);
    assert.deepEqual(input.selection, analystModel);
    assert.equal(input.character, undefined);
    assert.equal(input.publishPost, undefined);
    assert.equal(input.submitProposal, undefined);
    assert.doesNotMatch(
      input.prompt,
      /保密计划天马行空|小型影楼|同类工具支持合影后复核|ledger|held|profit/,
    );
  }
  assert.notEqual(invocations[0]!.prompt, invocations[1]!.prompt);
  await f.restart();
  w = await f.run({ op: 'resume', matchId: w.id, webCatalog });
  assert.equal(w.usage!.today, 3);
  await assert.rejects(f.action(w, { kind: 'retry' }), /game-rule/);
  await assert.rejects(
    f.action(w, { kind: 'director', model: null, limits: { team: 100, world: 2, site: 18 } }),
    /game-rule/,
  );
  w = await f.action(w, {
    kind: 'director',
    model: null,
    limits: { team: 100, world: 3, site: 17 },
  });
  assert.ok(w.task?.failed);
  w = await f.action(w, { kind: 'local' });
  assert.equal(w.day, 4);
  assert.deepEqual(
    w.director!.judgements.map((j) => j.source),
    ['model', 'local'],
  );
  assert.deepEqual(w.usage, { team: 0, world: 3, site: 0, today: 0 });
  assert.equal(invocations.length, 2);
});

test('第四版专用委托与独立建站任务隔离，草稿确认发布，调额不借用', worldPackTest, async (t) => {
  const inputs: Parameters<GameModelGateway['request']>[0][] = [];
  const webCatalog = await directorCatalog();
  const f = await fixture(t, async (input) => {
    inputs.push(input);
    return {
      value:
        inputs.length === 1
          ? { accept: true }
          : { title: '我们一起入镜', body: '让毕业季的笑容留在同一张合影里。' },
    };
  });
  let w = await f.run({
    ...directorNewGame,
    webCatalog,
    models: { c1: { profileId: 'studio', offeringId: 'writer' } },
    assignments: [{ role: 'assistant', characterId: 'c1', instruction: '' }],
  });
  const ask = { kind: 'ask', role: 'assistant', text: '帮我花 10 元注册 qimu.top' } as const;
  w = await f.action(w, ask);
  assert.equal(w.task?.work, 'order');
  w = await f.wait((v) => !v.task);
  assert.equal(w.delegation!.tickets[0]?.source, 'model');
  assert.equal(w.cash, 100000);
  w = await f.action(w, { kind: 'delegate', id: 1, action: 'execute' });
  assert.equal(w.cash, 99990);
  w = await f.action(w, { kind: 'approve', channel: 'forum', project: 1 });
  for (let i = 0; i < 3; i++) w = await f.action(w, { kind: 'advance' });
  w = await f.action(w, { ...ask, text: '给《' + w.projects[0]!.title + '》做个官网，先出草稿' });
  assert.equal(w.task?.work, 'build');
  w = await f.wait((v) => !v.task);
  assert.deepEqual(w.usage, { team: 1, world: 0, site: 1, today: 0 });
  assert.equal(inputs.length, 2);
  assert.equal(inputs[0]!.character?.characterId, 'c1');
  assert.equal(inputs[1]!.character, undefined);
  assert.deepEqual(inputs[1]!.selection, { profileId: 'studio', offeringId: 'writer' });
  assert.equal(inputs[1]!.strictSelection, true);
  assert.doesNotMatch(inputs[1]!.prompt, /qimu\.top|委托 #1|99990/);
  assert.equal(inputs[1]!.web, undefined);
  assert.equal(inputs[1]!.publishPost, undefined);
  assert.equal(w.commerce!.hosting.versions.length, 0);
  assert.equal(w.delegation!.drafts[0]?.source, 'model');
  w = await f.action(w, { kind: 'delegate', action: 'publish', id: 1 });
  assert.equal(w.commerce!.hosting.versions.length, 1);
  await assert.rejects(f.action(w, { kind: 'delegate', action: 'publish', id: 1 }), /game-rule/);
  w = await f.action(w, {
    kind: 'director',
    model: null,
    limits: { team: 60, world: 59, site: 1 },
  });
  w = await f.action(w, { ...ask, text: '把官网草稿 #1 的标题改成「毕业合影」' });
  assert.equal(w.delegation!.drafts[1]?.source, 'local');
  assert.equal(w.delegation!.drafts[1]?.title, '毕业合影');
  assert.equal(w.usage!.site, 1);
  assert.equal(inputs.length, 2);
});

test(
  '第四版等待分析期间可以取消，授权未提前花钱，过期回复失效并可更换档案重试',
  worldPackTest,
  async (t) => {
    const webCatalog = await directorCatalog();
    const started = Promise.withResolvers<AbortSignal>();
    const delayed = Promise.withResolvers<{ value: unknown }>();
    const inputs: Parameters<GameModelGateway['request']>[0][] = [];
    const f = await fixture(t, async (req) => {
      inputs.push(req);
      if (inputs.length === 1) {
        started.resolve(req.signal);
        return delayed.promise;
      }
      if (inputs.length === 2) throw new Error('connection unavailable');
      await req.web!.lookup({ query: '毕业照' });
      return { value: assess(req.prompt) };
    });
    let w = await f.run({
      ...directorNewGame,
      assignments: [],
      webCatalog,
      worldModel: analystModel,
    });
    w = await f.action(w, { kind: 'approve', channel: 'video', project: 2 });
    w = await f.action(w, { kind: 'advance' });
    w = await f.action(w, { kind: 'ask', role: 'assistant', text: '帮我花 10 元注册 qimu.top' });
    w = await f.action(w, { kind: 'delegate', action: 'authorize', id: 1 });
    const before = w.cash;
    w = await f.action(w, { kind: 'advance' });
    const signal = await started.promise;
    const model = { ...analystModel, offeringId: 'replacement' };
    const reselect = { kind: 'director', model, limits: w.director!.limits } as const;
    await assert.rejects(f.action(w, reselect), /game-rule/);
    w = await f.action(w, { kind: 'cancel' });
    assert.ok(signal.aborted);
    delayed.resolve({ value: assess(inputs[0]!.prompt) });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(w.cash, before);
    assert.equal(w.director?.judgements.length, 0);
    assert.equal(w.delegation?.tickets[0]?.status, 'authorized');
    await f.action(w, { kind: 'advance' });
    w = await f.wait((v) => !!v.task?.failed);
    assert.equal(w.cash, before);
    assert.equal(w.usage!.world, 2);
    w = await f.action(w, reselect);
    assert.equal(inputs.length, 2);
    await f.action(w, { kind: 'retry' });
    w = await f.wait((v) => !v.task);
    assert.equal(inputs.length, 3);
    assert.deepEqual(inputs[2]?.selection, model);
    assert.equal(inputs[2]?.web?.canReadAfterSearch, true);
    assert.equal(w.day, 3);
    assert.equal(w.delegation!.tickets[0]?.paid, 10);
    assert.equal(w.director!.judgements.length, 1);
    assert.equal(w.usage!.world, 4);
    assert.equal(w.calls, 4);
  },
);

test('新局拒绝缺少内容的请求，旧档拒绝经营指令，损坏存档不影响其他局恢复', async (t) => {
  const f = await fixture(t, async () => assert.fail());
  await assert.rejects(
    f.run({ op: 'create-match', company: '空包', market: true, assignments: [] }),
    /game-invalid-request/,
  );
  await f.store.createGameMatch({
    game: 'limea-world',
    matchId: 'incomplete',
    ruleVersion: 2,
    seats: [{ position: 0, seatId: 'owner', kind: 'user', displayName: '店主' }],
    options: {},
    state: initial('缺损', [], 1),
    now: Date.now(),
  });
  const old = await f.run({ op: 'create-match', company: '旧店', assignments: [] });
  await assert.rejects(f.action(old, { kind: 'buy-license' }), /game-rule/);
  await f.restart();
  const paused = await f.run({ op: 'get-match', matchId: old.id });
  assert.equal(paused.status, 'paused');
  assert.equal(paused.market, undefined);
  await assert.rejects(f.run({ op: 'resume', matchId: 'incomplete' }), /game-invalid-request/);
});

test(
  '经营第三版实包跨重启还原官网与授权，广告、商单和退款按原单落账',
  { skip: !packPaths.length && '指定 LIMEA_WORLD_PACK 验证资源' },
  async (t) => {
    const f = await fixture(t, async () => assert.fail());
    const blob = new Blob([await readFile(packPaths[0]!)]);
    const pack = supportedPacks.find((p) => p.bytes === blob.size)!;
    const webCatalog = await packWebCatalog((await openPack(blob, pack)).files);
    let w = await f.run({
      op: 'create-match',
      company: '澄湾影像',
      market: 'commerce',
      assignments: [],
      webCatalog,
    });
    assert.equal((await f.store.getGameMatch(w.id))!.ruleVersion, 3);
    const price = w.market!.rivals[0]!.price;
    const cmd = { kind: 'shop', action: { op: 'buy', vendor: 'rivalA', price } } as const;
    const key = randomUUID();
    const [purchase, replay] = await Promise.all([f.action(w, cmd, key), f.action(w, cmd, key)]);
    assert.deepEqual(purchase, replay);
    assert.equal(purchase.cash, 100000 - price);
    w = await f.action(purchase, { kind: 'shop', action: { op: 'refund', order: 1 } });
    assert.equal(w.cash, 100000);
    await assert.rejects(
      f.action(w, { kind: 'shop', action: { op: 'refund', order: 1 } }),
      /game-rule/,
    );
    w = await f.action(w, { kind: 'approve', project: 1, channel: 'forum' });
    for (let i = 0; i < 4; i++) w = await f.action(w, { kind: 'advance' });
    const host = 'lemonphoto.top';
    const register = { kind: 'hosting', action: { op: 'register', host, price: 10 } } as const;
    w = await f.action(w, register);
    await assert.rejects(f.action(w, register), /game-rule/);
    w = await f.action(w, {
      kind: 'hosting',
      action: {
        op: 'publish',
        project: 1,
        title: '澄湾合影助手',
        body: '合影里有人眨眼？从连拍里找回那一帧。',
      },
    });
    w = await f.action(w, {
      kind: 'promotion',
      action: 'create',
      channel: 'search',
      project: 1,
      host,
      bid: 3,
      daily: 60,
      total: 180,
      keyword: '合影',
    });
    w = await f.action(w, {
      kind: 'promotion',
      action: 'book',
      project: 1,
      host,
      creator: 'blogA',
    });
    const saved = w.commerce;
    await f.restart();
    w = await f.run({ op: 'resume', matchId: w.id, webCatalog });
    assert.deepEqual(w.commerce, saved);
    for (let i = 5; i <= 30; i++) w = await f.action(w, { kind: 'advance' });
    assert.equal(w.status, 'active');
    assert.equal(w.day, 31);
    assert.equal(
      w.market!.held,
      w.market!.reports.slice(-2).reduce((n, r) => n + r.sales, 0),
    );
    assert.equal(w.calls, 0);
    assert.ok(w.commerce!.promotions.campaigns[1]!.spent > 0);
    assert.doesNotMatch(JSON.stringify(w), /"economy"|"contractors"|"seed"/);
    const db = new DatabaseSync(f.databasePath, { readOnly: true });
    try {
      const summary = db
        .prepare(
          `SELECT SUM(CASE WHEN to_account='company' THEN amount WHEN from_account='company' THEN -amount ELSE 0 END) AS net,
        SUM(kind='promotion') AS ads, SUM(kind='refund' AND reference='software:1') AS refunds
        FROM world_transfers WHERE match_id=?`,
        )
        .get(w.id)!;
      assert.equal(summary.net, (w.cash - 100000) * 100);
      assert.equal(summary.refunds, 1);
      assert.ok(Number(summary.ads) > 0);
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    } finally {
      db.close();
    }
  },
);

test(
  '实包新局锁定内容，恢复后按原单退款，并发提交只扣一次，整局现金与数据库对账',
  { skip: !packPaths.length && '指定 LIMEA_WORLD_PACK 验证资源' },
  async (t) => {
    const f = await fixture(t, async () => assert.fail());
    async function catalog(file: string) {
      const blob = new Blob([await readFile(file)]);
      const pack = supportedPacks.find((p) => p.bytes === blob.size)!;
      const { files } = await openPack(blob, pack);
      return packWebCatalog(files);
    }
    const webCatalog = await catalog(packPaths[0]!);
    let w = await f.run({
      op: 'create-match',
      company: '青柠',
      market: true,
      assignments: [],
      webCatalog,
    });
    assert.doesNotMatch(JSON.stringify(w), /economy|seed|contractors|adBudget|pending|sha256/);
    assert.equal((await f.store.getGameMatch(w.id))!.ruleVersion, 2);
    const purchase = { kind: 'buy-license' } as const;
    const key = randomUUID();
    const [first, replay] = await Promise.all([
      f.action(w, purchase, key),
      f.action(w, purchase, key),
    ]);
    assert.equal(first.cash, 99400);
    assert.deepEqual(first, replay);
    await assert.rejects(f.action(w, { kind: 'advance' }), /game-conflict/);
    w = await f.action(first, { kind: 'ask', role: 'assistant', text: '批准《咔嚓合影》' });
    assert.equal(w.projects[0]?.status, 'active');
    for (let d = 1; d <= 4; d++) w = await f.action(w, { kind: 'advance' });
    assert.ok(w.market!.held > 0);
    const held = w.market!.held;
    await f.restart();
    await assert.rejects(f.run({ op: 'resume', matchId: w.id }), /game-invalid-request/);
    if (packPaths[1]) {
      const other = await catalog(packPaths[1]);
      if (other !== webCatalog)
        await assert.rejects(
          f.run({ op: 'resume', matchId: w.id, webCatalog: other }),
          /game-invalid-request/,
        );
    }
    assert.equal((await f.run({ op: 'get-match', matchId: w.id })).status, 'paused');
    w = await f.run({ op: 'resume', matchId: w.id, webCatalog });
    assert.equal(w.market!.held, held);
    w = await f.action(w, { kind: 'list', project: 1, price: 39, paused: false });
    for (let d = 5; d <= 30; d++) w = await f.action(w, { kind: 'advance' });
    assert.equal(w.status, 'active');
    assert.equal(w.day, 31);
    assert.equal(
      w.market!.held,
      w.market!.reports.slice(-2).reduce((n, r) => n + r.sales, 0),
    );
    assert.equal(w.market!.reports.length, 30);
    assert.equal(w.calls, 0);
    const db = new DatabaseSync(f.databasePath, { readOnly: true });
    try {
      const sum = db
        .prepare(
          `SELECT SUM(CASE WHEN to_account='company' THEN amount WHEN from_account='company' THEN -amount ELSE 0 END) AS net, SUM(kind='license') AS licenses, SUM(kind='project') AS projects FROM world_transfers WHERE match_id=?`,
        )
        .get(w.id)!;
      assert.equal(sum.net, (w.cash - 100000) * 100);
      assert.equal(sum.projects, 1);
      assert.equal(sum.licenses, 1);
      const bad = db
        .prepare(
          `SELECT COUNT(*) AS n FROM world_transfers r JOIN world_transfers s ON s.match_id=r.match_id AND s.transfer_id=r.reference WHERE r.match_id=? AND r.kind='refund' AND (r.day<>s.day+2 OR r.amount<>s.amount OR r.to_account<>s.from_account OR r.from_account<>s.to_account)`,
        )
        .get(w.id);
      assert.equal(bad!.n, 0);
    } finally {
      db.close();
    }
  },
);
test(
  '实包域名和公开投影匹配，按资料包恢复，跨站搜索后能读 AI 公寓作品',
  { skip: !packPaths.length && '指定 LIMEA_WORLD_PACK 验证资源' },
  async (t) => {
    const lookups: { domains: number; results: string; job: string }[] = [];
    const f = await fixture(t, async (req) => {
      assert.ok(req.web);
      const results = await req.web.lookup({ query: '毕业季 修图' });
      const job = await req.web.lookup({ domain: 'job.world', query: '修图' });
      lookups.push({ domains: req.web.directory.size, results, job });
      return { value: output };
    });
    let match: WorldView | undefined;
    for (const file of packPaths) {
      const blob = new Blob([await readFile(file)]);
      const pack = supportedPacks.find((x) => x.bytes === blob.size)!;
      const { files } = await openPack(blob, pack);
      const webCatalog = await packWebCatalog(files);
      const docs = verifiedCatalog(webCatalog);
      assert.equal(docs.length, pack.sites + pack.posts);
      assert.doesNotMatch(webCatalog, /art:|data:image|<script|avatar":/);
      const web = createWebLookup(docs, initial('试点', [], 1), true);
      assert.equal(web.directory.size, pack.sites + 5);
      assert.equal(web.directory.has('aidorms.world'), pack.version >= 2);
      const guide = await readFile('docs/games/limea-world/domains.md', 'utf8');
      for (const [domain, name] of web.directory) {
        assert.ok(guide.includes(domain) && guide.includes(name), domain);
        const data = JSON.parse(web.lookup({ domain }));
        assert.ok(data.results.length, domain);
        assert.ok(data.results.every((item: { domain: string }) => item.domain === domain));
      }
      const fares = JSON.parse(web.lookup({ domain: 'tide.world', query: '票价' })).results[0];
      assert.equal(fares.path, '/');
      assert.match(fares.text, /单程票/);
      assert.match(fares.text, /月票/);
      assert.match(web.lookup({ query: '老吴 Gemini' }), /douying\.world/);
      if (pack.version >= 2) {
        const works = JSON.parse(
          web.lookup({ domain: 'aidorms.world', query: 'DeepSeek' }),
        ).results;
        assert.ok(works.length >= 2);
        assert.equal(new Set(works.map((it: { url: string }) => it.url)).size, works.length);
        const top = JSON.parse(web.lookup({ query: '屋顶电影院' })).results[0];
        assert.equal(top.url, 'aidorms.world/#/work/cinema');
        const body = web.lookup({ domain: top.domain, path: top.path });
        assert.ok(body.length > 1000 && body.length < 5000);
        assert.match(body, /屋顶电影院/);
      }
      if (match) {
        await f.restart();
        match = await f.run({ op: 'resume', matchId: match.id, webCatalog });
      } else {
        match = await f.run({
          op: 'create-match',
          company: '海岛',
          assignments: [{ role: 'assistant', characterId: 'c1', instruction: '' }],
          webCatalog,
        });
      }
      const before = match.calls;
      await f.action(match, {
        kind: 'ask',
        role: 'assistant',
        text: '查查毕业季的修图需求，再看看人才网的报价',
      });
      match = await f.wait((v) => !v.task && v.calls > before);
      const lookup = lookups.at(-1)!;
      assert.equal(lookup.domains, pack.sites + 5);
      assert.equal(match.calls, before + 3);
      if (pack.version >= 3) {
        assert.match(lookup.results, /morningpost\.world/);
        assert.match(lookup.results, /job\.world/);
        assert.match(lookup.job, /毕业季兼职修图师（日结） 8–15 元\/张/);
        assert.match(web.lookup({ query: '宠物防晒衣 退货率' }), /退货率 45%/);
      } else {
        assert.doesNotMatch(lookup.job, /毕业季兼职修图师/);
      }
      assert.doesNotMatch(JSON.stringify(match), /webCatalog|tide\.world/);
    }
  },
);
