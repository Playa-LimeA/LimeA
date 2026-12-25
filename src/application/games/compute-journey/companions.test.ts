import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import {
  gameCenterRequestSchema,
  type JourneyDecision,
} from '../../../shared/contracts/game-center.ts';
import { createJourneyCompanions } from './companions.ts';
import type { GameModelGateway } from '../kernel/model-calls.ts';

function sample(): JourneyDecision {
  return {
    op: 'journey-decision',
    requestId: randomUUID(),
    round: 1,
    limit: 30,
    seat: 1,
    selection: { profileId: 'test', offeringId: 'model-2' },
    players: (['DeepSeek', 'Kimi', 'Claude', 'GPT'] as const).map((name) => ({
      name,
      position: 1,
      balance: 2400,
      power: 200,
      nodes: 0,
      gear: [],
    })),
    ahead: Array(6).fill('空地'),
    events: [],
    effects: [],
    question: '设备槽位',
    choices: ['更换', '放弃'],
    talk: true,
    chat: [{ seat: 0, text: '留个位置给我' }],
  };
}
const gateway = (request: GameModelGateway['request']) =>
  createJourneyCompanions({ describe: async () => null, request });
test('同桌只接受限定的棋局信息，不允许自带提示词、玩家席、超长桌聊或连接信息', () => {
  const raw = sample();
  assert.ok(gameCenterRequestSchema.safeParse(raw).success);
  for (const change of [
    { prompt: 'test' },
    { seat: 0 },
    { chat: [{ seat: 1, text: 'a'.repeat(81) }] },
    { choices: [] },
    { selection: { ...raw.selection, apiKey: 'x' } },
  ])
    assert.equal(gameCenterRequestSchema.safeParse({ ...raw, ...change }).success, false);
});
test('每席严格使用选定模型，一次决策包含一句台词，安静模式不给聊天', async () => {
  const q = sample();
  const service = gateway(async (input) => {
    assert.deepEqual(input.selection, q.selection);
    assert.equal(input.strictSelection, true);
    assert.equal(input.singleAttempt, true);
    assert.equal(input.idleTimeoutMs, 45_000);
    assert.equal(input.timeoutMs, 120_000);
    assert.ok(input.prompt.includes('Kimi 娘'));
    assert.equal(input.prompt.includes('留个位置给我'), q.talk);
    return { value: { choice: 2, say: '  先等等\n我的机房！' } };
  });
  assert.deepEqual(await service.decide(q), {
    op: q.op,
    choice: 2,
    say: '先等等 我的机房！',
    requestId: q.requestId,
  });
  await assert.rejects(service.decide(q));
  q.talk = false;
  q.requestId = randomUUID();
  assert.deepEqual(await service.decide(q), {
    op: q.op,
    choice: 2,
    say: '',
    requestId: q.requestId,
  });
  const invalid = sample();
  assert.deepEqual(
    await gateway(async () => ({ value: { choice: 3, say: '越界' } })).decide(invalid),
    { op: 'journey-decision-failed', requestId: invalid.requestId, reason: 'invalid-result' },
  );
});
test('提前取消和关窗阻止重复调用，并能在关闭后换一局', async () => {
  let calls = 0;
  const service = gateway(async (input) => {
    calls++;
    if (calls === 1)
      return new Promise<never>((_, reject) =>
        input.signal.addEventListener('abort', () => reject(new Error('cancelled'))),
      );
    return { value: { choice: 1, say: '好了' } };
  });
  const q = sample();
  service.cancel(q.requestId);
  await assert.rejects(service.decide(q));
  assert.equal(calls, 0);
  const current = service.decide(sample());
  await assert.rejects(service.decide(sample()));
  service.stop();
  await assert.rejects(current);
  assert.equal((await service.decide(sample())).op, 'journey-decision');
  assert.equal(calls, 2);
});

test('同桌只回传失败类别，不包含服务商原文或私人数据，不重复请求', async () => {
  for (const [message, reason] of [
    ['game-model-unavailable', 'unavailable'],
    ['private-model-idle-timeout', 'idle-timeout'],
    ['private-model-invalid-result', 'invalid-result'],
    ['private-model-incomplete', 'interrupted'],
    ['private-model-output-limit', 'output-limit'],
    ['private-model-request-failed', 'request-failed'],
    ['unexpected secret in error', 'request-failed'],
  ] as const) {
    const q = sample();
    let calls = 0;
    const service = gateway(async () => {
      calls++;
      throw new Error(message);
    });
    assert.deepEqual(await service.decide(q), {
      op: 'journey-decision-failed',
      requestId: q.requestId,
      reason,
    });
    await assert.rejects(service.decide(q));
    assert.equal(calls, 1);
  }
});

test('总时限到达，即使通道还在等待也能完成并清除在途请求', async (t) => {
  const timer = new AbortController();
  t.mock.method(AbortSignal, 'timeout', () => timer.signal);
  const q = sample();
  const service = gateway(async () => new Promise<never>(() => {}));
  const pending = service.decide(q);
  timer.abort();
  assert.deepEqual(await pending, {
    op: 'journey-decision-failed',
    requestId: q.requestId,
    reason: 'deadline',
  });
  await assert.rejects(service.decide(q));
});

function commentInput() {
  const { requestId, round, limit, seat, selection, players, events, chat } = sample();
  return {
    op: 'journey-comment' as const,
    requestId,
    round,
    limit,
    seat,
    selection,
    players,
    events,
    chat,
    rank: 2,
    outcome: '第 5 格，装机成功',
  };
}
test('陪玩只接收已结算的回合，返回纯台词，既不能代选也不影响自主决策', async () => {
  const q = commentInput();
  assert.ok(gameCenterRequestSchema.safeParse(q).success);
  for (const change of [
    { choices: ['走', '停'] },
    { prompt: 'x' },
    { seat: 0 },
    { outcome: 'x'.repeat(521) },
    { rank: 5 },
  ]) {
    assert.equal(gameCenterRequestSchema.safeParse({ ...q, ...change }).success, false);
  }
  let reply!: (text: string) => void;
  let calls = 0;
  const gate = createJourneyCompanions({
    describe: async () => null,
    request: async () => ({ value: { choice: 2, say: '试试' } }),
    journeyLine: async (input) => {
      calls++;
      assert.deepEqual(input.selection, q.selection);
      assert.match(input.prompt, /装机成功/);
      assert.match(input.prompt, /留个位置给我/);
      assert.doesNotMatch(input.prompt, /choice|choices/);
      return new Promise<string>((done) => {
        reply = done;
      });
    },
  });
  const pending = gate.comment(q);
  await assert.rejects(gate.comment(commentInput()));
  assert.equal((await gate.decide(sample())).op, 'journey-decision');
  reply('Kimi 娘：再来一张！');
  assert.deepEqual(await pending, {
    op: 'journey-comment',
    requestId: q.requestId,
    say: '再来一张！',
  });
  await assert.rejects(gate.comment(q));
  assert.equal(calls, 1);
  const line = gate.comment(commentInput());
  reply('{"choice":1}');
  assert.deepEqual(((await line) as { say: string }).say, '');
  const late = gate.comment(commentInput());
  gate.stop();
  reply('别显示');
  assert.equal(((await late) as { say: string }).say, '');
});
