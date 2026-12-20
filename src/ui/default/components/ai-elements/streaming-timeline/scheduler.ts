import type { StreamingBoundaryEntry } from './boundary-store.ts';
import { segmentGraphemes } from './rehype-streaming-presentation.ts';

export const FADE_DURATION_MS = 300;
export const DEFAULT_STAGGER_MS = 24;
export const MAX_BACKLOG_MS = 480;
export const TIMELINE_EASING = 'cubic-bezier(0.22, 0.61, 0.36, 1)';

const LOOKAHEAD_WINDOW = 16;
const HR_MARKER_CHARS = new Set(['-', '*', '_']);
const MARKDOWN_SYNTAX_CHARS = new Set([
  '-',
  '*',
  '~',
  '[',
  ']',
  '|',
  '`',
  '$',
  '#',
  '>',
  '_',
  '(',
  ')',
  '!',
  '+',
]);
const WHITESPACE_ONLY = /^\s+$/;

export type TimelineUnitKind = 'char' | 'object';

export interface TimelineDomUnit<El = unknown> {
  el: El;
  kind: TimelineUnitKind;
  /** 字元单元为字素文本，独立对象为对象类别（如 hr / math-inline / code-block / image / file-ref）。 */
  token: string;
}

export interface ScheduledUnit<El = unknown> extends TimelineDomUnit<El> {
  startTime: number;
  settled: boolean;
}

export interface TimelineState<El = unknown> {
  items: ScheduledUnit<El>[];
  settledPrefixCount: number;
  lastScheduledStartTime: number;
  boundaryApplied: boolean;
}

export interface ReconcileResult<El = unknown> {
  items: ScheduledUnit<El>[];
  /** 新创建或重建、且尚未完成淡入的 DOM 单元（需要写入延迟与动画属性）。 */
  toAnimate: ScheduledUnit<El>[];
  /** 刚达到终态的 DOM 单元（一次性清理临时动画属性，之后不再触碰）。 */
  newlySettled: El[];
  /** 已开始显现或已完成的单元数量。 */
  revealedCount: number;
  /** 最早的未来入场时刻（用于交互解锁定时器），无则为 null。 */
  nextRevealTime: number | null;
  /** 最早的未来淡入结束时刻（用于终态清理定时器），无则为 null。 */
  nextSettleTime: number | null;
}

export function createTimelineState<El = unknown>(): TimelineState<El> {
  return {
    items: [],
    settledPrefixCount: 0,
    lastScheduledStartTime: -Infinity,
    boundaryApplied: false,
  };
}

function sameToken<El>(a: TimelineDomUnit<El>, b: TimelineDomUnit<El>): boolean {
  return a.kind === b.kind && a.token === b.token;
}

function isSyntaxUnit<El>(unit: TimelineDomUnit<El>): boolean {
  return unit.kind === 'char' && MARKDOWN_SYNTAX_CHARS.has(unit.token);
}

/**
 * 估算快照文本对应的可见单元前缀数量：
 * - 若当前正文与快照文本完全一致，所有当前单元均来自快照，全部立即可见；
 * - 若快照与增量合并在同一帧渲染，按非空白字素子序列匹配快照覆盖的前缀。
 */
function resolveSnapshotImmediateCount<El>(
  domUnits: readonly TimelineDomUnit<El>[],
  boundary: StreamingBoundaryEntry,
  currentContent?: string,
): number {
  if (boundary.immediateUnitCount > 0) {
    return Math.min(boundary.immediateUnitCount, domUnits.length);
  }
  const snapText = boundary.immediateText;
  if (!snapText) return 0;
  if (currentContent !== undefined && currentContent === snapText) {
    return domUnits.length;
  }

  const snapChars = segmentGraphemes(snapText).filter((g) => !WHITESPACE_ONLY.test(g));
  if (snapChars.length === 0) return 0;

  let si = 0;
  let matchedUnits = 0;
  for (let ui = 0; ui < domUnits.length && si < snapChars.length; ui += 1) {
    const unit = domUnits[ui]!;
    if (unit.kind === 'object') {
      // 对象节点（公式、分隔线、图片、代码块、文件引用）在快照文本里对应一段语法；
      // 若后续字符仍能在快照剩余部分找到匹配，则说明该对象属于快照。
      const nextCharUnit = domUnits.slice(ui + 1).find((item) => item.kind === 'char');
      if (!nextCharUnit) {
        if (currentContent === undefined || currentContent.length <= snapText.length) {
          matchedUnits = ui + 1;
        }
        break;
      }
      const nextPos = snapChars.indexOf(nextCharUnit.token, si);
      if (nextPos >= 0) {
        matchedUnits = ui + 1;
        si = nextPos;
        continue;
      }
      break;
    }
    const maxLookahead = Math.min(snapChars.length - 1, si + LOOKAHEAD_WINDOW);
    let found = -1;
    for (let k = si; k <= maxLookahead; k += 1) {
      if (snapChars[k] === unit.token) {
        found = k;
        break;
      }
    }
    if (found < 0) break;
    matchedUnits = ui + 1;
    si = found + 1;
  }
  return matchedUnits;
}

/** 仅扫描未完成尾部，推进稳定前缀并收集刚结束淡入的节点，避免重扫旧字。 */
export function advanceSettledPrefix<El>(state: TimelineState<El>, now: number): El[] {
  const newlySettled: El[] = [];
  while (state.settledPrefixCount < state.items.length) {
    const item = state.items[state.settledPrefixCount]!;
    if (item.settled) {
      state.settledPrefixCount += 1;
      continue;
    }
    if (now >= item.startTime + FADE_DURATION_MS) {
      item.settled = true;
      newlySettled.push(item.el);
      state.settledPrefixCount += 1;
      continue;
    }
    break;
  }
  return newlySettled;
}

/** 计算已显现单元数（用于虚拟列表卸载时保存恢复边界）。 */
export function countRevealedUnits<El>(state: TimelineState<El>, now: number): number {
  let count = state.settledPrefixCount;
  for (let i = count; i < state.items.length; i += 1) {
    const item = state.items[i]!;
    if (item.settled || item.startTime <= now) {
      count = i + 1;
    } else {
      break;
    }
  }
  return count;
}

/**
 * 在一次 React 提交后、绘制前按阅读顺序对齐前后 DOM 单元，并为新增单元单调排期。
 * - 严格保持 `startTime[i] <= startTime[i + 1]`，绝不让后文追过前文；
 * - 相同 DOM 引用的旧单元零改写，保障长段落 O(delta) 更新；
 * - 重建节点按 token 对齐并继承原开始时刻，无缝接续等待或淡入进度。
 */
export function reconcileTimeline<El>(
  state: TimelineState<El>,
  domUnits: readonly TimelineDomUnit<El>[],
  now: number,
  options?: {
    initialBoundary?: StreamingBoundaryEntry | undefined;
    content?: string | undefined;
  },
): ReconcileResult<El> {
  const prevItems = state.items;
  const toAnimate: ScheduledUnit<El>[] = [];
  const newlySettled: El[] = [];

  // 1. 首次挂载且存在快照/重挂边界：前缀立即显示，仅尾部走淡入排程。
  if (prevItems.length === 0 && !state.boundaryApplied && options?.initialBoundary) {
    state.boundaryApplied = true;
    const immediateCount = resolveSnapshotImmediateCount(
      domUnits,
      options.initialBoundary,
      options.content,
    );
    if (immediateCount > 0) {
      const nextItems: ScheduledUnit<El>[] = [];
      const settledStart = now - FADE_DURATION_MS;
      for (let i = 0; i < immediateCount; i += 1) {
        nextItems.push({ ...domUnits[i]!, startTime: settledStart, settled: true });
      }
      const tailCount = domUnits.length - immediateCount;
      if (tailCount > 0) {
        const windowEnd = now + MAX_BACKLOG_MS;
        const batchStart = now;
        const step =
          tailCount <= 1
            ? 0
            : (tailCount - 1) * DEFAULT_STAGGER_MS <= windowEnd - batchStart
              ? DEFAULT_STAGGER_MS
              : (windowEnd - batchStart) / (tailCount - 1);
        for (let k = 0; k < tailCount; k += 1) {
          const startTime = batchStart + k * step;
          const unit: ScheduledUnit<El> = {
            ...domUnits[immediateCount + k]!,
            startTime,
            settled: false,
          };
          nextItems.push(unit);
          toAnimate.push(unit);
        }
        state.lastScheduledStartTime = Math.max(
          state.lastScheduledStartTime,
          nextItems[nextItems.length - 1]!.startTime,
        );
      }
      state.items = nextItems;
      state.settledPrefixCount = immediateCount;
      return buildResult(state, toAnimate, newlySettled, now);
    }
  } else if (domUnits.length > 0) {
    state.boundaryApplied = true;
  }

  // 2. 快路径：按严格 DOM 引用相等跳过未变化前缀（O(1) 零写入）。
  let prefixLen = 0;
  const maxPrefix = Math.min(prevItems.length, domUnits.length);
  while (
    prefixLen < maxPrefix &&
    domUnits[prefixLen]!.el === prevItems[prefixLen]!.el &&
    sameToken(domUnits[prefixLen]!, prevItems[prefixLen]!)
  ) {
    prefixLen += 1;
  }

  const nextItems: ScheduledUnit<El>[] = new Array<ScheduledUnit<El>>(domUnits.length);

  // 复用未变化前缀；仅对处于活跃尾部且刚刚完成的节点清理一次。
  const checkStart = Math.min(state.settledPrefixCount, prefixLen);
  for (let i = 0; i < prefixLen; i += 1) {
    const prev = prevItems[i]!;
    if (i >= checkStart && !prev.settled && now >= prev.startTime + FADE_DURATION_MS) {
      prev.settled = true;
      newlySettled.push(prev.el);
    }
    nextItems[i] = prev;
  }

  // 若全部 DOM 节点完全一致，无需进入尾部匹配。
  if (prefixLen === domUnits.length && prefixLen === prevItems.length) {
    state.items = nextItems;
    advanceSettledPrefix(state, now);
    return buildResult(state, toAnimate, newlySettled, now);
  }

  // 3. 尾部匹配：对齐结构重写后的重建节点（标题/表格/链接/列表/删除线/分隔线/公式/文件引用）。
  const prevTail = prevItems.slice(prefixLen);
  const currTail = domUnits.slice(prefixLen);
  const matchedPrevIdx = new Int32Array(currTail.length).fill(-1);

  let pi = 0;
  let ci = 0;
  while (ci < currTail.length && pi < prevTail.length) {
    const curr = currTail[ci]!;
    const prev = prevTail[pi]!;

    // 3a. 相同 DOM 引用且 token 一致
    if (curr.el === prev.el && sameToken(curr, prev)) {
      matchedPrevIdx[ci] = pi;
      ci += 1;
      pi += 1;
      continue;
    }

    // 3b. 重建节点直接 token 相等
    if (sameToken(curr, prev)) {
      matchedPrevIdx[ci] = pi;
      ci += 1;
      pi += 1;
      continue;
    }

    // 3c. 对象节点替换先前的纯文本语法（分隔线 `--` -> hr，行内公式 `$x+1` -> math，文件引用标签 -> file-ref）
    if (curr.kind === 'object' && prev.kind === 'char') {
      if (curr.token === 'hr' && HR_MARKER_CHARS.has(prev.token)) {
        matchedPrevIdx[ci] = pi;
        const marker = prev.token;
        let consumed = 0;
        while (pi < prevTail.length && consumed < 6 && prevTail[pi]!.token === marker) {
          pi += 1;
          consumed += 1;
        }
        ci += 1;
        continue;
      }
      if ((curr.token === 'math-inline' || curr.token === 'math-block') && prev.token === '$') {
        matchedPrevIdx[ci] = pi;
        const nextUnit = currTail[ci + 1];
        if (nextUnit) {
          let resume = -1;
          const limit = Math.min(prevTail.length - 1, pi + LOOKAHEAD_WINDOW * 2);
          for (let k = pi + 1; k <= limit; k += 1) {
            if (sameToken(nextUnit, prevTail[k]!)) {
              resume = k;
              break;
            }
          }
          pi = resume >= 0 ? resume : prevTail.length;
        } else {
          pi = prevTail.length;
        }
        ci += 1;
        continue;
      }
      if (curr.token === 'file-ref') {
        matchedPrevIdx[ci] = pi;
        const nextUnit = currTail[ci + 1];
        if (nextUnit) {
          let resume = -1;
          const limit = Math.min(prevTail.length - 1, pi + LOOKAHEAD_WINDOW * 2);
          for (let k = pi + 1; k <= limit; k += 1) {
            if (sameToken(nextUnit, prevTail[k]!)) {
              resume = k;
              break;
            }
          }
          pi = resume >= 0 ? resume : prevTail.length;
        } else {
          pi = prevTail.length;
        }
        ci += 1;
        continue;
      }
    }

    // 3d. 在 prevTail 向前探测：语法闭合后符号（| - * ~ ` $ 等）消失，保留真实正文原时刻
    let foundPrev = -1;
    const prevLimit = Math.min(prevTail.length - 1, pi + LOOKAHEAD_WINDOW);
    let allPrevSkippedSyntax = true;
    for (let k = pi + 1; k <= prevLimit; k += 1) {
      if (!isSyntaxUnit(prevTail[k - 1]!)) allPrevSkippedSyntax = false;
      if (sameToken(curr, prevTail[k]!)) {
        const multiMatch =
          ci + 1 < currTail.length &&
          k + 1 < prevTail.length &&
          sameToken(currTail[ci + 1]!, prevTail[k + 1]!);
        if (allPrevSkippedSyntax || multiMatch || (!isSyntaxUnit(curr) && isSyntaxUnit(prev))) {
          foundPrev = k;
          break;
        }
      }
    }
    if (foundPrev >= 0) {
      matchedPrevIdx[ci] = foundPrev;
      ci += 1;
      pi = foundPrev + 1;
      continue;
    }

    // 3e. 在 currTail 向前探测：回退语法字符重新出现（如 `[备注]` 回退成普通文本的 `[`）
    let foundCurr = -1;
    const currLimit = Math.min(currTail.length - 1, ci + LOOKAHEAD_WINDOW);
    let allCurrInsertedSyntax = true;
    for (let j = ci + 1; j <= currLimit; j += 1) {
      if (!isSyntaxUnit(currTail[j - 1]!)) allCurrInsertedSyntax = false;
      if (sameToken(currTail[j]!, prev)) {
        const multiMatch =
          j + 1 < currTail.length &&
          pi + 1 < prevTail.length &&
          sameToken(currTail[j + 1]!, prevTail[pi + 1]!);
        if (allCurrInsertedSyntax || multiMatch) {
          foundCurr = j;
          break;
        }
      }
    }
    if (foundCurr >= 0) {
      matchedPrevIdx[foundCurr] = pi;
      ci = foundCurr + 1;
      pi += 1;
      continue;
    }

    // 3f. 无法可靠对齐：保留已确认的前缀，剩余新内容全部排在最后一个可靠时刻之后。
    break;
  }

  // 4. 填入已匹配项与夹在已匹配项之间的回退字符，确保严格单调不超前。
  let lastMatchedCi = -1;
  for (let i = currTail.length - 1; i >= 0; i -= 1) {
    if (matchedPrevIdx[i]! >= 0) {
      lastMatchedCi = i;
      break;
    }
  }

  let runningStart = prefixLen > 0 ? nextItems[prefixLen - 1]!.startTime : -Infinity;
  const resolvedTail: (ScheduledUnit<El> | undefined)[] = new Array(currTail.length);

  for (let i = 0; i <= lastMatchedCi; i += 1) {
    const pIdx = matchedPrevIdx[i]!;
    if (pIdx >= 0) {
      const prev = prevTail[pIdx]!;
      const curr = currTail[i]!;
      const startTime = Number.isFinite(runningStart)
        ? Math.max(runningStart, prev.startTime)
        : prev.startTime;
      const settled = prev.settled || now >= startTime + FADE_DURATION_MS;
      const isSameDom = curr.el === prev.el;
      if (isSameDom) {
        if (!prev.settled && settled) {
          prev.settled = true;
          newlySettled.push(prev.el);
        }
        prev.startTime = startTime;
        resolvedTail[i] = prev;
      } else {
        const unit: ScheduledUnit<El> = { ...curr, startTime, settled };
        resolvedTail[i] = unit;
        if (!settled) toAnimate.push(unit);
      }
      runningStart = startTime;
      continue;
    }

    // 未匹配但位于已匹配项之前的回退字符（如 brackets 里的 `[`）：夹在前后已匹配时刻之间。
    let nextMatchedStart = runningStart;
    for (let j = i + 1; j <= lastMatchedCi; j += 1) {
      const nextPIdx = matchedPrevIdx[j]!;
      if (nextPIdx >= 0) {
        nextMatchedStart = prevTail[nextPIdx]!.startTime;
        break;
      }
    }
    const startTime = Number.isFinite(runningStart)
      ? Math.max(runningStart, nextMatchedStart)
      : Number.isFinite(nextMatchedStart)
        ? nextMatchedStart
        : now;
    const settled = now >= startTime + FADE_DURATION_MS;
    const unit: ScheduledUnit<El> = { ...currTail[i]!, startTime, settled };
    resolvedTail[i] = unit;
    if (!settled) toAnimate.push(unit);
    runningStart = startTime;
  }

  // 5. 对尾部新出现的所有单元（lastMatchedCi + 1 .. currTail.length - 1）单调排期。
  const newStartIndex = lastMatchedCi + 1;
  const newCount = currTail.length - newStartIndex;
  if (newCount > 0) {
    const prevTailStart = Math.max(runningStart, state.lastScheduledStartTime);
    const windowEnd = now + MAX_BACKLOG_MS;
    const minStart = Number.isFinite(prevTailStart) ? Math.max(now, prevTailStart) : now;
    const idealStart = Number.isFinite(prevTailStart)
      ? Math.max(now, prevTailStart + DEFAULT_STAGGER_MS)
      : now;
    const batchStart = Math.min(idealStart, Math.max(windowEnd, minStart));
    const availableWindow = Math.max(0, windowEnd - batchStart);
    const step =
      newCount <= 1
        ? 0
        : (newCount - 1) * DEFAULT_STAGGER_MS <= availableWindow
          ? DEFAULT_STAGGER_MS
          : availableWindow / (newCount - 1);

    for (let k = 0; k < newCount; k += 1) {
      const startTime = batchStart + k * step;
      const unit: ScheduledUnit<El> = {
        ...currTail[newStartIndex + k]!,
        startTime,
        settled: false,
      };
      resolvedTail[newStartIndex + k] = unit;
      toAnimate.push(unit);
    }
  }

  for (let i = 0; i < currTail.length; i += 1) {
    nextItems[prefixLen + i] = resolvedTail[i]!;
  }

  state.items = nextItems;
  if (nextItems.length > 0) {
    const tailStart = nextItems[nextItems.length - 1]!.startTime;
    if (tailStart > state.lastScheduledStartTime) {
      state.lastScheduledStartTime = tailStart;
    }
  }
  state.settledPrefixCount = Math.min(state.settledPrefixCount, prefixLen);
  const extraSettled = advanceSettledPrefix(state, now);
  for (const el of extraSettled) newlySettled.push(el);

  return buildResult(state, toAnimate, newlySettled, now);
}

function buildResult<El>(
  state: TimelineState<El>,
  toAnimate: ScheduledUnit<El>[],
  newlySettled: El[],
  now: number,
): ReconcileResult<El> {
  let nextRevealTime: number | null = null;
  let nextSettleTime: number | null = null;
  let revealedCount = state.settledPrefixCount;

  for (let i = state.settledPrefixCount; i < state.items.length; i += 1) {
    const item = state.items[i]!;
    if (item.settled || item.startTime <= now) {
      revealedCount = i + 1;
    } else if (nextRevealTime === null) {
      nextRevealTime = item.startTime;
    }
    if (!item.settled) {
      const settleAt = item.startTime + FADE_DURATION_MS;
      if (settleAt > now && (nextSettleTime === null || settleAt < nextSettleTime)) {
        nextSettleTime = settleAt;
      }
    }
  }

  return {
    items: state.items,
    toAnimate,
    newlySettled,
    revealedCount,
    nextRevealTime,
    nextSettleTime,
  };
}
