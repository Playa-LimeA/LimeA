import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { GameStore, SyncGameStore } from '../../ports/game-store.ts';
import type { MysteryMatchView } from '../../../shared/games/mystery-script/view.ts';
import { openDatabase } from '../../../infrastructure/database/open-database.ts';
import type { GameModelGateway } from '../kernel/model-calls.ts';
import { createMysteryScriptService, type ScriptLibraryPort } from './match-service.ts';
import { testScript } from './test-script.ts';

const migrationsDirectory = resolve('src/infrastructure/database/migrations');
const DIGEST = 'e'.repeat(64);

interface Call {
  purpose: string;
  character: string;
  prompt: string;
  signal: AbortSignal;
  input: Parameters<GameModelGateway['request']>[0];
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-mystery-'));
  const databasePath = join(directory, 'data.sqlite');
  let database = await openDatabase({ databasePath, migrationsDirectory });
  t.after(async () => {
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  });
  const wrap = () => {
    const sync = database.store as unknown as SyncGameStore;
    return Object.fromEntries(
      (Object.keys(sync) as (keyof SyncGameStore)[])
        .filter((key) => key.includes('Game') || key.includes('Mystery'))
        .map((key) => [
          key,
          async (...args: unknown[]) => (sync[key] as (...a: unknown[]) => unknown)(...args),
        ]),
    ) as unknown as GameStore;
  };
  const script = testScript();
  let available = true;
  const library: ScriptLibraryPort = {
    load: async () => (available ? { script, assets: new Set() } : null),
    list: async () => [
      {
        scriptId: script.id,
        digest: DIGEST,
        version: script.version,
        title: script.title,
        author: script.author,
        summary: script.summary,
        rating: script.rating,
        durationMinutes: script.durationMinutes,
        players: 4,
        cover: null,
        source: 'import',
        broken: !available,
      },
    ],
    catalog: async () => [],
    catalogCover: async () => null,
    install: async () => {
      throw new Error('unused');
    },
    importFile: async () => {
      throw new Error('unused');
    },
    remove: async () => undefined,
  };
  const calls: Call[] = [];
  const model: GameModelGateway = {
    describe: async () => ({ label: '测试模型', imageInput: false }),
    request(input) {
      return new Promise((resolveCall, reject) => {
        const purpose = input.prompt.includes('整理你要记住的事')
          ? 'memory'
          : input.prompt.includes('向全桌汇报')
            ? 'report'
            : input.prompt.includes('按') && input.prompt.includes('此刻的内心选择')
              ? 'choice'
              : 'say';
        const call: Call = {
          purpose,
          character: input.character?.name ?? '',
          prompt: input.prompt,
          signal: input.signal,
          input,
          resolve: (value) => resolveCall({ value }),
          reject,
        };
        input.signal.addEventListener('abort', () => reject(input.signal.reason));
        calls.push(call);
      });
    },
  };
  const characters = {
    list: async () =>
      ['小葵', '小蓝', '小绿'].map((name, index) => ({
        characterId: `k${index + 1}`,
        revision: 1,
        name,
        description: '',
        avatar: null,
        portrait: null,
      })),
  };
  const views: MysteryMatchView[] = [];
  const spoken: { text: string; characterId?: string; profileId?: string }[] = [];
  const make = () =>
    createMysteryScriptService({
      store: wrap(),
      characters,
      model,
      library,
      emit: (view) => views.push(view),
      speech: {
        speak: async (input) => {
          spoken.push(input);
          return 'req';
        },
        profiles: async () => ({ enabled: true, profiles: [] }),
      },
    });
  let service = make();
  const tick = () => new Promise((resolveTick) => setTimeout(resolveTick, 10));
  return {
    calls,
    views,
    spoken,
    tick,
    get service() {
      return service;
    },
    setAvailable(value: boolean) {
      available = value;
    },
    async restart() {
      service.close();
      database.close();
      database = await openDatabase({ databasePath, migrationsDirectory });
      service = make();
      await service.recover(
        (await (database.store as unknown as SyncGameStore).recoverGameMatches()).matchIds,
      );
    },
  };
}

let counter = 0;
const cid = () => `action-${String(++counter).padStart(4, '0')}`;

async function open(f: Awaited<ReturnType<typeof fixture>>) {
  const created = await f.service.request({
    op: 'create-match',
    scriptId: 'org.limea.scripts.test',
    digest: DIGEST,
    userRole: 'amy',
    cast: { bo: 'k1', cy: 'k2', dan: 'k3' },
    userName: '我',
    narratorProfileId: 'narrator',
  });
  assert.equal(created.op, 'match');
  const id = (created as { view: MysteryMatchView }).view.id;
  const advance = async () =>
    (
      (await f.service.request({ op: 'advance', matchId: id, clientActionId: cid() })) as {
        view: MysteryMatchView;
      }
    ).view;
  return { id, view: (created as { view: MysteryMatchView }).view, advance };
}

test('开局、读本到公聊：角色调用不传推理档、带空闲时限，提示词写明谁演谁', async (t) => {
  const f = await fixture(t);
  const { view, advance } = await open(f);
  assert.equal(view.step.id, 'act1.read');
  assert.ok(view.book.some((fragment) => fragment.text.includes('MARK-AMY-1')));
  assert.equal(view.book[0]!.holds.length, 1);
  await advance();
  const talk = await advance();
  assert.equal(talk.step.id, 'act1.talk');
  assert.equal(talk.clues.length, 1);
  await f.tick();
  assert.equal(f.calls.length, 1);
  const call = f.calls[0]!;
  assert.equal(call.input.reasoning, 'model-default');
  assert.equal(call.input.idleTimeoutMs, 60_000);
  assert.ok(call.prompt.includes(`你是${call.character}。你正在和我`));
  assert.ok(call.prompt.includes('我扮演阿梅'));
  assert.equal(call.prompt.includes('MARK-AMY-1'), false);
});

test('用户插话中止本组在途调用；迟到的结果不落地；发言随动作写入并可朗读', async (t) => {
  const f = await fixture(t);
  const { id, advance } = await open(f);
  await advance();
  await advance();
  await f.tick();
  const stale = f.calls[0]!;
  await f.service.request({
    op: 'say',
    matchId: id,
    text: '等一下',
    to: 'cy',
    clientActionId: cid(),
  });
  await f.tick();
  assert.equal(stale.signal.aborted, true, '作废的调用被主动中止');
  assert.equal(f.calls.length, 2, '作废后只发出一次新的调用，排队中的旧调用不再发出');
  const next = f.calls[1]!;
  assert.equal(next.character, '小蓝', '被点名的人物（小翠 = 小蓝）下一个说');
  next.resolve({ say: '我没去过后院', to: '阿梅' });
  await f.tick();
  const view = f.views.at(-1)!;
  assert.deepEqual(
    view.lines.filter((line) => line.kind === 'say').map((line) => line.content),
    ['等一下', '我没去过后院'],
  );
  const own = view.lines.find((line) => line.seatId === 'user')!;
  await assert.rejects(f.service.request({ op: 'speak', matchId: id, lineNo: own.lineNo }));
  const theirs = view.lines.find((line) => line.content === '我没去过后院')!;
  await f.service.request({ op: 'speak', matchId: id, lineNo: theirs.lineNo });
  const narrate = view.lines.find((line) => line.kind === 'narrate')!;
  await f.service.request({ op: 'speak', matchId: id, lineNo: narrate.lineNo });
  assert.deepEqual(
    f.spoken.map((item) => item.characterId ?? item.profileId),
    ['k2', 'narrator'],
  );
});

test('下一位：用户确认上一句后才写入预取好的下一句', async (t) => {
  const f = await fixture(t);
  const { id, advance } = await open(f);
  await advance();
  await advance();
  await f.tick();
  f.calls[0]!.resolve({ say: '第一句' });
  await f.tick();
  let view = f.views.at(-1)!;
  const scope = () => (view.stage as Extract<MysteryMatchView['stage'], { type: 'discuss' }>).scope;
  const first = view.lines.find((line) => line.content === '第一句')!;
  assert.equal(scope().awaiting, first.lineNo);
  assert.equal(f.calls.length, 2, '用户看第一句时，下一位已经开始想');
  f.calls[1]!.resolve({ say: '第二句' });
  await f.tick();
  view = f.views.at(-1)!;
  assert.equal(
    view.lines.some((line) => line.content === '第二句'),
    false,
  );
  assert.equal(
    scope().ready,
    f.views.at(-1)!.seats.find((seat) => seat.name === f.calls[1]!.character)!.id,
  );
  assert.equal(f.calls.length, 2, '只预取一句');
  await assert.rejects(
    f.service.request({
      op: 'next',
      matchId: id,
      lineNo: first.lineNo + 50,
      clientActionId: cid(),
    }),
  );
  await f.service.request({ op: 'next', matchId: id, lineNo: first.lineNo, clientActionId: cid() });
  await f.tick();
  view = f.views.at(-1)!;
  const second = view.lines.find((line) => line.content === '第二句')!;
  assert.ok(second);
  assert.equal(scope().awaiting, second.lineNo);
  assert.equal(f.calls.length, 3);
});

test('泄密检查：角色说出仍要守住的事时带原因重试一次', async (t) => {
  const f = await fixture(t);
  const created = (await f.service.request({
    op: 'create-match',
    scriptId: 'org.limea.scripts.test',
    digest: DIGEST,
    userRole: 'bo',
    cast: { amy: 'k1', cy: 'k2', dan: 'k3' },
    userName: '我',
  })) as { view: MysteryMatchView };
  const id = created.view.id;
  for (let index = 0; index < 2; index += 1)
    await f.service.request({ op: 'advance', matchId: id, clientActionId: cid() });
  await f.tick();
  const first = f.calls[0]!;
  assert.equal(first.character, '小葵', '阿梅由小葵扮演，按座位顺序先说');
  assert.ok(first.prompt.includes('你藏了钥匙'));
  first.resolve({ say: '其实钥匙在我这' });
  await f.tick();
  const retry = f.calls[1]!;
  assert.equal(retry.character, '小葵');
  assert.ok(retry.prompt.includes('不要提到它'));
  retry.resolve({ say: '我一直在店里' });
  await f.tick();
  assert.deepEqual(
    f.views
      .at(-1)!
      .lines.filter((line) => line.kind === 'say')
      .map((line) => line.content),
    ['我一直在店里'],
  );
});

test('重启恢复：在途发言按沉默处理；剧本包缺失时保持暂停并拒绝继续', async (t) => {
  const f = await fixture(t);
  const { id, advance } = await open(f);
  await advance();
  await advance();
  await f.tick();
  assert.equal(f.calls.length, 1);
  await f.restart();
  let view = (
    (await f.service.request({ op: 'get-match', matchId: id })) as { view: MysteryMatchView }
  ).view;
  assert.equal(view.status, 'paused');
  assert.equal(view.step.id, 'act1.talk');
  assert.ok(
    view.lines.some((line) => line.kind === 'narrate'),
    '发言跨重启保留',
  );

  f.setAvailable(false);
  await f.restart();
  view = ((await f.service.request({ op: 'get-match', matchId: id })) as { view: MysteryMatchView })
    .view;
  assert.equal(view.status, 'paused');
  assert.ok(view.unavailable);
  await assert.rejects(f.service.request({ op: 'resume', matchId: id }), {
    code: 'game-script-unavailable',
  });
  f.setAvailable(true);
  view = ((await f.service.request({ op: 'resume', matchId: id })) as { view: MysteryMatchView })
    .view;
  assert.equal(view.status, 'active');
  assert.equal(view.unavailable, null);
});
