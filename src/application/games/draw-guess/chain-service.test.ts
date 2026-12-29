import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  drawGuessRequestSchema,
  type DrawGuessRequest,
} from '../../../shared/contracts/game-center.ts';
import type { GameStore, SyncGameStore } from '../../ports/game-store.ts';
import type { ChainView } from '../../../shared/games/draw-guess/chain-view.ts';
import type { MatchView } from '../../../shared/games/draw-guess/view.ts';
import { openDatabase } from '../../../infrastructure/database/open-database.ts';
import { createDrawGuessService, type GameModelGateway } from './match-service.ts';

/** 接龙模式的后台行为：多链同时推进、提示词边界、断棒、投票与走查。模型全部由假模型应答。 */

const migrationsDirectory = resolve('src/infrastructure/database/migrations');

function fakePng(): string {
  const bytes = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12, 'ascii');
  bytes.writeUInt32BE(512, 16);
  bytes.writeUInt32BE(384, 20);
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

const STROKES = [
  { type: 'ellipse', x: 300, y: 200, w: 200, h: 160, color: '#202020', size: 4 },
  { type: 'path', points: [300, 250, 250, 150, 340, 210], color: '#202020', size: 4 },
];

const DOCUMENT = {
  version: 1 as const,
  shapes: [
    {
      id: 'u1',
      kind: 'line' as const,
      x: 10,
      y: 10,
      width: 100,
      height: 80,
      points: [10, 10, 110, 90],
      color: '#202020',
      fill: 'transparent',
      strokeWidth: 4,
    },
  ],
};

interface Call {
  purpose: 'draw' | 'guess' | 'vote' | 'chat';
  character: string;
  prompt: string;
  image: boolean;
  signal: AbortSignal;
}

async function fixture(
  t: TestContext,
  reply: (call: Call) => unknown,
  options: { hold?: boolean } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-draw-chain-'));
  const database = await openDatabase({
    databasePath: join(directory, 'data.sqlite'),
    migrationsDirectory,
  });
  t.after(async () => {
    service.close();
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  });
  const sync = database.store as unknown as SyncGameStore;
  const store = Object.fromEntries(
    (Object.keys(sync) as (keyof SyncGameStore)[])
      .filter((key) => key.includes('Game') || key.includes('DrawGuessWordBank'))
      .map((key) => [
        key,
        async (...args: unknown[]) => (sync[key] as (...a: unknown[]) => unknown)(...args),
      ]),
  ) as unknown as GameStore;
  let clock = 1_000_000;
  const calls: Call[] = [];
  /** hold 为真时调用挂起，直到测试放行或被中止。 */
  const held: (() => void)[] = [];
  const model: GameModelGateway = {
    describe: async () => ({ label: '测试模型', imageInput: true }),
    async request(input) {
      const purpose = input.prompt.includes('这一棒你来画')
        ? 'draw'
        : input.prompt.includes('这一棒你来猜')
          ? 'guess'
          : input.prompt.includes('现在大家一起回看')
            ? 'vote'
            : 'chat';
      const call: Call = {
        purpose,
        character: input.character?.name ?? '',
        prompt: input.prompt,
        image: Boolean(input.image),
        signal: input.signal,
      };
      calls.push(call);
      if (options.hold)
        await new Promise<void>((done, fail) => {
          held.push(done);
          input.signal.addEventListener('abort', () =>
            fail(Object.assign(new Error('aborted'), { name: 'AbortError' })),
          );
        });
      return { value: await reply(call), usage: { inputTokens: 1 } };
    },
  };
  const characters = {
    list: async () =>
      ['小葵', '阿杰', '米拉', '小雪', '大树', '小虎', '小安', '泡泡', '月月'].map(
        (name, index) => ({
          characterId: `c${index}`,
          revision: 1,
          name,
          description: '',
          avatar: null,
          portrait: null,
        }),
      ),
  };
  const service = createDrawGuessService({
    store,
    characters,
    model,
    emit: () => undefined,
    now: () => clock,
    random: () => 0.42,
  });
  return {
    service: {
      request: (input: DrawGuessRequest) => service.request(drawGuessRequestSchema.parse(input)),
    },
    calls,
    held,
    advance(seconds: number) {
      clock += seconds * 1000;
    },
  };
}

type Env = Awaited<ReturnType<typeof fixture>>;

const settle = () => new Promise((done) => setTimeout(done, 30));

async function viewOf(env: Env, matchId: string): Promise<MatchView> {
  const response = await env.service.request({ op: 'tick', matchId });
  assert.equal(response.op, 'match');
  return (response as { view: MatchView }).view;
}

async function chainOf(env: Env, matchId: string): Promise<ChainView> {
  const view = await viewOf(env, matchId);
  assert.equal(view.mode, 'chain');
  assert.ok(view.chain, '接龙局必须带 chain 块');
  assert.equal(view.round, null, '接龙局没有经典轮次');
  return view.chain;
}

/** 回应后台所有的离屏渲染请求。返回回应了几张。 */
async function render(env: Env, matchId: string, skip = 0): Promise<string[]> {
  const answered: string[] = [];
  let skipped = 0;
  for (let guard = 0; guard < 40; guard += 1) {
    const chain = await chainOf(env, matchId);
    const request = chain.renderRequests.find((item) => !answered.includes(item.requestId));
    if (!request) break;
    assert.ok(request.segments.length > 0, '渲染请求必须带这一棒的画');
    answered.push(request.requestId);
    if (skipped < skip) {
      skipped += 1;
      continue;
    }
    await env.service.request({
      op: 'snapshot',
      matchId,
      requestId: request.requestId,
      image: fakePng(),
    });
    await settle();
  }
  return answered;
}

async function createChain(env: Env, characterIds = ['c0', 'c1', 'c2']): Promise<string> {
  const created = await env.service.request({
    op: 'create-match',
    characterIds,
    drawsEach: 1,
    mode: 'chain',
    banter: 2,
  });
  assert.equal(created.op, 'match');
  return (created as { view: MatchView }).view.id;
}

/** 走完整局：用户的棒自己交，角色的棒等假模型。 */
async function playChain(env: Env, matchId: string): Promise<ChainView> {
  await env.service.request({ op: 'choose-word', matchId, choice: 0, clientActionId: 'pick-0001' });
  let chain = await chainOf(env, matchId);
  for (let guard = 0; guard < 60 && chain.phase === 'rounds'; guard += 1) {
    const task = chain.task;
    if (task && !task.done) {
      if (task.kind === 'draw') {
        await env.service.request({
          op: 'save-drawing',
          matchId,
          round: task.key,
          document: DOCUMENT,
        });
        await env.service.request({
          op: 'submit-drawing',
          matchId,
          step: task.key,
          clientActionId: `draw-${task.key}-00000`,
        });
      } else {
        await env.service.request({ op: 'turn-shown', matchId, step: task.key });
        await env.service.request({
          op: 'guess',
          matchId,
          text: '用户猜的词',
          clientActionId: `guess-${task.key}-0000`,
        });
      }
    }
    await settle();
    await render(env, matchId);
    await settle();
    chain = await chainOf(env, matchId);
  }
  return chain;
}

const reply = (call: Call) => {
  if (call.purpose === 'draw') return { strokes: STROKES, say: '我画了' };
  if (call.purpose === 'guess') return { guess: '长颈鹿' };
  if (call.purpose === 'vote') return { like: true, say: '这幅有灵魂' };
  return { silent: true };
};

test('4 人接龙：每一轮所有链同时推进，猜出的词交给下一轮画', async (t) => {
  const env = await fixture(t, reply);
  const matchId = await createChain(env);
  const start = await chainOf(env, matchId);
  assert.equal(start.phase, 'choosing');
  assert.equal(start.rounds, 4);
  assert.equal(start.chains.length, 4);
  assert.equal(start.progress.length, 4, '每个人这一轮都有一棒');
  await settle();
  assert.equal(
    env.calls.filter((call) => call.purpose === 'draw').length,
    3,
    '用户选词时三位角色第 0 轮已经开画',
  );

  const after = await playChain(env, matchId);
  assert.equal(after.phase, 'reveal', '所有链走完进入走查');
  const draws = env.calls.filter((call) => call.purpose === 'draw');
  const guesses = env.calls.filter((call) => call.purpose === 'guess');
  // 16 棒里用户 4 棒，角色 12 棒，画猜各半。
  assert.equal(draws.length, 6);
  assert.equal(guesses.length, 6);
  assert.ok(
    draws.some((call) => call.prompt.includes('题目是“长颈鹿”')),
    '角色猜出的词交给下一轮去画',
  );
  assert.ok(
    draws.some((call) => call.prompt.includes('题目是“用户猜的词”')),
    '用户猜出的词交给下一轮去画',
  );
  for (const call of guesses) {
    assert.ok(call.image, '猜词必须看图');
    assert.doesNotMatch(call.prompt, /题目是|长颈鹿|用户猜的词/, '猜词的提示词里不能出现任何词');
    assert.match(call.prompt, /没有任何提示/);
  }
});

test('十人接龙：满员排队时暂停，恢复后走完一百棒并给最后一幅画投票', async (t) => {
  const options = { hold: true };
  const env = await fixture(t, reply, options);
  const ids = Array.from({ length: 9 }, (_, i) => `c${i}`);
  const matchId = await createChain(env, ids);
  await settle();
  assert.equal(env.calls.length, 5, '九人开画时最多五个调用在途');
  await env.service.request({ op: 'pause', matchId });
  assert.ok(env.calls.every((call) => call.signal.aborted));
  options.hold = false;
  await env.service.request({ op: 'resume', matchId });
  const chain = await playChain(env, matchId);
  assert.equal(chain.phase, 'reveal');
  assert.equal(chain.revealCount, 120);
  const calls = env.calls.filter((call) => !call.signal.aborted);
  assert.equal(calls.filter((call) => call.purpose === 'draw').length, 45);
  assert.equal(calls.filter((call) => call.purpose === 'guess').length, 45);
  await env.service.request({ op: 'reveal-step', matchId, at: 118 });
  await env.service.request({ op: 'vote', matchId, step: 98, clientActionId: 'vote-0098' });
  await env.service.request({ op: 'reveal-step', matchId, at: chain.revealCount });
  const final = await chainOf(env, matchId);
  assert.equal(final.phase, 'done');
  assert.deepEqual(final.myVotes, [98]);
  assert.equal(Object.keys(final.scores!).length, 10);
  const steps = final.chains.flatMap((line) => line.steps);
  assert.equal(steps.length, 100);
  assert.ok(steps.every((step) => step.done && !step.auto && !step.broken && !step.blank));
  assert.equal(steps[91]?.seat, 'user');
  assert.ok(steps[82]?.segments?.length);
});

test('开局最多九位角色，棒号不能超过 99', () => {
  const create = { op: 'create-match', drawsEach: 1, banter: 0 };
  const ids = Array.from({ length: 10 }, (_, i) => `c${i}`);
  for (const mode of ['classic', 'chain']) {
    assert.ok(
      drawGuessRequestSchema.safeParse({ ...create, mode, characterIds: ids.slice(0, 9) }).success,
    );
    assert.ok(!drawGuessRequestSchema.safeParse({ ...create, mode, characterIds: ids }).success);
  }
  const turn = { op: 'turn-shown', matchId: 'full' };
  assert.ok(drawGuessRequestSchema.safeParse({ ...turn, step: 99 }).success);
  assert.ok(!drawGuessRequestSchema.safeParse({ ...turn, step: 100 }).success);
});

test('视图裁剪：进行中只下发用户自己的任务，不含别的链的词', async (t) => {
  const env = await fixture(t, reply);
  const matchId = await createChain(env);
  await env.service.request({ op: 'choose-word', matchId, choice: 0, clientActionId: 'pick-0002' });
  const view = await viewOf(env, matchId);
  const chain = view.chain!;
  assert.equal(chain.phase, 'rounds');
  assert.ok(chain.task?.word, '用户这一棒有自己要画的词');
  for (const line of chain.chains) {
    assert.equal(line.origin, undefined, '进行中不下发原词');
    for (const step of line.steps) {
      assert.equal(step.word, undefined, '进行中不下发任何一棒的词');
      assert.equal(step.segments, undefined);
    }
  }
  const text = JSON.stringify({
    ...view,
    chain: { ...chain, task: undefined, renderRequests: [] },
  });
  assert.doesNotMatch(text, new RegExp(chain.task!.word!), '自己的词也只在任务里出现');
});

test('走查：一条链一条链地放，放到哪一棒才下发哪一棒，放完才算分', async (t) => {
  const env = await fixture(t, reply);
  const matchId = await createChain(env);
  await playChain(env, matchId);
  let chain = await chainOf(env, matchId);
  assert.equal(chain.revealCount, 4 * 6);
  assert.equal(chain.chains[0]!.origin, undefined);

  await env.service.request({ op: 'reveal-step', matchId, at: 1 });
  chain = await chainOf(env, matchId);
  assert.ok(chain.chains[0]!.origin, '第一步亮第 0 条链的原词');
  assert.equal(chain.chains[0]!.steps[0]!.word, undefined);
  assert.equal(chain.chains[1]!.origin, undefined, '第 1 条链还没放到');

  await env.service.request({ op: 'reveal-step', matchId, at: 2 });
  chain = await chainOf(env, matchId);
  assert.ok(chain.chains[0]!.steps[0]!.segments?.length, '放到第 0 棒才下发画');
  assert.equal(chain.scores, undefined, '没放完不算分');

  await render(env, matchId);
  await settle();
  await env.service.request({ op: 'reveal-step', matchId, at: chain.revealCount });
  chain = await chainOf(env, matchId);
  assert.equal(chain.phase, 'done');
  assert.ok(chain.scores);
  assert.ok(chain.chains.every((line) => line.ending && typeof line.complete === 'boolean'));
});

test('投票：角色的点评挂在画上，不进实时聊天，提示词里不含词', async (t) => {
  const env = await fixture(t, reply);
  const matchId = await createChain(env);
  await playChain(env, matchId);
  const answered = await render(env, matchId);
  await settle();
  // 每幅画在猜词那一轮已经截过图，投票直接复用，不用再向界面要。
  assert.ok(!answered.some((id) => id.startsWith('v:')), '投票复用猜词时的截图');
  const votes = env.calls.filter((call) => call.purpose === 'vote');
  // 8 幅画：用户 2 幅各被 3 位角色投，角色 6 幅各被 2 位投，共 18 次。
  assert.equal(votes.length, 18);
  for (const call of votes) {
    assert.ok(call.image);
    assert.doesNotMatch(call.prompt, /题目是|长颈鹿|用户猜的词/);
  }
  const before = await chainOf(env, matchId);
  assert.ok(!before.feed.some((entry) => entry.kind === 'chat' && entry.text === '这幅有灵魂'));
  await env.service.request({ op: 'reveal-step', matchId, at: before.revealCount });
  const final = await chainOf(env, matchId);
  const liked = final.chains.flatMap((line) => line.steps).filter((step) => step.likes?.length);
  assert.ok(liked.some((step) => step.likes!.some((like) => like.say === '这幅有灵魂')));
});

test('断棒：角色画失败两次，这条链下一轮代答，其他链照常', async (t) => {
  let failed = false;
  const env = await fixture(t, (call) => {
    // 只让小葵第 0 轮的那一幅画失败。
    if (call.purpose === 'draw' && call.character === '小葵' && !failed) {
      if (
        env.calls.filter((item) => item.purpose === 'draw' && item.character === '小葵').length >= 2
      )
        failed = true;
      throw new Error('model-down');
    }
    return reply(call);
  });
  const matchId = await createChain(env);
  await playChain(env, matchId);
  const chain = await chainOf(env, matchId);
  await env.service.request({ op: 'reveal-step', matchId, at: chain.revealCount });
  const final = await chainOf(env, matchId);
  const steps = final.chains.flatMap((line) => line.steps);
  const broken = steps.filter((step) => step.broken);
  assert.equal(broken.length, 1, '只有一棒断了');
  const next = final.chains[broken[0]!.chain]!.steps[broken[0]!.round + 1]!;
  assert.equal(next.auto, true, '断棒的下一棒由系统代答');
  assert.ok(
    steps.filter((step) => step.kind === 'draw' && !step.broken).every((step) => step.segments),
  );
});

test('暂停：同一轮在途的调用全部中止，恢复后重发', async (t) => {
  const env = await fixture(t, reply, { hold: true });
  const matchId = await createChain(env);
  await settle();
  const inFlight = env.calls.filter((call) => call.purpose === 'draw');
  assert.equal(inFlight.length, 3, '三位角色同时在画');
  await env.service.request({ op: 'pause', matchId });
  await settle();
  assert.ok(
    inFlight.every((call) => call.signal.aborted),
    '暂停后全部中止',
  );
  await env.service.request({ op: 'resume', matchId });
  await settle();
  assert.equal(
    env.calls.filter((call) => call.purpose === 'draw').length,
    6,
    '恢复后三幅画重新发起',
  );
  for (const done of env.held.splice(0)) done();
  await settle();
  const chain = await chainOf(env, matchId);
  assert.ok(
    chain.progress.filter((item) => item.seat !== 'user').every((item) => item.done),
    '重发的结果正常落库，中止的那批不会重复计入',
  );
});

test('截图重试：第一次截图没回，重试换了新的编号', async (t) => {
  const env = await fixture(t, reply);
  const matchId = await createChain(env);
  await env.service.request({ op: 'choose-word', matchId, choice: 0, clientActionId: 'pick-0003' });
  await env.service.request({ op: 'save-drawing', matchId, round: 0, document: DOCUMENT });
  await env.service.request({
    op: 'submit-drawing',
    matchId,
    step: 0,
    clientActionId: 'draw-0-00000',
  });
  await settle();
  let chain = await chainOf(env, matchId);
  assert.equal(chain.round, 1, '第 0 轮交齐');
  const first = chain.renderRequests.map((item) => item.requestId);
  assert.ok(first.length > 0);
  env.advance(9);
  chain = await chainOf(env, matchId);
  const second = chain.renderRequests.map((item) => item.requestId);
  assert.ok(second.length > 0, '超时后重新索取');
  assert.ok(
    second.every((id) => !first.includes(id)),
    '重试换了新的编号，界面不会当成发过的',
  );
  assert.ok(second.every((id) => id.endsWith(':2')));
});

test('同一库里经典局和接龙局并存时，对局列表正常返回', async (t) => {
  const env = await fixture(t, (call) => {
    if (call.purpose === 'draw') return { strokes: STROKES, word: 0 };
    return { silent: true };
  });
  const chainId = await createChain(env);
  const classic = await env.service.request({
    op: 'create-match',
    characterIds: ['c0'],
    drawsEach: 1,
    banter: 0,
  });
  const classicId = (classic as { view: MatchView }).view.id;
  const listed = await env.service.request({ op: 'list-matches' });
  const matches = (listed as { matches: { id: string; roundCount: number }[] }).matches;
  assert.equal(matches.length, 2);
  assert.equal(matches.find((item) => item.id === chainId)!.roundCount, 4, '接龙局按轮数算');
  assert.equal(matches.find((item) => item.id === classicId)!.roundCount, 2, '经典局按轮数算');
});

test('经典局不接受接龙专用的动作', async (t) => {
  const env = await fixture(t, () => ({ silent: true }));
  const created = await env.service.request({
    op: 'create-match',
    characterIds: ['c0'],
    drawsEach: 1,
    banter: 0,
  });
  const matchId = (created as { view: MatchView }).view.id;
  await assert.rejects(
    env.service.request({ op: 'vote', matchId, step: 0, clientActionId: 'vote-00001' }),
    /game-invalid-request/,
  );
  const view = ((await env.service.request({ op: 'get-match', matchId })) as { view: MatchView })
    .view;
  assert.equal(view.mode, 'classic');
  assert.equal(view.chain, undefined);
});
