import assert from 'node:assert/strict';
import test from 'node:test';
import type { MysteryLineRecord } from '../../ports/game-store.ts';
import { parseScript, ScriptFormatError } from '../../../shared/games/mystery-script/format.ts';
import * as flow from './flow.ts';
import { knowledgeOf, lineVisible } from './knowledge.ts';
import { leakedHold, sayPrompt } from './ai-prompts.ts';
import { TEST_SCRIPT_RAW, testScript } from './test-script.ts';

const script = testScript();
const seats: flow.SeatState[] = [
  { id: 'user', kind: 'user', name: '我', role: 'amy', color: '#000' },
  { id: 'c1', kind: 'character', characterId: 'x1', name: '小葵', role: 'bo', color: '#111' },
  { id: 'c2', kind: 'character', characterId: 'x2', name: '小蓝', role: 'cy', color: '#222' },
  { id: 'c3', kind: 'character', characterId: 'x3', name: '小绿', role: 'dan', color: '#333' },
];

/** 把发言行累计起来，模拟数据库里的发言表。 */
function harness() {
  const all: MysteryLineRecord[] = [];
  let created = flow.createMatch({ script, digest: 'd'.repeat(64), seats, seed: 7 });
  const keep = (lines: typeof created.lines) =>
    all.push(...lines.map((line) => ({ ...line, actionSequence: 1, createdAt: 0 })));
  keep(created.lines);
  let state = created.state;
  return {
    all,
    get state() {
      return state;
    },
    apply(result: flow.Transition | null | { error: string }) {
      assert.ok(result && !('error' in result), '转换应当成功');
      keep(result.lines);
      state = result.state;
      return result;
    },
    set(next: flow.MatchState) {
      state = next;
    },
    reset() {
      created = flow.createMatch({ script, digest: 'd'.repeat(64), seats, seed: 7 });
      state = created.state;
    },
  };
}

function step(state: flow.MatchState) {
  return flow.stepAt(script, state).id;
}

test('剧本校验：引用、条件顺序、保留类型和界面字段', () => {
  const bad = (mutate: (raw: Record<string, unknown> & typeof TEST_SCRIPT_RAW) => void) => {
    const raw = structuredClone(TEST_SCRIPT_RAW) as Record<string, unknown> &
      typeof TEST_SCRIPT_RAW;
    mutate(raw);
    return () => parseScript(raw, new Set());
  };
  assert.throws(
    bad((raw) => ((raw.flow[0]!.steps[2] as { clues: string[] }).clues = ['ZZ'])),
    /不存在的线索/,
  );
  assert.throws(
    bad((raw) => (raw.roles[0]!.book[0]!.unlock = { after: 'act2.show' } as never)),
    /第一幕/,
  );
  assert.throws(
    bad((raw) => raw.flow[1]!.steps.push({ type: 'vote', id: 'v' } as never)),
    (error: unknown) =>
      error instanceof ScriptFormatError && error.code === 'script-needs-newer-app',
  );
  assert.throws(
    bad((raw) => (raw.ui = { entry: 'ui.mjs' })),
    (error: unknown) =>
      error instanceof ScriptFormatError && error.code === 'script-needs-newer-app',
  );
  assert.throws(
    bad((raw) => (raw.cover = 'assets/cover.webp')),
    /缺少图片/,
  );
  assert.throws(bad((raw) => (raw.cover = 'assets/../x.webp')));
});

test('完整流程：读本、旁白、线索、公聊、分组、戏码解锁、抉择和结局变体', () => {
  const h = harness();
  assert.equal(step(h.state), 'act1.read');
  assert.deepEqual(h.state.unlocked.sort(), ['amy.act1', 'bo.act1', 'cy.act1', 'dan.act1']);
  h.apply(flow.userAdvance(script, h.state));
  assert.equal(step(h.state), 'act1.open');
  assert.equal(h.all.at(-1)!.kind, 'narrate');
  h.apply(flow.userAdvance(script, h.state));
  // 发线索不等待，直接进入公聊。
  assert.equal(step(h.state), 'act1.talk');
  assert.deepEqual(h.state.revealed, [{ id: 'A-01', act: 0 }]);

  // 公聊：角色轮流说，被点名者优先。
  let claim = flow.claimWork(h.state);
  assert.equal(claim.work.length, 1);
  const first = claim.work[0] as Extract<flow.CharacterWork, { kind: 'say' }>;
  h.set(claim.state);
  h.apply(flow.applySay(script, h.state, first, { say: '我先说', to: 'c3' }));
  claim = flow.claimWork(h.state);
  assert.equal(claim.work[0]!.seat, 'c3', '被点名的人下一个说');
  h.set(claim.state);

  // 用户插话：在途调用作废，落地时被丢弃。
  const stale = claim.work[0] as Extract<flow.CharacterWork, { kind: 'say' }>;
  h.apply(flow.userSay(script, h.state, { text: '等一下', to: 'c2' }));
  assert.equal(flow.applySay(script, h.state, stale, { say: '迟到的话', to: null }), null);
  assert.equal(flow.liveTokens(h.state).has(stale.token), false);
  claim = flow.claimWork(h.state);
  assert.equal(claim.work[0]!.seat, 'c2');
  h.set(claim.state);

  // 连续沉默触发扶车，扶车点名阿波（c1）。
  h.apply(flow.applySay(script, h.state, claim.work[0] as never, { say: null, to: null }));
  claim = flow.claimWork(h.state);
  h.set(claim.state);
  h.apply(flow.applySay(script, h.state, claim.work[0] as never, { say: null, to: null }));
  assert.equal(h.all.at(-1)!.kind, 'nudge');
  claim = flow.claimWork(h.state);
  assert.equal(claim.work[0]!.seat, 'c1');
  h.set(claim.state);
  h.apply(flow.userAdvance(script, h.state));
  assert.equal(step(h.state), 'act1.groups');

  // 分组：用户选组，其余随机分配；组内发言只有组员可见。
  h.apply(flow.chooseGroup(script, h.state, 1));
  const groups = h.state.groupsByStep['act1.groups']!;
  assert.equal(groups.length, 2);
  assert.ok(groups[1]!.includes('user'));
  assert.ok(groups.every((members) => members.length === 2));
  claim = flow.claimWork(h.state);
  assert.equal(claim.work.length, 2, '两组同时讨论');
  h.set(claim.state);
  const other = claim.work.find((item) => !groups[1]!.includes(item.seat))!;
  h.apply(flow.applySay(script, h.state, other as never, { say: '组内秘密', to: null }));
  const secret = h.all.at(-1)!;
  assert.equal(secret.scope, 'group:0');
  assert.equal(lineVisible(h.state, secret, 'user'), false);
  assert.equal(lineVisible(h.state, secret, groups[0]![0]!), true);
  // 结束用户组；另一组到沉默上限后结束。
  h.apply(flow.userAdvance(script, h.state));
  for (let guard = 0; guard < 10 && h.state.stage.type === 'groups'; guard += 1) {
    const next = flow.claimWork(h.state);
    if (!next.work.length) break;
    h.set(next.state);
    for (const work of next.work)
      if (work.kind === 'say')
        h.apply(flow.applySay(script, h.state, work, { say: null, to: null }));
      else if (work.kind === 'report')
        h.apply(flow.applyReport(script, h.state, work, '我们组没有结论'));
    if (h.state.stage.type === 'groups' && h.state.stage.phase === 'report') {
      const stage = h.state.stage;
      if (stage.reporters[stage.reportIndex] === 'user')
        h.apply(flow.userReport(script, h.state, '我们组怀疑小翠'));
    }
  }
  assert.equal(step(h.state), 'act1.close');
  assert.ok(h.all.some((line) => line.kind === 'report' && line.scope === 'public'));
  h.apply(flow.userAdvance(script, h.state));

  // 跨幕：先整理记忆，全部落地后才进入第二幕。
  assert.equal(h.state.stage.type, 'memory');
  claim = flow.claimWork(h.state);
  assert.equal(claim.work.length, 3);
  h.set(claim.state);
  for (const work of claim.work)
    h.apply(
      flow.applyMemory(script, h.state, work as never, {
        claims: [{ act: 'act1', text: '我说我没去过后院' }],
        suspicions: [],
        pressure: [],
      }),
    );
  assert.equal(step(h.state), 'act2.read');
  assert.equal(h.state.memory.c1!.claims.length, 1);
  assert.ok(h.state.unlocked.includes('amy.act2'));
  assert.equal(h.state.unlocked.includes('bo.after'), false);
  h.apply(flow.userAdvance(script, h.state));

  // 戏码：朗读 → 展示 → 停顿，结束后解锁绑定在它之后的片段。
  assert.equal(step(h.state), 'act2.show');
  assert.equal(h.all.at(-1)!.kind, 'recite');
  h.apply(flow.userAdvance(script, h.state));
  h.apply(flow.userAdvance(script, h.state));
  assert.equal(step(h.state), 'act2.talk');
  assert.ok(h.state.unlocked.includes('bo.after'));
  h.apply(flow.userAdvance(script, h.state));

  // 抉择：角色调用失败一次重发，第二次才代选。
  assert.equal(step(h.state), 'act2.choice');
  claim = flow.claimWork(h.state);
  h.set(claim.state);
  const [c1, c2, c3] = claim.work as Extract<flow.CharacterWork, { kind: 'choice' }>[];
  h.apply(flow.applyChoice(script, h.state, c1!, { option: 'B', note: '我不说' }));
  h.apply(flow.applyChoice(script, h.state, c2!, null));
  assert.equal(h.state.choices.c2, undefined);
  h.apply(flow.applyChoice(script, h.state, c3!, { option: 'Z', note: '' }));
  claim = flow.claimWork(h.state);
  assert.deepEqual(claim.work.map((item) => item.seat).sort(), ['c2', 'c3']);
  h.set(claim.state);
  for (const work of claim.work) h.apply(flow.applyChoice(script, h.state, work as never, null));
  assert.equal(h.state.choices.c2!.auto, true);
  assert.equal(h.state.choices.c2!.option, 'A');
  h.apply(flow.userChoose(script, h.state, { option: 'A', note: '我认了' }));
  assert.equal(step(h.state), 'act2.end');
  assert.deepEqual(
    flow.endingTexts(script, h.state).map((part) => part.text),
    ['结局 A 且阿波选 B。', '定场诗。'],
  );
  h.apply(flow.userAdvance(script, h.state));
  assert.equal(h.state.finished, true);
  assert.equal(lineVisible(h.state, secret, 'user'), true, '结束后组内发言公开');
});

test('视角隔离：请求里没有别人的片段、未解锁片段和看不到的组内发言', () => {
  const h = harness();
  h.apply(flow.userAdvance(script, h.state));
  h.apply(flow.userAdvance(script, h.state));
  h.apply(flow.userAdvance(script, h.state));
  h.apply(flow.chooseGroup(script, h.state, 0));
  const groups = h.state.groupsByStep['act1.groups']!;
  const claim = flow.claimWork(h.state);
  h.set(claim.state);
  const away = claim.work.find((item) => !groups[0]!.includes(item.seat))!;
  h.apply(flow.applySay(script, h.state, away as never, { say: 'GROUP-SECRET', to: null }));
  const marks: Record<string, string[]> = {
    amy: ['MARK-AMY-1'],
    bo: ['MARK-BO-1'],
    cy: ['MARK-CY-1'],
    dan: ['MARK-DAN-1'],
  };
  for (const seat of seats.filter((item) => item.kind === 'character')) {
    const known = knowledgeOf(script, h.state, seat.id, h.all);
    const prompt = sayPrompt(script, h.state, known, { group: null, addressedBy: null });
    for (const [role, list] of Object.entries(marks))
      for (const mark of list)
        assert.equal(prompt.includes(mark), role === seat.role, `${seat.id} ${mark}`);
    assert.equal(prompt.includes('MARK-AMY-2'), false);
    assert.equal(prompt.includes('MARK-BO-AFTER'), false);
    assert.equal(
      prompt.includes('GROUP-SECRET'),
      groups.find((g) => g.includes(seat.id))!.includes(away.seat),
    );
  }
});

test('泄密检查只看仍然有效的暴露点', () => {
  const h = harness();
  const known = knowledgeOf(script, h.state, 'user', []);
  assert.equal(leakedHold(known, '我把钥匙藏了'), '你藏了钥匙');
  assert.equal(leakedHold(known, '我什么也没做'), null);
});

test('暂停清掉在途标记；崩溃恢复把结果不明的发言当作沉默，抉择算失败一次', () => {
  const h = harness();
  h.apply(flow.userAdvance(script, h.state));
  h.apply(flow.userAdvance(script, h.state));
  const claim = flow.claimWork(h.state);
  h.set(claim.state);
  const paused = flow.pause(h.state);
  assert.equal(flow.liveTokens(paused).size, 0);
  const recovered = flow.recover(script, h.state);
  assert.equal(flow.liveTokens(recovered).size, 0);
  assert.equal((recovered.stage as Extract<flow.StageState, { type: 'discuss' }>).scope.silent, 1);
});

/** 走到第一幕公聊。 */
function toTalk(h: ReturnType<typeof harness>) {
  h.apply(flow.userAdvance(script, h.state));
  h.apply(flow.userAdvance(script, h.state));
  assert.equal(step(h.state), 'act1.talk');
}

function claimSay(h: ReturnType<typeof harness>) {
  const claim = flow.claimWork(h.state);
  h.set(claim.state);
  return claim.work.find((item) => item.kind === 'say') as
    Extract<flow.CharacterWork, { kind: 'say' }> | undefined;
}

test('发言节奏：用户看完一句才放出下一句，最多预取一句，插话丢掉预取', () => {
  const h = harness();
  toTalk(h);
  const first = claimSay(h)!;
  h.apply(flow.applySay(script, h.state, first, { say: '第一句', to: null }));
  const shown = h.all.at(-1)!;
  const scope = () => flow.liveScopes(h.state)[0]!;
  assert.equal(scope().awaiting, shown.lineNo);

  // 用户还在看第一句：下一位已经可以先想。
  const second = claimSay(h)!;
  assert.ok(second);
  const before = h.all.length;
  h.apply(flow.applySay(script, h.state, second, { say: '第二句', to: null }));
  assert.equal(h.all.length, before, '没看完上一句时下一句先暂存');
  assert.equal(scope().held?.say, '第二句');
  assert.equal(claimSay(h), undefined, '只预取一句');

  // 过期的确认不处理；确认当前那句才放出暂存的发言。
  assert.equal(flow.userNext(script, h.state, shown.lineNo + 99), null);
  h.apply(flow.userNext(script, h.state, shown.lineNo));
  assert.equal(h.all.at(-1)!.content, '第二句');
  assert.equal(scope().awaiting, h.all.at(-1)!.lineNo);
  assert.equal(scope().lines, 2);

  // 预取的第三句还没放出时用户插话：暂存的丢掉，等待清空。
  const third = claimSay(h)!;
  h.apply(flow.applySay(script, h.state, third, { say: '第三句', to: null }));
  h.apply(flow.userSay(script, h.state, { text: '我插一句', to: null }));
  assert.equal(scope().held, null);
  assert.equal(scope().awaiting, null);
  assert.ok(!h.all.some((line) => line.content === '第三句'));

  // 暂停和恢复保留暂存的发言。
  const fourth = claimSay(h)!;
  h.apply(flow.applySay(script, h.state, fourth, { say: '第四句', to: null }));
  const fifth = claimSay(h)!;
  h.apply(flow.applySay(script, h.state, fifth, { say: '第五句', to: null }));
  const resumed = flow.recover(script, flow.pause(h.state));
  assert.equal(flow.liveScopes(resumed)[0]!.held?.say, '第五句');
});

test('轮流发言：按人物顺序每人一次，轮到用户时等用户说或跳过，全部说完才算完', () => {
  const raw = structuredClone(TEST_SCRIPT_RAW) as typeof TEST_SCRIPT_RAW;
  (raw.flow[0]!.steps as unknown[]).splice(3, 0, {
    type: 'round',
    id: 'act1.intro',
    topic: '介绍一下你自己',
  });
  const roundScript = parseScript(raw, new Set());
  let state = flow.createMatch({
    script: roundScript,
    digest: 'd'.repeat(64),
    // 用户扮演第二个人物（bo），座位顺序和人物顺序不同。
    seats: [
      { id: 'user', kind: 'user', name: '我', role: 'bo', color: '#000' },
      { id: 'c1', kind: 'character', characterId: 'x1', name: '甲', role: 'amy', color: '#111' },
      { id: 'c2', kind: 'character', characterId: 'x2', name: '乙', role: 'cy', color: '#222' },
      { id: 'c3', kind: 'character', characterId: 'x3', name: '丙', role: 'dan', color: '#333' },
    ],
    seed: 3,
  }).state;
  const run = (result: flow.Transition | null | { error: string }) => {
    assert.ok(result && !('error' in result));
    state = result.state;
    return result;
  };
  run(flow.userAdvance(roundScript, state));
  run(flow.userAdvance(roundScript, state));
  assert.equal(flow.stepAt(roundScript, state).id, 'act1.intro');
  const scope = () => flow.liveScopes(state)[0]!;
  assert.equal(scope().mode, 'round');

  let claim = flow.claimWork(state);
  assert.deepEqual(
    claim.work.map((item) => item.seat),
    ['c1'],
  );
  state = claim.state;
  const intro = run(
    flow.applySay(roundScript, state, claim.work[0] as never, { say: '我是阿美', to: null }),
  );
  // 下一个是用户：不发起角色调用。
  assert.equal(flow.roundNext(scope()), 'user');
  assert.equal(flow.claimWork(state).work.length, 0);
  run(flow.userNext(roundScript, state, intro.lines[0]!.lineNo));
  assert.equal(flow.claimWork(state).work.length, 0);
  state = flow.userPass(state)!;
  assert.equal(flow.roundNext(scope()), 'c2');

  for (const seat of ['c2', 'c3']) {
    claim = flow.claimWork(state);
    assert.equal(claim.work[0]!.seat, seat);
    state = claim.state;
    const said = run(
      flow.applySay(roundScript, state, claim.work[0] as never, { say: `我是${seat}`, to: null }),
    );
    if (!scope().done) run(flow.userNext(roundScript, state, said.lines[0]!.lineNo));
  }
  assert.equal(scope().done, true);
  assert.equal(flow.claimWork(state).work.length, 0);
  run(flow.userAdvance(roundScript, state));
  assert.equal(flow.stepAt(roundScript, state).id, 'act1.talk');
});
