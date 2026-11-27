import assert from 'node:assert/strict';
import test from 'node:test';
import { holdBackPendingSyntax, stripLayoutWhitespace } from './streaming-markdown.ts';

test('流式期间暂扣行尾未写完的语法标记，正文保持原样', () => {
  assert.equal(holdBackPendingSyntax('使用 `'), '使用 ');
  assert.equal(holdBackPendingSyntax('强调 **'), '强调 ');
  assert.equal(holdBackPendingSyntax('见 ['), '见 ');
  assert.equal(holdBackPendingSyntax('段落\n- '), '段落');
  assert.equal(holdBackPendingSyntax('段落\n## '), '段落');
  assert.equal(holdBackPendingSyntax('段落\n12.'), '段落');
  assert.equal(holdBackPendingSyntax('使用 `pro'), '使用 `pro');
  assert.equal(holdBackPendingSyntax('普通句子。'), '普通句子。');
  assert.equal(holdBackPendingSyntax('a * b = c'), 'a * b = c');
});

type Node = { type: string; tagName?: string; value?: string; children?: Node[] };
const el = (tagName: string, children: Node[]): Node => ({ type: 'element', tagName, children });
const text = (value: string): Node => ({ type: 'text', value });

test('删除块级容器里的排版换行，保留行内空白', () => {
  const tree: Node = {
    type: 'root',
    children: [
      el('ul', [
        text('\n'),
        el('li', [el('code', [text('a')]), text(' '), el('code', [text('b')])]),
        text('\n'),
        el('li', [text('\n'), el('p', [text('宽松')]), text('\n')]),
        text('\n'),
      ]),
      el('p', [text('行内\n换行')]),
    ],
  };
  stripLayoutWhitespace()(tree);
  const [list, paragraph] = tree.children!;
  assert.equal(list!.children!.length, 2);
  assert.deepEqual(list!.children![0]!.children![1], text(' '));
  assert.deepEqual(list!.children![1]!.children!.length, 1);
  assert.deepEqual(paragraph!.children, [text('行内\n换行')]);
});
