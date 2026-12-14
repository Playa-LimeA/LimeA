import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { GameStore, SyncGameStore } from '../../ports/game-store.ts';
import type { ChainView } from '../../../shared/games/draw-guess/chain-view.ts';
import type { MatchView } from '../../../shared/games/draw-guess/view.ts';
import { openDatabase } from '../../../infrastructure/database/open-database.ts';
import { createDrawGuessService, type GameModelGateway } from './match-service.ts';

/** 接龙模式的后台行为：提示词边界、断棒、投票与走查。模型全部由假模型应答。 */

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
}

async function fixture(t: TestContext, reply: (call: Call) => unknown) {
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
      };
      calls.push(call);
      return { value: await reply(call), usage: { inputTokens: 1 } };
    },
  };
  const characters = {
    list: async () => [
      {
        characterId: 'ca',
        revision: 2,
        name: '小葵',
        description: '',
        avatar: null,
        portrait: null,
      },
      {
        characterId: 'cb',
        revision: 1,
        name: '阿杰',
        description: '',
        avatar: null,
        portrait: null,
      },
    ],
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
    service,
    calls,
    advance(seconds: number) {
      clock += seconds * 1000;
    },
  };
}

type Env = Awaited<ReturnType<typeof fixture>>;

const settle = () => new Promise((done) => setTimeout(done, 30));

async function chainOf(env: Env, matchId: string): Promise<ChainView> {
  const response = await env.service.request({ op: 'tick', matchId });
  assert.equal(response.op, 'match');
  const view = (response as { view: MatchView }).view;
  assert.equal(view.mode, 'chain');
  assert.ok(view.chain, '接龙局必须带 chain 块');
  assert.equal(view.round, null, '接龙局没有经典轮次');
  return view.chain;
}

/** 回应后台所有的离屏渲染请求，并把队列跑干净。 */
async function render(env: Env, matchId: string): Promise<number> {
  let answered = 0;
  for (let guard = 0; guard < 20; guard += 1) {
    const chain = await chainOf(env, matchId);
    const request = chain.renderRequests[0];
    if (!request) break;
    assert.ok(request.segments.length > 0, '渲染请求必须带这一棒的画');
    await env.service.request({
      op: 'snapshot',
      matchId,
      requestId: request.requestId,
      image: fakePng(),
    });
    answered += 1;
    await settle();
  }
  return answered;
}

async function createChain(env: Env, laps: 1 | 2 = 1): Promise<string> {
  const created = await env.service.request({
    op: 'create-match',
    characterIds: ['ca', 'cb'],
    drawsEach: laps,
    mode: 'chain',
    banter: 2,
  });
  assert.equal(created.op, 'match');
  return (created as { view: MatchView }).view.id;
}

/** 走完整条链：用户的棒自己提交，角色的棒等假模型。 */
async function playChain(env: Env, matchId: string): Promise<ChainView> {
  let chain = await chainOf(env, matchId);
  await env.service.request({ op: 'choose-word', matchId, choice: 0, clientActionId: 'pick-0001' });
  for (let guard = 0; guard < 30; guard += 1) {
    chain = await chainOf(env, matchId);
    if (chain.phase !== 'chain') break;
    if (chain.mine) {
      const step = chain.current;
      if (chain.myWord !== undefined) {
        await env.service.request({ op: 'save-drawing', matchId, round: step, document: DOCUMENT });
        await env.service.request({
          op: 'submit-drawing',
          matchId,
          step,
          clientActionId: `draw-${step}-00000`,
        });
      } else {
        await env.service.request({ op: 'turn-shown', matchId, step });
        await env.service.request({
          op: 'guess',
          matchId,
          text: '用户猜的词',
          clientActionId: `guess-${step}-0000`,
        });
      }
      continue;
    }
    await render(env, matchId);
    await settle();
  }
  return chain;
}

test('接龙一局：按词作画的提示词里有词，看画猜词的提示词里没有任何词', async (t) => {
  const env = await fixture(t, (call) => {
    if (call.purpose === 'draw') return { strokes: STROKES, say: '我画了' };
    if (call.purpose === 'guess') return { guess: '长颈鹿' };
    if (call.purpose === 'vote') return { like: true, say: '这幅有灵魂' };
    return { silent: true };
  });
  const matchId = await createChain(env);
  const start = await chainOf(env, matchId);
  assert.equal(start.phase, 'choosing');
  assert.equal(start.steps[0]!.seat, 'user', '用户固定第 0 棒');
  assert.equal(start.stepCount % 2, 0);
  assert.ok(start.choices && start.choices.length === 3);

  const after = await playChain(env, matchId);
  assert.equal(after.phase, 'reveal', '链走完进入走查');

  const draws = env.calls.filter((call) => call.purpose === 'draw');
  const guesses = env.calls.filter((call) => call.purpose === 'guess');
  assert.ok(draws.length >= 1 && guesses.length >= 1);
  for (const call of draws) {
    assert.match(call.prompt, /这一棒你来画，题目是“/);
    assert.ok(!call.image, '作画不需要看图');
  }
  for (const call of guesses) {
    assert.ok(call.image, '猜词必须看图');
    assert.doesNotMatch(call.prompt, /题目是/);
    assert.doesNotMatch(call.prompt, /长颈鹿|用户猜的词/, '猜词的提示词里不能出现任何词');
    assert.match(call.prompt, /没有任何提示/);
  }
});

test('走查：原词和每一棒按进度逐步下发，放完才算分', async (t) => {
  const env = await fixture(t, (call) => {
    if (call.purpose === 'draw') return { strokes: STROKES };
    if (call.purpose === 'guess') return { guess: '长颈鹿' };
    if (call.purpose === 'vote') return { like: true, say: '有灵魂' };
    return { silent: true };
  });
  const matchId = await createChain(env);
  await playChain(env, matchId);
  let chain = await chainOf(env, matchId);
  assert.equal(chain.revealAt, 0);
  assert.equal(chain.origin, undefined, '还没推进时连原词都不下发');
  assert.ok(chain.steps.every((step) => step.word === undefined));

  await env.service.request({ op: 'reveal-step', matchId, at: 1 });
  chain = await chainOf(env, matchId);
  assert.ok(chain.origin, '第一步亮原词');
  assert.equal(chain.steps[0]!.word, undefined, '第 0 棒还没放出来');

  await env.service.request({ op: 'reveal-step', matchId, at: 2 });
  chain = await chainOf(env, matchId);
  assert.equal(chain.steps[0]!.word, chain.origin);
  assert.ok(chain.steps[0]!.segments && chain.steps[0]!.segments.length > 0);
  assert.equal(chain.scores, undefined, '没放完不算分');

  // 把投票跑完，再推到最后一步。
  await render(env, matchId);
  await settle();
  await env.service.request({ op: 'reveal-step', matchId, at: chain.revealCount });
  chain = await chainOf(env, matchId);
  assert.equal(chain.phase, 'done');
  assert.ok(chain.scores, '放完才有分数');
  assert.ok(chain.ending);
  assert.equal(typeof chain.complete, 'boolean');
});

test('投票：角色的点评挂在画上，不进实时聊天', async (t) => {
  const env = await fixture(t, (call) => {
    if (call.purpose === 'draw') return { strokes: STROKES };
    if (call.purpose === 'guess') return { guess: '长颈鹿' };
    if (call.purpose === 'vote') return { like: true, say: '这幅画有灵魂' };
    return { silent: true };
  });
  const matchId = await createChain(env);
  await playChain(env, matchId);
  const answered = await render(env, matchId);
  await settle();
  assert.ok(answered > 0, '投票要向界面索取离屏截图');
  const votes = env.calls.filter((call) => call.purpose === 'vote');
  assert.ok(votes.length > 0);
  for (const call of votes) {
    assert.ok(call.image, '投票必须看图');
    assert.doesNotMatch(call.prompt, /题目是|长颈鹿/, '投票提示词里不含任何词');
  }
  // 推到最后一步，点评应当出现在那一幅画上。
  const chain = await chainOf(env, matchId);
  await env.service.request({ op: 'reveal-step', matchId, at: chain.revealCount });
  const final = await chainOf(env, matchId);
  const liked = final.steps.filter((step) => (step.likes?.length ?? 0) > 0);
  assert.ok(liked.length > 0, '有画收到赞');
  assert.ok(
    liked.some((step) => step.likes!.some((like) => like.say === '这幅画有灵魂')),
    '点评挂在画上',
  );
});

test('角色作画两次都失败就断棒，下一棒由系统代答，链继续走', async (t) => {
  const env = await fixture(t, (call) => {
    if (call.purpose === 'draw') throw new Error('model-down');
    if (call.purpose === 'guess') return { guess: '长颈鹿' };
    if (call.purpose === 'vote') return { like: false };
    return { silent: true };
  });
  const matchId = await createChain(env);
  const after = await playChain(env, matchId);
  assert.equal(after.phase, 'reveal', '断棒也要让链走到底');
  const chain = await chainOf(env, matchId);
  await env.service.request({ op: 'reveal-step', matchId, at: chain.revealCount });
  const final = await chainOf(env, matchId);
  const broken = final.steps.filter((step) => step.broken);
  assert.ok(broken.length > 0, '有断棒');
  for (const step of broken) {
    assert.equal(step.segments, undefined, '断棒没有画');
    const next = final.steps[step.index + 1];
    if (next) assert.equal(next.auto, true, '断棒的下一棒由系统代答');
  }
  assert.equal(env.calls.filter((call) => call.purpose === 'draw').length, 2, '每一棒最多重试一次');
});

test('用户的猜棒超时按系统代答，画棒到点按画板现有内容交', async (t) => {
  const env = await fixture(t, (call) => {
    if (call.purpose === 'draw') return { strokes: STROKES };
    if (call.purpose === 'guess') return { guess: '长颈鹿' };
    if (call.purpose === 'vote') return { like: false };
    return { silent: true };
  });
  const matchId = await createChain(env);
  await env.service.request({ op: 'choose-word', matchId, choice: 0, clientActionId: 'pick-0002' });
  // 用户第 0 棒不提交，等到点。
  await env.service.request({ op: 'save-drawing', matchId, round: 0, document: DOCUMENT });
  env.advance(95);
  await settle();
  const chain = await chainOf(env, matchId);
  assert.ok(chain.current > 0, '到点后这一棒自动交出去');
  assert.equal(chain.steps[0]!.done, true);
});

test('经典局不接受接龙专用的动作', async (t) => {
  const env = await fixture(t, () => ({ silent: true }));
  const created = await env.service.request({
    op: 'create-match',
    characterIds: ['ca'],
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

test('同一库里经典局和接龙局并存时，对局列表正常返回', async (t) => {
  const env = await fixture(t, (call) => {
    if (call.purpose === 'draw') return { strokes: STROKES, word: 0 };
    return { silent: true };
  });
  const chainId = await createChain(env);
  const classic = await env.service.request({
    op: 'create-match',
    characterIds: ['ca'],
    drawsEach: 1,
    banter: 0,
  });
  const classicId = (classic as { view: MatchView }).view.id;
  const listed = await env.service.request({ op: 'list-matches' });
  assert.equal(listed.op, 'list-matches');
  const matches = (listed as { matches: { id: string; roundCount: number }[] }).matches;
  assert.equal(matches.length, 2);
  const chainSummary = matches.find((item) => item.id === chainId)!;
  const classicSummary = matches.find((item) => item.id === classicId)!;
  assert.equal(chainSummary.roundCount, 4, '接龙局按总棒数算');
  assert.equal(classicSummary.roundCount, 2, '经典局按轮数算');
});
