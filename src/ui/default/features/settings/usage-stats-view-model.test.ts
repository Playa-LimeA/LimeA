import assert from 'node:assert/strict';
import test from 'node:test';
import { buildHeatmapActivities, levelForValue } from './usage-stats-view-model.ts';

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
