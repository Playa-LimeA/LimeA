import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isCorrectGuess,
  mentionsAnswer,
  painterScore,
  rankPlayers,
  rankPoints,
  timePoints,
} from './scoring.ts';

test('时间分按 15 秒一档，档位起点包含在内', () => {
  assert.equal(timePoints(0), 50);
  assert.equal(timePoints(14.9), 50);
  assert.equal(timePoints(15), 40);
  assert.equal(timePoints(44.9), 30);
  assert.equal(timePoints(75), 6);
  assert.equal(timePoints(90), 6);
});

test('名次分第 4 名起相同', () => {
  assert.deepEqual([1, 2, 3, 4, 6].map(rankPoints), [30, 20, 12, 6, 6]);
});

test('画家按猜中比例得分，30 秒内有人猜中另加奖励', () => {
  assert.deepEqual(painterScore(2, 3, 12), { share: 40, quickBonus: 20, total: 60 });
  assert.deepEqual(painterScore(1, 3, 30), { share: 20, quickBonus: 0, total: 20 });
  assert.deepEqual(painterScore(0, 3, undefined), { share: 0, quickBonus: 0, total: 0 });
});

test('同分依次比较第一个答对次数和猜对总次数，仍相同则并列', () => {
  const ranked = rankPlayers([
    { id: 'a', total: 100, firstCorrectCount: 1, correctCount: 2 },
    { id: 'b', total: 100, firstCorrectCount: 2, correctCount: 2 },
    { id: 'c', total: 100, firstCorrectCount: 1, correctCount: 2 },
    { id: 'd', total: 120, firstCorrectCount: 0, correctCount: 1 },
  ]);
  assert.deepEqual(
    ranked.map((player) => [player.id, player.place]),
    [
      ['d', 1],
      ['b', 2],
      ['a', 3],
      ['c', 3],
    ],
  );
});

test('十人结算时连续并列者共享名次，下一组按实际位置排名', () => {
  const scores = [105, 104, 104, 104, 104, 104, 104, 92, 92, 90];
  const ranked = rankPlayers(
    scores.map((total, index) => ({
      id: String(index),
      total,
      firstCorrectCount: 0,
      correctCount: 0,
    })),
  );
  assert.deepEqual(
    ranked.map((player) => player.place),
    [1, 2, 2, 2, 2, 2, 2, 8, 8, 10],
  );
});

test('自定义单轮时长按总时长等比切分时间档与画家快速奖励', () => {
  // 60 秒：每 10 秒一档，快速奖励阈值 20 秒
  assert.equal(timePoints(9.9, 60), 50);
  assert.equal(timePoints(10, 60), 40);
  assert.equal(timePoints(50, 60), 6);
  assert.equal(timePoints(60, 60), 6);
  assert.deepEqual(painterScore(1, 2, 19.9, 60), { share: 30, quickBonus: 20, total: 50 });
  assert.deepEqual(painterScore(1, 2, 20, 60), { share: 30, quickBonus: 0, total: 30 });

  // 180 秒：每 30 秒一档，快速奖励阈值 60 秒
  assert.equal(timePoints(29.9, 180), 50);
  assert.equal(timePoints(30, 180), 40);
  assert.equal(timePoints(150, 180), 6);
  assert.deepEqual(painterScore(1, 2, 59.9, 180), { share: 30, quickBonus: 20, total: 50 });
  assert.deepEqual(painterScore(1, 2, 60, 180), { share: 30, quickBonus: 0, total: 30 });
});

test('答案比较前去掉标点、空格和语气字', () => {
  assert.ok(isCorrectGuess(' 是猫吗？', '猫'));
  assert.ok(isCorrectGuess('ＣＡＴ', 'cat'));
  assert.ok(isCorrectGuess('小猫', '猫', ['小猫']));
  assert.ok(!isCorrectGuess('猫咪', '猫'));
  assert.ok(!isCorrectGuess('？', '？'));
  assert.ok(mentionsAnswer('这不就是雨伞嘛哈哈', '雨伞'));
});
