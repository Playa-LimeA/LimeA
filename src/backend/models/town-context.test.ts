import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseTownRecentEvents,
  readTownPromptClock,
  readTownPromptState,
  townStateMessage,
  townSystemInstruction,
} from './town-context.ts';

test('town prompt reports the crossing before the destination and the activity after arrival', async () => {
  const crossing = await readTownPromptState(async () => ({
    scene: 'street_corner',
    point: 'side_crosswalk_west',
    activity: 'crossing',
    destination: 'supermarket',
    updatedAt: Date.now(),
  }));
  assert.ok(crossing);
  assert.equal(
    townStateMessage({ state: crossing }, 'zh-CN').content,
    '【当前小镇状态】\n地点：街角 · 斑马线\n动作：正在过街\n阶段：在路上\n目的地：超市',
  );
  const arrived = await readTownPromptState(async () => ({
    scene: 'supermarket',
    point: 'browse_produce',
    activity: 'browsing_produce',
    updatedAt: Date.now(),
  }));
  assert.ok(arrived);
  assert.equal(
    townStateMessage({ state: arrived }, 'zh-CN').content,
    '【当前小镇状态】\n地点：超市 · 生鲜区\n动作：正在逛生鲜区\n阶段：已到达',
  );
  assert.match(townSystemInstruction('zh-CN'), /你在 LimeA 小镇有自己的日常/);
});

test('expired travel uses the most recently reached scene without a destination', async () => {
  const stopped = await readTownPromptState(async () => ({
    scene: 'street_corner',
    point: 'side_crosswalk_west',
    activity: 'crossing',
    destination: 'supermarket',
    updatedAt: Date.now() - 20_000,
  }));
  assert.ok(stopped);
  assert.equal(stopped.activity, 'idle');
  assert.equal(stopped.destination, undefined);
  const text = townStateMessage({ state: stopped }, 'en-US').content;
  assert.match(String(text), /Street corner/);
  assert.doesNotMatch(String(text), /Crossing|Destination/);
});

test('expanded streets report a crossing and the destination without trusting input labels', async () => {
  const recorded = {
    scene: 'east_junction',
    point: 'east_crosswalk_wait',
    activity: 'crossing',
    destination: 'riverside_plaza',
    updatedAt: Date.now(),
  };
  const crossing = await readTownPromptState(async () => recorded);
  assert.ok(crossing);
  assert.equal(
    townStateMessage({ state: crossing }, 'zh-CN').content,
    '【当前小镇状态】\n地点：东街口 · 斑马线\n动作：正在过街\n阶段：在路上\n目的地：滨河广场',
  );
  assert.equal(await readTownPromptState(async () => ({ ...recorded, scene: 'cinema' })), null);
  assert.equal(
    await readTownPromptState(async () => ({ ...recorded, location: 'unverified text' })),
    null,
  );
});

test('park and café activities are projected only at their confirmed visit points', async () => {
  for (const [scene, point, activity, place, label] of [
    ['park', 'park_lookout', 'watching_water', '公园 · 木平台', '在水边看看'],
    ['cafe', 'order_at_counter', 'browsing_cafe', '咖啡厅 · 吧台', '在咖啡厅吧台边看看'],
  ] as const) {
    const recorded = { scene, point, activity, updatedAt: Date.now() };
    const state = await readTownPromptState(async () => recorded);
    assert.ok(state);
    const text = String(townStateMessage({ state }, 'zh-CN').content);
    assert.ok(text.includes(place));
    assert.ok(text.includes(label));
    assert.equal(
      await readTownPromptState(async () => ({ ...recorded, point: 'from_street' })),
      null,
    );
  }
});

test('an expanded activity requires its confirmed scene and point', async () => {
  const recorded = {
    scene: 'cinema',
    point: 'cinema_watch',
    activity: 'watching_film',
    updatedAt: Date.now(),
  };
  const state = await readTownPromptState(async () => recorded);
  assert.ok(state);
  assert.equal(
    townStateMessage({ state }, 'en-US').content,
    '[Current Town State]\nLocation: Breeze Cinema · Screen One\nActivity: Watching a movie\nPhase: Arrived',
  );
  assert.equal(
    await readTownPromptState(async () => ({ ...recorded, point: 'cinema_ticket' })),
    null,
  );
  assert.equal(await readTownPromptState(async () => ({ ...recorded, scene: 'arcade' })), null);
});

test('home activities use the appropriate furniture area and agree with the panel status', async () => {
  for (const [point, activity, area, label] of [
    ['home_breakfast', 'having_breakfast', '餐桌', '正在吃早餐'],
    ['home_sofa', 'watching_tv', '客厅', '在沙发上看电视'],
    ['home_sofa', 'resting_sofa', '客厅', '在沙发上休息'],
    ['home_balcony', 'watching_street', '阳台', '在阳台看街景'],
    ['home_computer', 'using_computer', '电竞房', '在电竞桌前用电脑'],
    ['home_bed', 'sleeping', '卧室', '正在睡觉'],
  ] as const) {
    const row = { scene: 'home', point, activity, updatedAt: Date.now() };
    const state = await readTownPromptState(async () => row);
    assert.ok(state);
    assert.equal(
      townStateMessage({ state }, 'zh-CN').content,
      `【当前小镇状态】\n地点：家 · ${area}\n动作：${label}\n阶段：已到达`,
    );
    assert.equal(await readTownPromptState(async () => ({ ...row, point: 'home_idle' })), null);
  }
});

test('paused resident snapshots preserve the last reached point', async () => {
  const state = await readTownPromptState(async () => ({
    scene: 'street_corner',
    point: 'side_crosswalk_west',
    activity: 'crossing',
    destination: 'supermarket',
    updatedAt: Date.now() - 20_000,
    paused: true,
    residentGeneration: 4,
  }));
  assert.ok(state);
  assert.equal(state.residentGeneration, 4);
  assert.match(String(townStateMessage({ state }, 'zh-CN').content), /阶段：已暂停/);
});

test('unavailable or inconsistent data supplies no activity to the model', async () => {
  for (const state of [
    null,
    {
      scene: 'supermarket',
      activity: 'browsing_produce',
      point: 'checkout',
      updatedAt: Date.now(),
    },
    { scene: 'home', activity: 'crossing', point: 'home_idle', updatedAt: Date.now() },
    { scene: 'home', activity: 'idle', point: 'home_idle', updatedAt: Date.now(), extra: 'text' },
  ]) {
    assert.equal(await readTownPromptState(async () => state), null);
  }
  assert.equal(
    await readTownPromptState(async () => {
      throw new Error('plugin unavailable');
    }),
    null,
  );
});

const baseEventSnapshot = {
  scene: 'cafe',
  point: 'order_at_counter',
  activity: 'browsing_cafe',
  updatedAt: Date.now(),
  residentGeneration: 2,
};

test('在同一条提示中提供位置、小镇时钟和两条有长度限制的近期事件', async () => {
  const longText = '🌿'.repeat(150);
  const input = ['  在咖啡厅偶遇朋友  ', longText, '第三条应被丢弃'];
  const state = await readTownPromptState(async () => ({
    ...baseEventSnapshot,
    recentEvents: input,
  }));
  const recentEvents = parseTownRecentEvents(input);
  const clock = { mode: 'virtual' as const, at: new Date(2026, 10, 29, 14, 20).getTime() };
  assert.ok(state);
  assert.deepEqual(state, baseEventSnapshot);
  assert.deepEqual(recentEvents, ['在咖啡厅偶遇朋友', '🌿'.repeat(120)]);

  const zhMsg = townStateMessage({ state, clock, recentEvents: recentEvents! }, 'zh-CN');
  assert.equal(zhMsg.role, 'user');
  assert.ok(typeof zhMsg.content === 'string');
  assert.match(zhMsg.content, /地点：咖啡厅 · 吧台/);
  assert.match(zhMsg.content, /小镇时间：14:20（虚拟时间）\n近期小镇见闻：\n- 在咖啡厅偶遇朋友/);
  assert.equal(zhMsg.content.includes('第三条应被丢弃'), false);
});

test('未知活动只提供已知场景，未知的可选目的地不影响仍在行走的状态', async () => {
  const state = await readTownPromptState(async () => ({
    scene: 'riverside_plaza',
    point: 'plaza_fountain_s',
    activity: 'daily_new_activity',
    updatedAt: Date.now(),
  }));
  assert.ok(state);
  assert.equal(townStateMessage({ state }, 'zh-CN').content, '【当前小镇状态】\n地点：滨河广场');
  const walking = await readTownPromptState(async () => ({
    ...state,
    activity: 'walking',
    destination: 'future_scene',
  }));
  assert.ok(walking);
  assert.equal(walking.destination, undefined);
  assert.match(String(townStateMessage({ state: walking }, 'zh-CN').content), /阶段：在路上/);
});

test('近期事件可以单独传入，非法或空白列表降级', async () => {
  const invalid = [123, { bad: true }];
  assert.equal(parseTownRecentEvents(invalid), undefined);
  assert.equal(parseTownRecentEvents([' ', '\n']), undefined);
  const state = await readTownPromptState(async () => ({
    ...baseEventSnapshot,
    recentEvents: invalid,
  }));
  assert.deepEqual(state, baseEventSnapshot);
  const msg = townStateMessage(
    { state: null, recentEvents: ['Saw a friend at the park.'] },
    'en-US',
  );
  assert.equal(
    msg.content,
    '[Current Town State]\nRecent town events:\n- Saw a friend at the park.',
  );
});

test('小镇时钟按本地分钟显示，可在没有位置时单独提供', async () => {
  const signal = new AbortController().signal;
  const clock = await readTownPromptClock(
    async () => ({ mode: 'real', at: new Date(2026, 10, 26, 0, 4, 59, 999).getTime() }),
    signal,
  );
  assert.ok(clock);
  assert.equal(
    townStateMessage({ state: null, clock }, 'en-US').content,
    '[Current Town State]\nTown time: 00:04 (real time)',
  );
  for (const value of [
    null,
    { mode: 'server', at: 0 },
    { mode: 'real', at: -1 },
    { mode: 'virtual', at: 1.5 },
    { mode: 'real', at: 8.64e15 + 1 },
    { mode: 'virtual', at: 0, extra: 'unverified text' },
  ]) {
    assert.equal(await readTownPromptClock(async () => value, signal), null);
  }
  let called = false;
  await readTownPromptClock(async () => {
    called = true;
    return clock;
  }, AbortSignal.abort());
  assert.equal(called, false);
});
