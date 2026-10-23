import assert from 'node:assert/strict';
import test from 'node:test';
import type { GitGraphCommit } from '../../../../../shared/contracts/git.ts';
import {
  GRAPH_LANE_WIDTH,
  GRAPH_PADDING_X,
  GRAPH_ROW_HEIGHT,
  buildGeometry,
  layoutGraph,
} from './git-graph-layout.ts';

function commit(hash: string, parents: string[]): GitGraphCommit {
  return {
    hash,
    shortHash: hash.slice(0, 7),
    subject: hash,
    author: 'tester',
    timestamp: 0,
    parents,
    refs: [],
  };
}

test('直线历史：单车道，无分叉', () => {
  const rows = layoutGraph([commit('a', ['b']), commit('b', ['c']), commit('c', [])]);

  assert.deepEqual(
    rows.map((row) => row.lane),
    [0, 0, 0],
  );
  assert.deepEqual(
    rows.map((row) => row.laneCount),
    [1, 1, 1],
  );
  assert.deepEqual(
    rows.map((row) => row.branches),
    [[], [], []],
  );
});

test('分支汇入主干：压成两条车道并画一条合流曲线', () => {
  // a、d 是两条分支的尖端，父提交都是 b；b 之后是 c。
  const rows = layoutGraph([
    commit('a', ['b']),
    commit('d', ['b']),
    commit('e', ['b']),
    commit('b', ['c']),
    commit('c', []),
  ]);

  assert.equal(rows[0]?.lane, 0);
  assert.equal(rows[1]?.lane, 1);
  assert.deepEqual(rows[1]?.branches, [0]);
  // 汇入之后本车道不再向下延伸，否则会出现悬空短线。
  assert.equal(rows[1]?.toBottom, false);
  assert.equal(Math.max(...rows.map((row) => row.laneCount)), 2);
  assert.deepEqual(rows[4]?.branches, []);
  assert.equal(rows[4]?.lane, 0);
});

test('合并提交：额外父提交占一条新车道', () => {
  const rows = layoutGraph([
    commit('m', ['x', 'y']),
    commit('x', ['z']),
    commit('y', ['z']),
    commit('z', []),
  ]);

  assert.equal(rows[0]?.lane, 0);
  assert.deepEqual(rows[0]?.branches, [1]);
  assert.equal(rows[2]?.lane, 1);
  // y 的父提交 z 已经在 lane 0 等它，所以 y 汇入而不是再开一条。
  assert.deepEqual(rows[2]?.branches, [0]);
  assert.equal(rows[3]?.lane, 0);
});

test('几何：节点落在行中心，尺寸按车道与行数推算', () => {
  const rows = layoutGraph([commit('a', ['b']), commit('b', ['c']), commit('c', [])]);
  const geometry = buildGeometry(rows);

  assert.equal(geometry.height, rows.length * GRAPH_ROW_HEIGHT);
  assert.equal(geometry.width, GRAPH_PADDING_X * 2);
  assert.deepEqual(
    geometry.nodes.map((node) => [node.x, node.y]),
    [GRAPH_ROW_HEIGHT / 2, GRAPH_ROW_HEIGHT * 1.5, GRAPH_ROW_HEIGHT * 2.5].map((y) => [
      GRAPH_PADDING_X,
      y,
    ]),
  );
});

test('几何：多车道时宽度随车道数增长', () => {
  const rows = layoutGraph([
    commit('m', ['x', 'y']),
    commit('x', ['z']),
    commit('y', ['z']),
    commit('z', []),
  ]);
  const geometry = buildGeometry(rows);

  assert.equal(geometry.width, GRAPH_PADDING_X * 2 + GRAPH_LANE_WIDTH);
});

test('不变量：每条向下的竖线在下一行都必须有延续', () => {
  const rows = layoutGraph([
    commit('a', ['b']),
    commit('d', ['b']),
    commit('e', ['b']),
    commit('b', ['c']),
    commit('c', []),
  ]);

  const dangling = rows.filter((row, index) => {
    if (!row.toBottom) return false;
    const next = rows[index + 1];
    if (!next) return true;
    const continues = (next.lane === row.lane && next.fromTop) || next.through.includes(row.lane);
    return !continues;
  });

  assert.deepEqual(dangling, []);
});
