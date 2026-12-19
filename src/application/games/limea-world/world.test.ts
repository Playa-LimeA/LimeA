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
import {
  worldRequestSchema,
  type WorldRequest,
  type WorldView,
  type Command,
} from '../../../shared/games/limea-world/world.ts';
import { withTrustedCreateFields } from '../../../main/settings/game-center-models.ts';
import { createWorldService } from './service.ts';
import { initial, plan, resolveTurn } from './rules.ts';
import { materials, prompt, responseFor } from './agents.ts';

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
    run,
    action,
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
test('同一动作重放、过期序号、月结与重开共用真实存档', async (t) => {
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
test('会议暂停后只展示已完成部分，重启不重发，取消撤回未提交的发言', async (t) => {
  const late = Promise.withResolvers<{ value: typeof output }>();
  let calls = 0;
  const f = await fixture(t, async () => (++calls === 1 ? { value: output } : late.promise));
  const start = await f.run({
    op: 'create-match',
    company: '海岛',
    assignments: [
      { role: 'assistant', characterId: 'c1', instruction: '' },
      { role: 'studio', characterId: 'c1', instruction: '' },
    ],
  });
  await f.action(start, { kind: 'ask', role: 'meeting', text: '计划讨论' });
  const pending = await f.wait((v) => v.task?.role === 'studio' && calls === 2);
  assert.deepEqual(
    pending.task?.pendingMessages?.map((m) => m.role),
    ['owner', 'assistant', 'product'],
  );
  await f.run({ op: 'pause', matchId: start.id });
  await f.restart();
  const resumed = await f.run({ op: 'resume', matchId: start.id });
  assert.deepEqual(resumed.task?.pendingMessages, pending.task?.pendingMessages);
  assert.ok(resumed.task?.failed);
  const cancelled = await f.action(resumed, { kind: 'cancel' });
  assert.equal(cancelled.task, null);
  assert.equal(cancelled.messages.length, 0);
  late.resolve({ value: output });
  await new Promise((resolve) => setImmediate(resolve));
  const after = await f.run({ op: 'get-match', matchId: start.id });
  assert.deepEqual(after, cancelled);
  assert.equal(calls, 2);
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
  const resolveDay = (s: ReturnType<typeof initial>, cmd: Command) => {
    if (cmd.kind === 'cancel' || cmd.kind === 'local' || cmd.kind === 'retry') assert.fail();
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
