import assert from 'node:assert/strict';
import test from 'node:test';
import { nextMomentDueAt, nextMomentWindowAt } from './activity-schedule.ts';

const minute = 60_000;
const now = Date.UTC(2026, 10, 22);
const defaults = { now, action: 'post', pace: 'regular', level: 'medium', random: 0.5 } as const;

test('发圈、评论和点赞分别遵循全圈与个人档位的乘积', () => {
  assert.equal(nextMomentDueAt(defaults), now + 120 * minute);
  assert.equal(nextMomentDueAt({ ...defaults, action: 'comment' }), now + 40 * minute);
  assert.equal(nextMomentDueAt({ ...defaults, action: 'like' }), now + 20 * minute);
  assert.equal(nextMomentDueAt({ ...defaults, pace: 'quiet', level: 'low' }), now + 480 * minute);
  assert.equal(nextMomentDueAt({ ...defaults, pace: 'lively', level: 'high' }), now + 30 * minute);
  assert.equal(nextMomentDueAt({ ...defaults, pace: 'quiet', level: 'high' }), now + 120 * minute);
});

test('关闭的动作不会获得首次或后续的机会，首次入圈会有短暂错峰', () => {
  assert.equal(nextMomentDueAt({ ...defaults, level: 'off', first: true }), null);
  assert.equal(nextMomentDueAt({ ...defaults, level: 'off' }), null);
  assert.equal(nextMomentDueAt({ ...defaults, first: true, random: 0 }), now + 15_000);
  assert.equal(nextMomentDueAt({ ...defaults, first: true, random: 1 }), now + 45_000);
  assert.equal(nextMomentDueAt({ ...defaults, random: 0 }), now + 96 * minute);
  assert.equal(nextMomentDueAt({ ...defaults, random: 1 }), now + 144 * minute);
});

test('从恢复时刻重新排下一个动作及全圈机会，离线时间不折算为积压', () => {
  const resumed = now + 7 * 24 * 60 * minute;
  assert.equal(nextMomentDueAt({ ...defaults, now: resumed }), resumed + 120 * minute);
  assert.equal(nextMomentWindowAt(resumed, 'quiet'), resumed + 10 * minute);
  assert.equal(nextMomentWindowAt(resumed, 'regular'), resumed + 5 * minute);
  assert.equal(nextMomentWindowAt(resumed, 'lively'), resumed + 2 * minute);
});
