import test from 'node:test';
import assert from 'node:assert/strict';
import { askBubble, bubbleHtml, type BubbleDeps } from './ask-bubble.ts';
import type { AskQuestionView } from '../../shared/contracts/tools/ask.ts';

const options = [
  { label: '甲', recommended: true },
  { label: '乙', recommended: false },
  { label: '丙', recommended: false },
];
const single: AskQuestionView = { id: 'a', question: '选哪个？', type: 'single', options };
const multi: AskQuestionView = { id: 'b', question: '还要哪些？', type: 'multi', options };

function fixture(broken: 'open' | 'none' = 'none', occupied = '') {
  const keys = new Map<string, () => void>();
  const state = { frames: [] as string[], disposed: 0, click: (_: string) => {}, lost: () => {} };
  const deps: BubbleDeps = {
    open(events) {
      if (broken === 'open') throw Error('no window');
      state.click = events.click;
      state.lost = events.lost;
      return {
        render: (html) => state.frames.push(html),
        dispose: () => {
          state.disposed++;
        },
      };
    },
    shortcuts: {
      register(key, action) {
        if (key === occupied) return false;
        keys.set(key, action);
        return true;
      },
      unregister: (key) => void keys.delete(key),
    },
  };
  return { deps, keys, state, press: (key: string) => keys.get(key)?.() };
}

test('单选按键即进入下一题，多选勾选后确认，最后整批提交并注销快捷键', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const f = fixture();
  const result = askBubble(f.deps, [single, multi], new AbortController().signal);
  assert.deepEqual([...f.keys.keys()], ['Alt+1', 'Alt+2', 'Alt+3', 'Alt+0', 'Alt+Return']);
  f.press('Alt+Return');
  f.press('Alt+2');
  // 换题后的双击和按键连发不作答，持续连发一直顺延。
  for (let i = 0; i < 4; i++) {
    f.press('Alt+1');
    f.press('Alt+Return');
    t.mock.timers.tick(500);
  }
  t.mock.timers.tick(100);
  f.press('Alt+Return');
  assert.equal(f.state.disposed, 0);
  f.press('Alt+3');
  f.press('Alt+1');
  f.press('Alt+2');
  f.state.click('pick/2');
  f.state.click('confirm');
  assert.deepEqual(await result, [
    { id: 'a', selected: ['乙'] },
    { id: 'b', selected: ['甲', '丙'] },
  ]);
  assert.equal(f.keys.size, 0);
  assert.equal(f.state.disposed, 1);
});

test('Alt+0、窗口丢失或创建失败转回主窗，外部关闭不带答案，都不残留快捷键', async () => {
  const cases = [
    (f: ReturnType<typeof fixture>) => f.press('Alt+0'),
    (f: ReturnType<typeof fixture>) => f.state.lost(),
  ];
  for (const act of cases) {
    const f = fixture();
    const result = askBubble(f.deps, [single], new AbortController().signal);
    act(f);
    assert.equal(await result, 'reveal');
    assert.equal(f.keys.size, 0);
  }
  const broken = fixture('open');
  assert.equal(await askBubble(broken.deps, [single], new AbortController().signal), 'reveal');
  const closed = fixture();
  const stop = new AbortController();
  const result = askBubble(closed.deps, [single], stop.signal);
  stop.abort();
  assert.equal(await result, undefined);
  assert.equal(closed.keys.size, 0);
  assert.equal(await askBubble(closed.deps, [single], stop.signal), undefined);
  assert.equal(closed.state.frames.length, 1);
});

test('题目按纯文本渲染，被占用的快捷键会注明', async () => {
  const html = bubbleHtml([{ ...single, question: '<a href="x">点我</a>' }], 0, new Set(), [
    'Alt+2',
  ]);
  assert.ok(!html.includes('<a href') && html.includes('&lt;a href=&quot;x&quot;&gt;'));
  assert.ok(html.includes('Alt+2 被其他程序占用'));
  const f = fixture('none', 'Alt+2');
  const result = askBubble(f.deps, [single], new AbortController().signal);
  assert.ok(f.state.frames[0]!.includes('被其他程序占用'));
  f.state.click('pick/2');
  assert.deepEqual(await result, [{ id: 'a', selected: ['乙'] }]);
});
