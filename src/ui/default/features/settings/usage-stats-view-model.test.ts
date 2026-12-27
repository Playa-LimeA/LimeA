import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildHeatmapActivities,
  buildUsageChartData,
  levelForValue,
} from './usage-stats-view-model.ts';

test('趋势与占比使用区间总量，按相同顺序合并前六名以外的模型', () => {
  const models = ['vendor.a/model', null, 'date', 'rest', 'a', 'b', 'c', 'd'].map((modelId, i) => ({
    modelId,
    totalTokens: 8 - i,
    inputTokens: 8 - i,
    outputTokens: 0,
    requestCount: 1,
    share: (8 - i) / 36,
  }));
  const { total, series, rows } = buildUsageChartData(
    {
      models,
      dailyModelUsage: [
        { date: '2026-12-25', models: [] },
        { date: '2026-12-26', models: [...models].reverse() },
      ],
    },
    '其他',
  );
  assert.equal(total, 36);
  assert.deepEqual(
    series.map((entry) => entry.label),
    ['vendor.a/model', '—', 'date', 'rest', 'a', 'b', '其他'],
  );
  assert.equal(series.at(-1)?.share, 3 / 36);
  assert.deepEqual(
    series.map((entry) => entry.totalTokens),
    [8, 7, 6, 5, 4, 3, 3],
  );
  assert.deepEqual(rows, [
    {
      date: '2026-12-25',
      model0: 0,
      model1: 0,
      model2: 0,
      model3: 0,
      model4: 0,
      model5: 0,
      rest: 0,
    },
    {
      date: '2026-12-26',
      model0: 8,
      model1: 7,
      model2: 6,
      model3: 5,
      model4: 4,
      model5: 3,
      rest: 3,
    },
  ]);
});

test('区间无用量时不生成图例和虚假的其他项', () => {
  assert.deepEqual(buildUsageChartData({ models: [], dailyModelUsage: [] }, '其他'), {
    total: 0,
    series: [],
    rows: [],
  });
});

test('热力图用不同深浅区分中低用量', () => {
  assert.deepEqual(
    [0, 40, 125, 375, 750, 1_000].map((value) => levelForValue(value, 1_000)),
    [0, 1, 2, 3, 4, 4],
  );
  assert.equal(levelForValue(0, 0), 0);
});

test('活动日历按自然周填格，保留每周和累计的用量以及填充高度', () => {
  const today = new Date(2026, 10, 19);
  const days = [
    { iso: '2025-11-22', tokens: 80_000 },
    { iso: '2025-12-01', tokens: 20 },
    { iso: '2026-11-08', tokens: 125 },
    { iso: '2026-11-19', tokens: 875 },
  ];
  const daily = buildHeatmapActivities(days, 'daily', today);
  const weekly = buildHeatmapActivities(days, 'weekly', today);
  const cumulative = buildHeatmapActivities(days, 'cumulative', today);

  assert.equal(daily.length, 52 * 7);
  assert.equal(new Set(daily.map((day) => day.date)).size, daily.length);
  assert.equal(daily[0]?.date, '2025-11-23');
  assert.deepEqual(
    daily.find((day) => day.date === '2025-12-01'),
    {
      date: '2025-12-01',
      count: 20,
      level: 1,
    },
  );
  assert.deepEqual(
    daily.find((day) => day.date === '2026-11-08'),
    {
      date: '2026-11-08',
      count: 125,
      level: 2,
    },
  );
  assert.deepEqual(
    weekly.slice(-14, -7).map((day) => day.level),
    [0, 0, 0, 0, 0, 0, 2],
  );
  assert.equal(weekly.at(-1)?.count, 875);
  assert.equal(cumulative.at(-1)?.count, 1_020);
  assert.deepEqual(cumulative.at(-1)?.week, { start: '2026-11-15', end: '2026-11-21' });
});

test('没有用量时仍提供完整的零值日历', () => {
  const activities = buildHeatmapActivities([], 'daily', new Date(2026, 10, 19));
  assert.equal(activities.length, 52 * 7);
  assert.ok(activities.every(({ count, level }) => count === 0 && level === 0));
});
