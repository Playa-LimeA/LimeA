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

export const GRAPH_ROW_HEIGHT = 34;
export const GRAPH_LANE_WIDTH = 14;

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

    if (!firstParent) {
      lanes[lane] = null;
    } else {
      // 第一个父提交若已有一条车道在等它（分支在这里汇入主干），就把本车道收起来，
      // 只留一条连到那条车道的曲线；否则由本车道继续承载。
      const waiting = lanes.findIndex((hash, index) => index !== lane && hash === firstParent);
      if (waiting !== -1) {
        lanes[lane] = null;
        branches.push(waiting);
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
      toBottom: Boolean(firstParent),
      branches,
    });
  }

  return rows;
}
