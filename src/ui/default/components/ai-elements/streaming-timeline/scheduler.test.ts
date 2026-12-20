import assert from 'node:assert/strict';
import test from 'node:test';
import { StreamingBoundaryStore, type StreamingTimelineIdentity } from './boundary-store.ts';
import {
  createTimelineState,
  DEFAULT_STAGGER_MS,
  FADE_DURATION_MS,
  MAX_BACKLOG_MS,
  reconcileTimeline,
  type TimelineDomUnit,
} from './scheduler.ts';

interface FakeEl {
  id: number;
  label: string;
}

let nextElId = 1;
function makeEl(label: string): FakeEl {
  return { id: nextElId++, label };
}

function charUnits(text: string): TimelineDomUnit<FakeEl>[] {
  return Array.from(text)
    .filter((ch) => !/^\s$/.test(ch))
    .map((ch) => ({ el: makeEl(ch), kind: 'char' as const, token: ch }));
}

function objUnit(kind: string): TimelineDomUnit<FakeEl> {
  return { el: makeEl(`obj:${kind}`), kind: 'object' as const, token: kind };
}

function cloneRecreated(units: readonly TimelineDomUnit<FakeEl>[]): TimelineDomUnit<FakeEl>[] {
  return units.map((unit) => ({ ...unit, el: makeEl(unit.token) }));
}

function assertMonotonic(items: readonly { startTime: number }[]): void {
  for (let i = 1; i < items.length; i += 1) {
    assert.ok(
      items[i - 1]!.startTime <= items[i]!.startTime,
      `非单调：index ${i - 1} (${items[i - 1]!.startTime}) > index ${i} (${items[i]!.startTime})`,
    );
  }
}

test('单调排期：正常速度保持 24ms 间隔，积压压缩在 480ms 内且无 4ms 下限', () => {
  const state = createTimelineState<FakeEl>();
  const first = charUnits('甲乙丙丁');
  const r1 = reconcileTimeline(state, first, 100);
  assert.deepEqual(
    r1.items.map((item) => item.startTime),
    [100, 124, 148, 172],
  );
  assert.equal(r1.toAnimate.length, 4);

  // 追加新批次，沿上次尾字向后排。
  const added = charUnits('戊己');
  const r2 = reconcileTimeline(state, [...first, ...added], 130);
  assertMonotonic(r2.items);
  assert.equal(r2.toAnimate.length, 2);
  assert.equal(r2.items[4]!.startTime, 172 + DEFAULT_STAGGER_MS);
  assert.equal(r2.items[5]!.startTime, 172 + DEFAULT_STAGGER_MS * 2);
});

test('burst (样本 23)：225 字后追加“后”或二次突发，绝不早于“终”', () => {
  const state = createTimelineState<FakeEl>();
  const prefix = charUnits(`样本7。${'甲'.repeat(220)}终`);
  assert.equal(prefix.length, 225);

  const r1 = reconcileTimeline(state, prefix, 0);
  assertMonotonic(r1.items);
  const endChar = r1.items.at(-1)!;
  assert.equal(endChar.token, '终');
  assert.ok(Math.abs(endChar.startTime - MAX_BACKLOG_MS) < 1e-6);

  // 50ms 后追加“后”：必须排在“终”之后。
  const after = charUnits('后');
  const r2 = reconcileTimeline(state, [...prefix, ...after], 50);
  assertMonotonic(r2.items);
  const afterChar = r2.items.at(-1)!;
  assert.equal(afterChar.token, '后');
  assert.ok(afterChar.startTime >= endChar.startTime);
  assert.equal(afterChar.startTime, endChar.startTime + DEFAULT_STAGGER_MS);
  // 225 个旧节点 DOM 引用未变，零重写。
  assert.equal(r2.toAnimate.length, 1);
  assert.equal(r2.toAnimate[0]!.token, '后');

  // 同刻继续涌入 100 字大突发：仍必须严格 >= “后”。
  const burst2 = charUnits('乙'.repeat(100));
  const r3 = reconcileTimeline(state, [...prefix, ...after, ...burst2], 50);
  assertMonotonic(r3.items);
  assert.ok(r3.items[226]!.startTime >= afterChar.startTime);
});

test('结构重写对齐：标题/裸网址/嵌套列表/删除线/加粗斜体/链接粗体/空格代码/方括号/表格/分隔线/图片/文件引用/公式', () => {
  // 1. 段落转标题 (title)
  {
    const state = createTimelineState<FakeEl>();
    const prefix = charUnits('前文终');
    const heading = charUnits('小标题');
    const r1 = reconcileTimeline(state, [...prefix, ...heading], 0);
    const prevHeadingStarts = r1.items.slice(3).map((item) => item.startTime);
    const recreatedHeading = cloneRecreated(heading);
    const r2 = reconcileTimeline(state, [...prefix, ...recreatedHeading], 40);
    assert.deepEqual(
      r2.items.slice(3).map((item) => item.startTime),
      prevHeadingStarts,
    );
    assertMonotonic(r2.items);
  }

  // 2. 裸网址升级为链接 (bare)
  {
    const state = createTimelineState<FakeEl>();
    const prefix = charUnits('前文终');
    const proto = charUnits('https://');
    const r1 = reconcileTimeline(state, [...prefix, ...proto], 0);
    const protoStarts = r1.items.slice(3).map((item) => item.startTime);
    const upgraded = [...cloneRecreated(proto), ...charUnits('example.invalid/path')];
    const r2 = reconcileTimeline(state, [...prefix, ...upgraded], 30);
    assert.deepEqual(
      r2.items.slice(3, 3 + proto.length).map((item) => item.startTime),
      protoStarts,
    );
    assertMonotonic(r2.items);
  }

  // 3. 表格分隔行分片到达 (table-names): 语法符号 | 与 - 消失，表头保留原时刻
  {
    const state = createTimelineState<FakeEl>();
    const prefix = charUnits('前文终');
    const rawTable = charUnits('|名称|版本||---|');
    const r1 = reconcileTimeline(state, [...prefix, ...rawTable], 0);
    const nameStart = r1.items.find((item) => item.token === '名')!.startTime;
    const verStart = r1.items.find((item) => item.token === '版')!.startTime;

    const parsedHeaders = charUnits('名称版本');
    const r2 = reconcileTimeline(state, [...prefix, ...parsedHeaders], 40);
    assert.equal(r2.items[3]!.startTime, nameStart);
    assert.equal(r2.items[5]!.startTime, verStart);
    assertMonotonic(r2.items);
  }

  // 4. 方括号回退成普通文字 (brackets): `[` 重新出现，必须夹在“终”与“备”之间，绝不早于“终”
  {
    const state = createTimelineState<FakeEl>();
    const prefix = charUnits('前文终');
    const placeholder = charUnits('备注');
    const r1 = reconcileTimeline(state, [...prefix, ...placeholder], 0);
    const endStart = r1.items[2]!.startTime;
    const beiStart = r1.items[3]!.startTime;

    const fallback = charUnits('[备注]之后');
    const r2 = reconcileTimeline(state, [...prefix, ...fallback], 30);
    const openBracket = r2.items[3]!;
    const beiAfter = r2.items[4]!;
    assert.equal(openBracket.token, '[');
    assert.ok(openBracket.startTime >= endStart, '`[` 不得早于“终”');
    assert.ok(openBracket.startTime <= beiStart, '`[` 不得晚于已排期的“备”');
    assert.equal(beiAfter.startTime, beiStart);
    assertMonotonic(r2.items);
  }

  // 5. 单波浪线闭合 (single-strike) & 加粗嵌套斜体 (bold-nested) & 链接粗体 (format-link)
  {
    const state = createTimelineState<FakeEl>();
    const prefix = charUnits('终');
    const raw = charUnits('~文字');
    const r1 = reconcileTimeline(state, [...prefix, ...raw], 0);
    const wenStart = r1.items[2]!.startTime;
    const r2 = reconcileTimeline(state, [...prefix, ...charUnits('文字后文')], 20);
    assert.equal(r2.items[1]!.startTime, wenStart);
    assertMonotonic(r2.items);
  }
  {
    const state = createTimelineState<FakeEl>();
    const prefix = charUnits('终');
    const raw = charUnits('嵌套*斜体');
    const r1 = reconcileTimeline(state, [...prefix, ...raw], 0);
    const xieStart = r1.items[4]!.startTime;
    const r2 = reconcileTimeline(state, [...prefix, ...charUnits('嵌套斜体粗体后文')], 20);
    assert.equal(r2.items[3]!.startTime, xieStart);
    assertMonotonic(r2.items);
  }

  // 6. 分隔线分两次到达 (split-hr): `--` -> object:hr
  {
    const state = createTimelineState<FakeEl>();
    const prefix = charUnits('前文终');
    const dashes = charUnits('--');
    const r1 = reconcileTimeline(state, [...prefix, ...dashes], 0);
    const firstDashStart = r1.items[3]!.startTime;
    const hr = objUnit('hr');
    const after = charUnits('正文');
    const r2 = reconcileTimeline(state, [...prefix, hr, ...after], 25);
    assert.equal(r2.items[3]!.kind, 'object');
    assert.equal(r2.items[3]!.startTime, firstDashStart);
    assert.ok(r2.items[4]!.startTime > firstDashStart);
    assertMonotonic(r2.items);
  }

  // 7. 未闭合图片 -> 本地图片 (unfinished-image -> local)
  {
    const state = createTimelineState<FakeEl>();
    const prefix = charUnits('前文终');
    const img1 = objUnit('image');
    const r1 = reconcileTimeline(state, [...prefix, img1], 0);
    const imgStart = r1.items[3]!.startTime;
    const img2 = objUnit('image');
    const r2 = reconcileTimeline(state, [...prefix, img2], 35);
    assert.equal(r2.items[3]!.startTime, imgStart);
  }

  // 8. 分片文件引用 ([先显示原始标签 -> object:file-ref) & 行内公式 ($x+1 -> object:math-inline)
  {
    const state = createTimelineState<FakeEl>();
    const prefix = charUnits('前文终');
    const rawLabel = charUnits('先显示原始标签');
    const r1 = reconcileTimeline(state, [...prefix, ...rawLabel], 0);
    const firstLabelStart = r1.items[3]!.startTime;
    const refObj = objUnit('file-ref');
    const r2 = reconcileTimeline(state, [...prefix, refObj], 30);
    assert.equal(r2.items[3]!.startTime, firstLabelStart);
    assertMonotonic(r2.items);
  }
  {
    const state = createTimelineState<FakeEl>();
    const prefix = charUnits('前文终');
    const rawMath = charUnits('$x+1');
    const r1 = reconcileTimeline(state, [...prefix, ...rawMath], 0);
    const dollarStart = r1.items[3]!.startTime;
    const mathObj = objUnit('math-inline');
    const r2 = reconcileTimeline(state, [...prefix, mathObj, ...charUnits('后文')], 30);
    assert.equal(r2.items[3]!.startTime, dollarStart);
    assert.ok(r2.items[4]!.startTime >= dollarStart);
    assertMonotonic(r2.items);
  }

  // 9. 无法可靠匹配的变化区域：不按字数误标旧字，剩余全部单调排在最后可靠时刻之后
  {
    const state = createTimelineState<FakeEl>();
    const prefix = charUnits('稳定前缀');
    const tail1 = charUnits('甲乙丙丁');
    const r1 = reconcileTimeline(state, [...prefix, ...tail1], 0);
    const lastPrevStart = r1.items.at(-1)!.startTime;
    const completelyDifferent = charUnits('全新内容');
    const r2 = reconcileTimeline(state, [...prefix, ...completelyDifferent], 20);
    assertMonotonic(r2.items);
    assert.ok(r2.items[4]!.startTime >= lastPrevStart);
    assert.equal(r2.toAnimate.length, 4);
  }
});

test('快照边界与虚拟列表重挂边界：已有内容立即显示，仅新增尾部淡入', () => {
  const store = new StreamingBoundaryStore();
  const identity: StreamingTimelineIdentity = {
    sessionId: 's1',
    runId: 'r1',
    messageId: 'm1',
    partId: 'p1',
    partOrdinal: 0,
    attemptId: 'a1',
  };

  // 空文本快照不记录边界。
  store.recordSnapshot([
    {
      sessionId: 's1',
      runId: 'r1',
      messageId: 'm1',
      role: 'assistant',
      status: 'partial',
      parts: [
        { partId: 'p1', kind: 'text', ordinal: 0, text: '', state: 'streaming', attemptId: 'a1' },
      ],
    },
  ]);
  assert.equal(store.size, 0);

  // excludeRunId（新发起的本轮）不记为快照边界。
  store.recordSnapshot(
    [
      {
        sessionId: 's1',
        runId: 'r1',
        messageId: 'm1',
        role: 'assistant',
        status: 'partial',
        parts: [
          {
            partId: 'p1',
            kind: 'text',
            ordinal: 0,
            text: '首片',
            state: 'streaming',
            attemptId: 'a1',
          },
        ],
      },
    ],
    'r1',
  );
  assert.equal(store.size, 0);

  // 切回/重连快照记录非空文本边界。
  store.recordSnapshot([
    {
      sessionId: 's1',
      runId: 'r1',
      messageId: 'm1',
      role: 'assistant',
      status: 'partial',
      parts: [
        {
          partId: 'p1',
          kind: 'text',
          ordinal: 0,
          text: '快照**已有**内容',
          state: 'streaming',
          attemptId: 'a1',
        },
      ],
    },
  ]);

  const state1 = createTimelineState<FakeEl>();
  const snapAndDelta = charUnits('快照已有内容新增');
  const r1 = reconcileTimeline(state1, snapAndDelta, 500, {
    initialBoundary: store.get(identity),
    content: '快照**已有**内容新增',
  });
  // 前 6 字立即完成，不进入 toAnimate；后 2 字“新增”正常淡入。
  assert.equal(
    r1.items.slice(0, 6).every((item) => item.settled),
    true,
  );
  assert.deepEqual(
    r1.toAnimate.map((item) => item.token),
    ['新', '增'],
  );

  // 虚拟列表滚出卸载并重挂：记录已显现数 7，重挂时前 7 字立即显示，第 8 字起淡入。
  store.recordUnmount(identity, 7, 12);
  const state2 = createTimelineState<FakeEl>();
  const remountUnits = charUnits('快照已有内容新增尾');
  const r2 = reconcileTimeline(state2, remountUnits, 700, {
    initialBoundary: store.get(identity),
  });
  assert.equal(
    r2.items.slice(0, 7).every((item) => item.settled),
    true,
  );
  assert.deepEqual(
    r2.toAnimate.map((item) => item.token),
    ['增', '尾'],
  );

  store.clearSession('s1');
  assert.equal(store.size, 0);
});

test('第三阶段 O(delta)：1250 字与 2500 字长段落稳定后追加，旧字零样式重写', () => {
  for (const baseLen of [1250, 2500]) {
    const state = createTimelineState<FakeEl>();
    const baseUnits = charUnits('字'.repeat(baseLen));
    reconcileTimeline(state, baseUnits, 0);

    // 预热完成（> 480 + 300 ms），首次稳定提交一次性收敛旧字终态。
    const warmupDone = reconcileTimeline(state, baseUnits, 1000);
    assert.equal(warmupDone.toAnimate.length, 0);
    assert.equal(warmupDone.newlySettled.length, baseLen);
    assert.equal(state.settledPrefixCount, baseLen);

    // 连续 10 次小增量追加：每次只动画新增 delta，预热完成的旧字绝不再出现于 toAnimate 或 newlySettled。
    const baseElSet = new Set(baseUnits.map((unit) => unit.el));
    let current = [...baseUnits];
    for (let step = 0; step < 10; step += 1) {
      const delta = charUnits('新增五字片');
      current = [...current, ...delta];
      const res = reconcileTimeline(state, current, 1100 + step * 50);
      assert.equal(res.toAnimate.length, delta.length);
      assert.equal(
        res.toAnimate.some((unit) => baseElSet.has(unit.el)),
        false,
      );
      assert.equal(
        res.newlySettled.some((el) => baseElSet.has(el)),
        false,
      );
      assertMonotonic(res.items);
    }
  }

  // 仍在淡入中的旧字（DOM 引用未变）在追加新字时也不得被重写样式。
  const state = createTimelineState<FakeEl>();
  const initial = charUnits('甲乙丙丁');
  reconcileTimeline(state, initial, 0);
  const delta = charUnits('戊');
  const r2 = reconcileTimeline(state, [...initial, ...delta], 40);
  assert.equal(r2.toAnimate.length, 1);
  assert.equal(r2.toAnimate[0]!.token, '戊');
  assert.equal(r2.newlySettled.length, 0);
  assert.ok(r2.items[0]!.startTime + FADE_DURATION_MS > 40);
});
