import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { newTrip, openTrip, createTable, requestLimit } from './journey-save.js';
import { createCompanionTurns, decisionFor } from './companion-turns.js';
import { companies } from './card-ledger.js';

const route = Array.from({ length: 88 }, (_, id) => {
  const company = [...companies.values()].find((c) => c.number === id + 1);
  return { id, company, kind: company ? 'company' : id ? 'lot' : 'start', district: '一区' };
});
function fixture() {
  const data = newTrip(['DeepSeek', 'Kimi', 'Claude', 'GPT'], 10, 2400, 1, false);
  data.table = createTable([{ profileId: 'a', offeringId: 'x' }, null, null], true);
  const trip = openTrip(route, data);
  trip.start(false, true);
  trip.answer(2);
  trip.answer(1);
  trip.answer();
  trip.answer(1);
  const event = trip.start(true, true);
  const controller = new AbortController();
  const requests = [];
  let respond;
  const request = async (input) => {
    requests.push(input);
    if (input.op === 'journey-cancel') return;
    return new Promise((resolve) => {
      respond = (choice, say) => resolve({ op: input.op, requestId: input.requestId, choice, say });
    });
  };
  const options = {
    ...trip,
    signal: controller.signal,
    request,
    update() {},
    checkpoint: () => true,
  };
  const turns = createCompanionTurns(options);
  return {
    trip,
    event,
    turns,
    requests,
    controller,
    options,
    reply: (...args) => respond(...args),
  };
}

test('只发本席合法选择、公开局势和最多六句对话，深度思考同时指定步数', async () => {
  const { turns, requests, event, reply, trip } = fixture();
  for (let i = 0; i < 9; i++) turns.send('聊' + i);
  assert.ok(turns.begin(event));
  await flush();
  const [input] = requests;
  assert.equal(input.chat.length, 6);
  assert.equal(input.chat[0].text, '聊3');
  assert.equal(input.seat, 1);
  assert.equal(input.choices.length, 8);
  assert.match(input.ahead[3], /NVIDIA/);
  assert.equal('seed' in input, false);
  assert.equal('commands' in input, false);
  assert.equal('route' in input, false);
  reply(6, '这次轮到我');
  await flush();
  const { action } = turns.take();
  assert.equal(action.index, 2);
  assert.equal(action.step, 3);
  assert.equal(trip.record.table.lines.at(-1).text, '这次轮到我');
  assert.equal(turns.take(), undefined);
  const clone = { ...event, options: event.options.map((o, i) => ({ ...o, disabled: i === 2 })) };
  assert.equal(decisionFor(trip.game, clone).actions.length, 2);
});

test('跳过、停用和离开阻断迟到回复，中断档恢复时不重复发请求', async () => {
  for (const mode of ['skip', 'offline', 'abort']) {
    const { turns, event, requests, controller, reply, trip, options } = fixture();
    turns.begin(event);
    await flush();
    const restored = openTrip(route, JSON.parse(JSON.stringify(trip.record)));
    const resumed = createCompanionTurns({ ...options, ...restored });
    assert.equal(resumed.begin(restored.game.pending), false);
    assert.match(restored.record.table.lines.at(-1).text, /中断/);
    if (mode === 'abort') controller.abort();
    else turns[mode]();
    reply(2, '过期');
    await flush();
    assert.deepEqual(
      requests.map((r) => r.op),
      ['journey-decision', 'journey-cancel'],
    );
    assert.ok(!turns.take()?.action);
    assert.ok(!trip.record.table.lines.some((l) => l.text === '过期'));
    if (mode === 'offline') assert.equal(turns.begin(event), false);
  }
});
test('拒绝非法动作、安静模式关闭桌聊、存储故障或请求超限时本地接管', async () => {
  const { turns, event, requests, reply, trip, options } = fixture();
  trip.record.table.talk = false;
  assert.equal(turns.send('不能发'), false);
  turns.begin(event);
  await flush();
  assert.deepEqual(requests[0].chat, []);
  reply(99, '无法提交');
  await flush();
  assert.equal(turns.take().action, undefined);
  assert.equal(trip.record.table.lines.at(-1).system, true);
  const failing = createCompanionTurns({ ...options, checkpoint: () => false });
  assert.equal(failing.begin(event), false);
  assert.equal(trip.record.table.offline, true);
  trip.record.table.offline = false;
  trip.record.table.spent = 3;
  assert.equal(turns.begin(event), false);
  assert.equal(requests.length, 1);
  assert.throws(() =>
    openTrip(route, { ...trip.record, table: { ...trip.record.table, models: ['x'] } }),
  );
});

test('慢决策跨过旧时限不代打，到达界面兜底时只取消一次', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const finish of [true, false]) {
    const { event, requests, options, reply } = fixture();
    const history = [];
    const turns = createCompanionTurns({ ...options, update: (state) => history.push(state) });
    assert.ok(turns.begin(event));
    await flush();
    t.mock.timers.tick(19_000);
    assert.match(history.at(-1).status, /已等待/);
    assert.equal(history.at(-1).waiting, true);
    assert.equal(requests.length, 1);
    assert.equal(turns.take(), undefined);
    if (finish) {
      reply(1, '终于想好了');
      await flush();
    }
    t.mock.timers.tick(116_000);
    assert.equal(requests.length, finish ? 1 : 2);
    assert.equal(!!turns.take().action, finish);
    if (!finish) assert.equal(requests[1].op, 'journey-cancel');
    assert.equal(history.at(-1).waiting, false);
  }
});

test('代打说明区分空闲、超时、格式和档案失效，未知失败文本不会进入存档', async () => {
  for (const [reason, expected] of [
    ['idle-timeout', /45 秒/],
    ['deadline', /2 分钟/],
    ['invalid-result', /有效选项/],
    ['interrupted', /中断/],
    ['unavailable', /档案/],
    ['rejected', /档案/],
    ['other', /无法获取/],
  ]) {
    const { event, options, trip } = fixture();
    const turns = createCompanionTurns({
      ...options,
      request: async (input) => {
        if (reason === 'rejected')
          throw Object.assign(new Error('private'), { code: 'game-model-unavailable' });
        if (reason === 'other') throw new Error('private');
        return { op: 'journey-decision-failed', requestId: input.requestId, reason };
      },
    });
    assert.ok(turns.begin(event));
    await flush();
    assert.equal(turns.take().action, undefined);
    const message = trip.record.table.lines.at(-1);
    assert.equal(message.system, true);
    assert.match(message.text, expected);
    assert.doesNotMatch(message.text, /private/);
    assert.equal(trip.record.table.calls[0], 1);
  }
});

test('混合桌按模式计算上限，旧档保留自主模式，拒绝无效座位和超预算', () => {
  const { trip } = fixture();
  const old = structuredClone(trip.record);
  delete old.table.modes;
  assert.deepEqual(openTrip(route, old).record.table.modes, ['auto', 'local', 'local']);
  assert.equal(requestLimit(['chat', 'chat', 'chat'], true, 30), 90);
  assert.equal(requestLimit(['chat', 'local', 'auto'], true, 10), 40);
  assert.equal(requestLimit(['chat', 'local', 'auto'], false, 10), 30);
  assert.equal(requestLimit(['chat', 'chat', 'chat'], false, 30), 0);
  for (const modes of [
    ['foo', 'local', 'local'],
    ['local', 'local', 'local'],
    ['auto', 'chat', 'local'],
  ]) {
    assert.throws(() => openTrip(route, { ...old, table: { ...old.table, modes } }));
  }
  old.table.modes = ['chat', 'local', 'local'];
  old.table.calls[0] = 11;
  assert.throws(() => openTrip(route, old));
});

function chatFixture() {
  const { trip, options, event, controller } = fixture();
  const table = trip.record.table;
  table.modes = ['chat', 'chat', 'chat'];
  table.models = table.modes.map((_, i) => ({ profileId: 'p', offeringId: 'm' + i }));
  const sent = [];
  let unhold;
  let paused = false;
  const build = () =>
    createCompanionTurns({
      ...options,
      canSpeak: () => !paused,
      request: async (input) => {
        sent.push(input);
        if (input.op === 'journey-cancel') return;
        return new Promise((resolve) => {
          unhold = (say) => resolve({ op: input.op, requestId: input.requestId, say });
        });
      },
    });
  const turns = build();
  function finish() {
    if (!trip.game.pending) trip.start(true, true);
    while (trip.game.pending) {
      const e = trip.game.pending;
      assert.equal(turns.begin(e), false);
      trip.answer(e.options ? e.options.findIndex((o) => !o.disabled) : 0);
    }
    turns.completed();
  }
  return {
    trip,
    table,
    controller,
    event,
    turns,
    sent,
    finish,
    build,
    reply: (s) => unhold(s),
    pause: (p) => {
      paused = p;
    },
  };
}
test('三席陪玩按结算顺序接话，末席跨轮仍记原轮，不重发旧档，棋局不等台词', async () => {
  const { trip, table, turns, sent, finish, reply, build } = chatFixture();
  turns.send('刚才谁收了我的调用费？');
  finish();
  finish();
  finish();
  assert.equal(trip.game.round, 2);
  const settled = trip.record.commands.slice();
  await flush();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].op, 'journey-comment');
  assert.ok(!('choices' in sent[0]));
  assert.ok(!('seed' in sent[0]));
  assert.match(sent[0].outcome, /第 .+ 格/);
  assert.equal(table.pending, -1);
  for (const n of [1, 2, 3]) {
    const input = sent.at(-1);
    assert.equal(input.round, 1);
    assert.equal(input.seat, n);
    assert.equal(input.chat.at(-1).seat, n - 1);
    reply('收到' + n);
    await flush();
    turns.pump();
    await flush();
  }
  assert.deepEqual(trip.record.commands, settled);
  assert.deepEqual(table.calls, [1, 1, 1]);
  assert.deepEqual(
    table.lines.slice(-3).map((l) => l.round),
    [1, 1, 1],
  );
  const restored = build();
  restored.completed();
  await flush();
  assert.equal(sent.length, 3);
  assert.ok(openTrip(route, structuredClone(trip.record)));
});
test('静音、菜单和过期的陪聊不会追加请求或把旧回复塞进下一轮', async () => {
  for (const mode of ['mute', 'pause', 'stop', 'abort', 'stale']) {
    const { table, controller, turns, sent, finish, reply, pause } = chatFixture();
    if (mode === 'mute') table.talk = false;
    if (mode === 'pause') pause(true);
    finish();
    await flush();
    if (mode === 'pause' || mode === 'mute') {
      assert.equal(sent.length, 0);
      turns.offline();
      continue;
    }
    if (mode === 'abort') controller.abort();
    if (mode === 'stop') turns.offline();
    if (mode === 'stale') {
      pause(true);
      for (let i = 0; i < 4; i++) finish();
      turns.pump();
    }
    reply('过期台词');
    await flush();
    assert.deepEqual(
      sent.map((r) => r.op),
      ['journey-comment', 'journey-cancel'],
    );
    assert.equal(table.lines.length, 0);
    assert.equal(table.pending, -1);
    assert.equal(table.calls[0], 1);
  }
});
