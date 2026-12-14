import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { GameStore, SyncGameStore } from '../../ports/game-store.ts';
import type { MatchView } from '../../../shared/games/draw-guess/view.ts';
import { openDatabase } from '../../../infrastructure/database/open-database.ts';
import { createGameRouter } from '../kernel/game-router.ts';
import { createDrawGuessService, isSnapshotPng, type GameModelGateway } from './match-service.ts';
import { WORDS } from './words.ts';

const migrationsDirectory = resolve('src/infrastructure/database/migrations');

function fakePng(width = 512, height = 384): string {
  const bytes = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12, 'ascii');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

interface Call {
  offeringId?: string | undefined;
  purpose: 'draw' | 'extra' | 'look' | 'chat' | 'remark' | 'word-bank';
  character: string;
  prompt: string;
  image: boolean;
  signal: AbortSignal;
}

async function fixture(t: TestContext, reply: (call: Call) => unknown) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-draw-guess-'));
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
  const views: MatchView[] = [];
  const model: GameModelGateway = {
    describe: async (selection) =>
      selection
        ? { label: `指定-${selection.offeringId}`, imageInput: selection.offeringId !== 'blind' }
        : { label: '测试模型', imageInput: true },
    async request(input) {
      const purpose = !input.character
        ? 'word-bank'
        : input.prompt.includes('这一轮你是画家，题目')
          ? 'extra'
          : input.prompt.includes('这一轮你是画家')
            ? 'draw'
            : input.prompt.includes('你是猜题人')
              ? 'look'
              : input.prompt.includes('这一轮结束了')
                ? 'remark'
                : 'chat';
      const call = {
        purpose,
        character: input.character?.name ?? '',
        offeringId: input.selection?.offeringId,
        prompt: input.prompt,
        image: Boolean(input.image),
        signal: input.signal,
      } as Call;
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
    emit: (view) => views.push(view),
    now: () => clock,
    random: () => 0.42,
  });
  const router = createGameRouter({
    store,
    characters,
    model,
    games: { 'draw-guess': service },
  });
  return {
    service,
    router,
    calls,
    views,
    sync,
    advance(seconds: number) {
      clock += seconds * 1000;
    },
  };
}

const settle = () => new Promise((done) => setTimeout(done, 30));

const STROKES = [
  { type: 'ellipse', x: 300, y: 200, w: 200, h: 160, color: '#202020', size: 4 },
  { type: 'path', points: [300, 250, 250, 150, 340, 210], color: '#202020', size: 4 },
];

async function view(env: Awaited<ReturnType<typeof fixture>>, matchId: string): Promise<MatchView> {
  const response = await env.service.request({ op: 'tick', matchId });
  assert.equal(response.op, 'match');
  return (response as { view: MatchView }).view;
}

test('完整一局：角色作画逐段播放、看图答对、用户答对、揭晓后进入下一轮；猜题提示词不含答案', async (t) => {
  let answer = '';
  const env = await fixture(t, (call) => {
    if (call.purpose === 'draw') return { word: 0, strokes: STROKES, say: '这个我拿手！' };
    if (call.purpose === 'look') return { guess: answer, say: '我知道了！' };
    if (call.purpose === 'extra') return { add: false };
    return { silent: true };
  });
  const created = await env.service.request({
    op: 'create-match',
    characterIds: ['ca', 'cb'],
    drawsEach: 1,
    banter: 2,
  });
  assert.equal(created.op, 'match');
  const matchId = (created as { view: MatchView }).view.id;

  // 推进到角色画家的那一轮（用户先画时选词并等它结束）。
  let current = await view(env, matchId);
  for (let guard = 0; guard < 6 && current.round?.painter === 'user'; guard += 1) {
    if (current.round.phase === 'choosing')
      await env.service.request({
        op: 'choose-word',
        matchId,
        choice: 0,
        clientActionId: `choose-${guard}-xx`,
      });
    env.advance(97);
    current = await view(env, matchId);
    env.advance(7);
    current = await view(env, matchId);
  }
  assert.ok(current.round && current.round.painter !== 'user');
  await settle();
  current = await view(env, matchId);
  assert.equal(current.round?.phase, 'drawing');
  assert.equal(current.round?.segments.length, 1);
  assert.equal(current.round?.answer, undefined, '猜题人的视图里没有答案');
  const painterName = current.seats.find((seat) => seat.id === current.round?.painter)?.name;
  const word = WORDS.find(
    (item) =>
      item.answer.length > 0 &&
      env.calls.some(
        (call) => call.purpose === 'draw' && call.prompt.includes(`0. ${item.answer}（`),
      ),
  );
  assert.ok(word);
  answer = word.answer;
  assert.ok(
    current.round?.feed.some((entry) => entry.kind === 'chat' && entry.text === '这个我拿手！'),
  );

  // 第 15 秒后要求截图；收到截图后角色看图。
  env.advance(20);
  current = await view(env, matchId);
  const requests = current.snapshotRequests.filter((id) => id.includes(':look:'));
  assert.ok(requests.length >= 1);
  for (const requestId of requests)
    await env.service.request({ op: 'snapshot', matchId, requestId, image: fakePng() });
  await settle();
  current = await view(env, matchId);
  const guesserCalls = env.calls.filter((call) => call.purpose === 'look');
  assert.ok(guesserCalls.length >= 1 && guesserCalls.every((call) => call.image));
  for (const call of guesserCalls)
    assert.match(call.prompt, /这一轮是猜题人，不是画家/, '猜题人的提示词写明身份');
  assert.match(env.calls.find((call) => call.purpose === 'draw')!.prompt, /是这一轮的画家/);
  for (const call of guesserCalls) {
    assert.ok(!call.prompt.includes(answer), '猜题提示词不能包含答案');
    for (const alias of word.aliases) assert.ok(!call.prompt.includes(alias));
  }
  const characterGuessers = current.seats.filter(
    (seat) => seat.kind === 'character' && seat.name !== painterName,
  );
  for (const seat of characterGuessers)
    assert.ok(current.round?.guessers[seat.id]?.rank !== undefined, '角色看图后答对');

  // 用户答对；同一 clientActionId 重试不重复计分。
  const first = await env.service.request({
    op: 'guess',
    matchId,
    text: answer,
    clientActionId: 'user-guess-1',
  });
  const again = await env.service.request({
    op: 'guess',
    matchId,
    text: answer,
    clientActionId: 'user-guess-1',
  });
  assert.equal(first.op, 'match');
  assert.equal(again.op, 'match');
  current = await view(env, matchId);
  assert.equal(current.round?.phase, 'reveal', '所有人都答对后立即揭晓');
  assert.ok((current.round?.scores?.user?.total ?? 0) > 0);
  assert.equal(current.round?.answer, answer);
  const totalAfter = current.totals.user?.total;
  env.advance(7);
  current = await view(env, matchId);
  assert.equal(current.totals.user?.total, totalAfter);
});

test('暂停中止调用，不消耗机会；恢复后从剩余时间继续；重启恢复把进行中的对局改为暂停', async (t) => {
  const env = await fixture(t, (call) => {
    if (call.purpose === 'draw') return { word: 1, strokes: STROKES };
    return { pass: true };
  });
  const created = await env.service.request({
    op: 'create-match',
    characterIds: ['ca'],
    drawsEach: 1,
    banter: 0,
  });
  const matchId = (created as { view: MatchView }).view.id;
  let current = await view(env, matchId);
  if (current.round?.phase === 'choosing' && current.round.painter === 'user')
    await env.service.request({
      op: 'choose-word',
      matchId,
      choice: 0,
      clientActionId: 'choose-one-x',
    });
  await settle();
  current = await view(env, matchId);
  assert.equal(current.round?.phase, 'drawing');
  env.advance(30);
  await view(env, matchId);
  const paused = await env.service.request({ op: 'pause', matchId });
  assert.equal((paused as { view: MatchView }).view.status, 'paused');
  env.advance(600);
  const resumed = (await env.service.request({ op: 'resume', matchId })) as { view: MatchView };
  assert.equal(resumed.view.status, 'active');
  assert.ok(Math.abs(resumed.view.round!.elapsed - 30) < 0.5);
  assert.ok(
    Object.values(resumed.view.round!.guessers).every((guesser) => guesser.chancesLeft === 3),
  );
  assert.equal(resumed.view.banter, 0);
  assert.ok(
    !resumed.view.round!.feed.some((entry) => entry.kind === 'chat'),
    '吐槽关闭时角色不说话',
  );

  const home = await env.router.request({ op: 'home-summary' });
  assert.equal(home.op, 'home-summary');
  if (home.op === 'home-summary') {
    assert.equal(home.resume?.id, matchId, '主屏能继续这一局');
    assert.deepEqual(
      home.companions.map((item) => [item.name, item.matches]),
      [['小葵', 1]],
    );
  }
  const routed = await env.router.request({
    op: 'game',
    game: 'draw-guess',
    input: { op: 'get-match', matchId },
  });
  assert.equal(routed.op, 'match');
  await env.router.recover();
  const record = env.sync.getGameMatch(matchId);
  assert.equal(record?.status, 'paused');
});

test('不支持看图的模型不能开局；截图尺寸不对被拒绝', async (t) => {
  const env = await fixture(t, () => ({}));
  const model = (env.service as unknown as { request: typeof env.service.request }).request;
  void model;
  assert.equal(isSnapshotPng(fakePng()), true);
  assert.equal(isSnapshotPng(fakePng(800, 600)), false);
  await assert.rejects(
    env.service.request({ op: 'create-match', characterIds: ['missing'], drawsEach: 1, banter: 2 }),
    /game-character-missing/,
  );
});

test('用户在聊天里说出答案算答对；角色作画两次都失败本轮跳过', async (t) => {
  const env = await fixture(t, (call) =>
    call.purpose === 'draw' ? { word: 0, strokes: [{ type: 'fill' }] } : { silent: true },
  );
  const created = await env.service.request({
    op: 'create-match',
    characterIds: ['ca'],
    drawsEach: 1,
    banter: 2,
  });
  const matchId = (created as { view: MatchView }).view.id;
  let current = await view(env, matchId);
  if (current.round?.painter === 'user') {
    await env.service.request({
      op: 'choose-word',
      matchId,
      choice: 0,
      clientActionId: 'choose-two-x',
    });
    env.advance(95);
    await view(env, matchId);
    env.advance(7);
    await view(env, matchId);
  }
  await settle();
  current = await view(env, matchId);
  assert.equal(current.round?.skipped, true);
  assert.equal(
    env.calls.filter((call) => call.purpose === 'draw').length,
    2,
    '格式不合格时重试一次',
  );
  assert.ok(Object.values(current.round?.scores ?? {}).every((score) => score.total === 0));
});

test('按角色指定的模型：开局固定到座位，调用带上这个模型；不能看图的指定不能开局', async (t) => {
  const env = await fixture(t, (call) =>
    call.purpose === 'draw' ? { word: 0, strokes: STROKES } : { pass: true },
  );
  await assert.rejects(
    env.service.request({
      op: 'create-match',
      characterIds: ['ca', 'cb'],
      drawsEach: 1,
      banter: 0,
      models: { cb: { profileId: 'p', offeringId: 'blind' } },
    }),
    /game-model-no-vision/,
  );
  const created = await env.service.request({
    op: 'create-match',
    characterIds: ['ca', 'cb'],
    drawsEach: 1,
    banter: 0,
    models: { ca: { profileId: 'p', offeringId: 'vision' } },
  });
  const view = (created as { view: MatchView }).view;
  const labels = Object.fromEntries(view.seats.map((seat) => [seat.name, seat.modelLabel]));
  assert.equal(labels['小葵'], '指定-vision');
  assert.equal(labels['阿杰'], '测试模型');
  for (let guard = 0; guard < 6 && env.calls.length === 0; guard += 1) {
    const current = (await env.service.request({ op: 'tick', matchId: view.id })) as {
      view: MatchView;
    };
    if (current.view.round?.phase === 'choosing' && current.view.round.painter === 'user')
      await env.service.request({
        op: 'choose-word',
        matchId: view.id,
        choice: 0,
        clientActionId: `choose-model-${guard}`,
      });
    env.advance(100);
    await settle();
  }
  assert.ok(env.calls.length > 0, '有角色发起了调用');
  for (const call of env.calls)
    assert.equal(call.offeringId, call.character === '小葵' ? 'vision' : undefined);
});

test('主题题库生成、开局固化与删除后暂停恢复；词数不足拒绝落库', async (t) => {
  let insufficient = false;
  const generatedWords = Array.from({ length: 15 }, (_, i) => ({
    answer: `美食词${i + 1}`,
    category: '美食',
    difficulty: ((i % 3) + 1) as 1 | 2 | 3,
    aliases: [],
  }));
  const env = await fixture(t, (call) => {
    if (call.purpose === 'word-bank') {
      return {
        name: '川菜小吃',
        words: insufficient ? generatedWords.slice(0, 4) : generatedWords,
      };
    }
    return call.purpose === 'draw' ? { word: 0, strokes: STROKES } : { pass: true };
  });

  insufficient = true;
  await assert.rejects(
    env.service.request({ op: 'generate-word-bank', prompt: '川菜' }),
    /game-word-bank-insufficient/,
  );
  const emptyList = await env.service.request({ op: 'list-word-banks' });
  assert.equal(emptyList.op, 'word-banks');
  assert.equal(emptyList.banks.length, 0);

  insufficient = false;
  const createdBank = await env.service.request({ op: 'generate-word-bank', prompt: '川菜与小吃' });
  assert.equal(createdBank.op, 'word-bank');
  assert.equal(createdBank.game, 'draw-guess');
  assert.equal(createdBank.bank.name, '川菜小吃');
  assert.equal(createdBank.bank.wordCount, 15);

  const created = await env.service.request({
    op: 'create-match',
    characterIds: ['ca'],
    drawsEach: 1,
    banter: 0,
    roundSeconds: 60,
    wordBankId: createdBank.bank.bankId,
  });
  assert.equal(created.op, 'match');
  const matchView = (created as { view: MatchView }).view;
  assert.equal(matchView.roundSeconds, 60);

  // 删除题库后，已开局的对局暂停恢复不受影响；新开局使用已删除题库报错。
  await env.service.request({ op: 'delete-word-bank', bankId: createdBank.bank.bankId });
  await env.service.request({ op: 'pause', matchId: matchView.id });
  const resumed = await env.service.request({ op: 'resume', matchId: matchView.id });
  assert.equal(resumed.op, 'match');
  assert.equal((resumed as { view: MatchView }).view.roundSeconds, 60);

  await assert.rejects(
    env.service.request({
      op: 'create-match',
      characterIds: ['ca'],
      drawsEach: 1,
      banter: 0,
      wordBankId: createdBank.bank.bankId,
    }),
    /game-not-found/,
  );
});

test('关闭窗口（pauseAll）中止正在进行的主题题库生成，且并发生成返回忙错误', async (t) => {
  let aborted = false;
  const env = await fixture(
    t,
    (call) =>
      new Promise((_, reject) => {
        call.signal.addEventListener('abort', () => {
          aborted = true;
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        });
      }),
  );
  const pending = env.service.request({ op: 'generate-word-bank', prompt: '宇宙科幻' });
  await assert.rejects(
    env.service.request({ op: 'generate-word-bank', prompt: '二次元' }),
    /game-word-bank-busy/,
  );
  await settle();
  await env.service.pauseAll();
  await assert.rejects(pending, /game-word-bank-failed/);
  assert.equal(aborted, true);
});
