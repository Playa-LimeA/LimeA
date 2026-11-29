import assert from 'node:assert/strict';
import test from 'node:test';
import { createTownRunAccess } from '../bootstrap/town-run-access.ts';
import { readTownPromptState, townStateMessage, townSystemInstruction } from './town-context.ts';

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
    townStateMessage(crossing, 'zh-CN').content,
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
    townStateMessage(arrived, 'zh-CN').content,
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
  const text = townStateMessage(stopped, 'en-US').content;
  assert.match(String(text), /Street corner/);
  assert.doesNotMatch(String(text), /Crossing|Destination/);
});

test('park and café activities are projected only at their confirmed visit points', async () => {
  for (const [scene, point, activity, place, label] of [
    ['park', 'park_lookout', 'watching_water', '公园 · 木平台', '在水边看看'],
    ['cafe', 'order_at_counter', 'browsing_cafe', '咖啡厅 · 吧台', '在咖啡厅吧台边看看'],
  ] as const) {
    const recorded = { scene, point, activity, updatedAt: Date.now() };
    const state = await readTownPromptState(async () => recorded);
    assert.ok(state);
    const text = String(townStateMessage(state, 'zh-CN').content);
    assert.ok(text.includes(place));
    assert.ok(text.includes(label));
    assert.equal(
      await readTownPromptState(async () => ({ ...recorded, point: 'from_street' })),
      null,
    );
  }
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
      townStateMessage(state, 'zh-CN').content,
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
  assert.match(String(townStateMessage(state, 'zh-CN').content), /阶段：已暂停/);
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

test('readTownPromptState 严格校验并截断 recentEvents（最多 2 条、每条 ≤ 120 字符）', async () => {
  const longText = '早'.repeat(150);
  const state = await readTownPromptState(
    async () => ({
      ...baseEventSnapshot,
      recentEvents: ['  在咖啡厅偶遇朋友  ', longText, '第三条应被丢弃'],
    }),
    { includeRecentEvents: true },
  );
  assert.ok(state);
  assert.equal(state.recentEvents?.length, 2);
  assert.equal(state.recentEvents?.[0], '在咖啡厅偶遇朋友');
  assert.equal([...state.recentEvents![1]!].length, 120);

  const zhMsg = townStateMessage(state, 'zh-CN');
  assert.equal(zhMsg.role, 'user');
  assert.ok(typeof zhMsg.content === 'string');
  assert.ok(zhMsg.content.includes('【当前小镇状态】'));
  assert.ok(zhMsg.content.includes('近期小镇见闻：'));
  assert.ok(zhMsg.content.includes('- 在咖啡厅偶遇朋友'));
  assert.equal(zhMsg.content.includes('第三条应被丢弃'), false);

  const enMsg = townStateMessage(state, 'en-US');
  assert.ok(typeof enMsg.content === 'string' && enMsg.content.includes('Recent town events:'));
});

test('开关关闭或字段非法时忽略 recentEvents，基础小镇状态照常保留', async () => {
  const withoutFlag = await readTownPromptState(async () => ({
    ...baseEventSnapshot,
    recentEvents: ['不应该注入的事件'],
  }));
  assert.ok(withoutFlag);
  assert.equal(withoutFlag.recentEvents, undefined);

  const malformed = await readTownPromptState(
    async () => ({
      ...baseEventSnapshot,
      recentEvents: [123, { bad: true }],
    }),
    { includeRecentEvents: true },
  );
  assert.ok(malformed);
  assert.equal(malformed.recentEvents, undefined);
});

test('createTownRunAccess 仅在 chat 模式、支持事件且开关开启时注入 recentEvents，Team 模式绝不注入', async () => {
  let enabled = false;
  let eventsCapable = true;
  const access = createTownRunAccess({
    installation: () => ({ key: 'inst:1', residency: true, events: eventsCapable }),
    role: async () => 'alice',
    read: async () => ({
      ...baseEventSnapshot,
      recentEvents: ['在公园偶遇了老朋友。'],
    }),
    eventsEnabled: async () => enabled,
  });

  const disabledPrompt = await access.prompt(
    { mode: 'chat', runId: 'run-1', sessionId: 's1' },
    'alice',
  );
  assert.ok(disabledPrompt?.state);
  assert.equal(disabledPrompt.state.recentEvents, undefined);

  enabled = true;
  const enabledPrompt = await access.prompt(
    { mode: 'chat', runId: 'run-2', sessionId: 's1' },
    'alice',
  );
  assert.deepEqual(enabledPrompt?.state?.recentEvents, ['在公园偶遇了老朋友。']);

  eventsCapable = false;
  const incapablePrompt = await access.prompt(
    { mode: 'chat', runId: 'run-3', sessionId: 's1' },
    'alice',
  );
  assert.ok(incapablePrompt?.state);
  assert.equal(incapablePrompt.state.recentEvents, undefined);

  eventsCapable = true;
  const teamPrompt = await access.prompt(
    { mode: 'group', runId: 'run-4', sessionId: 'team:g1' },
    'alice',
  );
  assert.equal(teamPrompt, undefined);
});
