import type { GitGraphCommit } from '../../../../../shared/contracts/git';

/**
 * 提交图谱的车道布局。
 *
 * 纯函数：输入是 git 给的提交（新 → 旧，含父提交哈希），输出每一行该画什么。
 * 不在这里算像素坐标，只给车道编号；渲染层按行高/车道宽换算。
 *
 * 规则很朴素，但覆盖了绝大多数历史形状：
 *   - 提交已在某条车道上（上一行某车道的“下一个预期提交”）→ 就地落点，第一父提交接管该车道
 *   - 提交不在任何车道上（新分支的尖端）→ 占用第一条空车道，从本行开始
 *   - 额外父提交（合并）→ 找到已在等待它的车道，否则占一条空车道，并记一条分叉线
 */

export const GRAPH_ROW_HEIGHT = 32;
export const GRAPH_LANE_WIDTH = 14;
export const GRAPH_PADDING_X = 12;

export interface GraphRow {
  commit: GitGraphCommit;
  /** 本提交点所在车道。 */
  lane: number;
  /** 本行需要画几条车道。 */
  laneCount: number;
  /** 贯穿整行的车道（不经过提交点）。 */
  through: number[];
  /** 提交点上方是否有连线；新分支尖端为 false。 */
  fromTop: boolean;
  /** 提交点下方是否有连线；根提交为 false。 */
  toBottom: boolean;
  /** 从提交点分叉到其它车道的目标车道。 */
  branches: number[];
}

export function layoutGraph(commits: GitGraphCommit[]): GraphRow[] {
  const lanes: Array<string | null> = [];
  const rows: GraphRow[] = [];

  for (const commit of commits) {
    let lane = lanes.indexOf(commit.hash);
    const isNew = lane === -1;

    if (isNew) {
      const free = lanes.indexOf(null);
      if (free === -1) {
        lanes.push(commit.hash);
        lane = lanes.length - 1;
      } else {
        lane = free;
        lanes[free] = commit.hash;
      }
    }

    const before = lanes.slice();
    const [firstParent, ...extraParents] = commit.parents;
    const branches: number[] = [];
    let mergedIntoWaitingLane = false;

    if (!firstParent) {
      lanes[lane] = null;
    } else {
      // 第一个父提交若已有一条车道在等它（分支在这里汇入主干），就把本车道收起来，
      // 只留一条连到那条车道的曲线；否则由本车道继续承载。
      const waiting = lanes.findIndex((hash, index) => index !== lane && hash === firstParent);
      if (waiting !== -1) {
        lanes[lane] = null;
        branches.push(waiting);
        // 本车道在这里汇入别的车道，下面那一截由曲线接管，不能再画竖线。
        mergedIntoWaitingLane = true;
      } else {
        lanes[lane] = firstParent;
      }
    }

    for (const parent of extraParents) {
      const waiting = lanes.indexOf(parent);
      if (waiting !== -1) {
        if (waiting !== lane) branches.push(waiting);
        continue;
      }
      const free = lanes.indexOf(null);
      const target = free === -1 ? lanes.length : free;
      if (free === -1) lanes.push(parent);
      else lanes[free] = parent;
      if (target !== lane) branches.push(target);
    }

    const laneCount = Math.max(before.length, lanes.length);
    const through: number[] = [];
    for (let index = 0; index < laneCount; index += 1) {
      if (index === lane) continue;
      const top = before[index] ?? null;
      const bottom = lanes[index] ?? null;
      if (top !== null && top === bottom) through.push(index);
    }

    rows.push({
      commit,
      lane,
      laneCount,
      through,
      fromTop: !isNew,
      toBottom: Boolean(firstParent) && !mergedIntoWaitingLane,
      branches,
    });
  }

  return rows;
}

export interface GraphGeometry {
  width: number;
  height: number;
  /** 所有连线，lane 只用来取颜色。 */
  paths: Array<{ id: string; lane: number; d: string }>;
  nodes: Array<{ hash: string; lane: number; x: number; y: number }>;
}

/**
 * 把车道布局换算成绝对坐标。
 *
 * 整张图只画一个 SVG（而不是每行一个），相邻行的线段严格首尾相接，
 * 不会因为行与行之间的半像素缝隙出现断点——这也是它看起来“顺滑”的关键。
 */
export function buildGeometry(rows: GraphRow[]): GraphGeometry {
  const laneCount = Math.max(1, ...rows.map((row) => row.laneCount));
  const width = GRAPH_PADDING_X * 2 + (laneCount - 1) * GRAPH_LANE_WIDTH;
  const x = (lane: number) => GRAPH_PADDING_X + lane * GRAPH_LANE_WIDTH;
  const height = rows.length * GRAPH_ROW_HEIGHT;
  const paths: GraphGeometry['paths'] = [];
  const nodes: GraphGeometry['nodes'] = [];

  rows.forEach((row, index) => {
    const top = index * GRAPH_ROW_HEIGHT;
    const middle = top + GRAPH_ROW_HEIGHT / 2;
    const bottom = top + GRAPH_ROW_HEIGHT;

    for (const lane of row.through) {
      paths.push({
        id: `t${index}-${lane}`,
        lane,
        d: `M ${x(lane)} ${top} L ${x(lane)} ${bottom}`,
      });
    }
    if (row.fromTop) {
      paths.push({
        id: `u${index}`,
        lane: row.lane,
        d: `M ${x(row.lane)} ${top} L ${x(row.lane)} ${middle}`,
      });
    }
    if (row.toBottom) {
      paths.push({
        id: `d${index}`,
        lane: row.lane,
        d: `M ${x(row.lane)} ${middle} L ${x(row.lane)} ${bottom}`,
      });
    }
    row.branches.forEach((lane, order) => {
      paths.push({
        id: `b${index}-${order}`,
        lane,
        d:
          `M ${x(row.lane)} ${middle} ` +
          `C ${x(row.lane)} ${middle + GRAPH_ROW_HEIGHT * 0.4}, ` +
          `${x(lane)} ${bottom - GRAPH_ROW_HEIGHT * 0.4}, ${x(lane)} ${bottom}`,
      });
    });

    nodes.push({ hash: row.commit.hash, lane: row.lane, x: x(row.lane), y: middle });
  });

  return { width, height, paths, nodes };
}
