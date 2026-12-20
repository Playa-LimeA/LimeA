import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Block as StreamdownBlock, Streamdown, defaultRehypePlugins } from 'streamdown';
import { math } from '../markdown-math.ts';
import {
  annotateStreamingPresentation,
  segmentGraphemes,
  type PresentationHastNode,
} from './rehype-streaming-presentation.ts';

function runPlugin(tree: PresentationHastNode): PresentationHastNode {
  const transformer = annotateStreamingPresentation();
  transformer(tree);
  return tree;
}

function collectCharSpans(node: PresentationHastNode, acc: string[] = []): string[] {
  if (node.type === 'element' && node.properties?.['data-u'] === 'c') {
    acc.push(node.children?.map((child) => child.value ?? '').join('') ?? '');
    return acc;
  }
  if (node.children) {
    for (const child of node.children) collectCharSpans(child, acc);
  }
  return acc;
}

test('按字素切分中文、代理对与 ZWJ 组合表情，且保留纯空白文本节点不包裹', () => {
  const graphemes = segmentGraphemes('中文👨‍👩‍👧‍👦🎉A');
  assert.deepEqual(graphemes, ['中', '文', '👨‍👩‍👧‍👦', '🎉', 'A']);

  const tree: PresentationHastNode = {
    type: 'root',
    children: [
      {
        type: 'element',
        tagName: 'p',
        properties: {},
        children: [{ type: 'text', value: '  甲 👨‍👩‍👧‍👦  乙\n' }],
      },
    ],
  };

  runPlugin(tree);
  const p = tree.children![0]!;
  assert.deepEqual(collectCharSpans(p), ['甲', '👨‍👩‍👧‍👦', '乙']);
  // 前导、中间与尾部空白均作为普通 text 节点保留，不会被包进 data-u="c"。
  const rawTexts = p.children!.filter((node) => node.type === 'text').map((node) => node.value);
  assert.deepEqual(rawTexts, ['  ', ' ', '  ', '\n']);
});

test('跳过 pre/svg/math/img 等子树，并对 KaTeX 与 hr 标注独立展示对象 data-u="o"', () => {
  const tree: PresentationHastNode = {
    type: 'root',
    children: [
      {
        type: 'element',
        tagName: 'pre',
        properties: {},
        children: [
          {
            type: 'element',
            tagName: 'code',
            properties: {},
            children: [{ type: 'text', value: 'const x = 1;' }],
          },
        ],
      },
      {
        type: 'element',
        tagName: 'span',
        properties: { className: ['katex-display'] },
        children: [
          {
            type: 'element',
            tagName: 'span',
            properties: { className: ['katex'] },
            children: [{ type: 'text', value: 'a/b' }],
          },
        ],
      },
      {
        type: 'element',
        tagName: 'span',
        properties: { className: ['katex'] },
        children: [{ type: 'text', value: 'x+1' }],
      },
      {
        type: 'element',
        tagName: 'hr',
        properties: {},
        children: [],
      },
      {
        type: 'element',
        tagName: 'svg',
        properties: {},
        children: [{ type: 'text', value: 'icon' }],
      },
    ],
  };

  runPlugin(tree);
  const [pre, mathBlock, mathInline, hr, svg] = tree.children!;
  assert.equal(collectCharSpans(pre!).length, 0);
  assert.equal(collectCharSpans(svg!).length, 0);

  assert.equal(mathBlock!.properties?.['data-u'], 'o');
  assert.equal(mathBlock!.properties?.['data-ok'], 'math-block');
  // katex-display 内部不再向下递归标注内层 .katex 或字符。
  assert.equal(mathBlock!.children![0]!.properties?.['data-u'], undefined);
  assert.equal(collectCharSpans(mathBlock!).length, 0);

  assert.equal(mathInline!.properties?.['data-u'], 'o');
  assert.equal(mathInline!.properties?.['data-ok'], 'math-inline');
  assert.equal(collectCharSpans(mathInline!).length, 0);

  assert.equal(hr!.properties?.['data-u'], 'o');
  assert.equal(hr!.properties?.['data-ok'], 'hr');
});

test('标注装饰容器 li/blockquote/table 并继续向内拆分正文', () => {
  const tree: PresentationHastNode = {
    type: 'root',
    children: [
      {
        type: 'element',
        tagName: 'ul',
        properties: {},
        children: [
          {
            type: 'element',
            tagName: 'li',
            properties: {},
            children: [{ type: 'text', value: '列表项' }],
          },
        ],
      },
      {
        type: 'element',
        tagName: 'blockquote',
        properties: {},
        children: [
          {
            type: 'element',
            tagName: 'p',
            properties: {},
            children: [{ type: 'text', value: '引用' }],
          },
        ],
      },
      {
        type: 'element',
        tagName: 'table',
        properties: {},
        children: [
          {
            type: 'element',
            tagName: 'tr',
            properties: {},
            children: [
              {
                type: 'element',
                tagName: 'td',
                properties: {},
                children: [{ type: 'text', value: '格' }],
              },
            ],
          },
        ],
      },
    ],
  };

  runPlugin(tree);
  const li = tree.children![0]!.children![0]!;
  const quote = tree.children![1]!;
  const table = tree.children![2]!;

  assert.equal(li.properties?.['data-limea-deco'], 'li');
  assert.deepEqual(collectCharSpans(li), ['列', '表', '项']);

  assert.equal(quote.properties?.['data-limea-deco'], 'blockquote');
  assert.deepEqual(collectCharSpans(quote), ['引', '用']);

  assert.equal(table.properties?.['data-limea-deco'], 'table');
  assert.deepEqual(collectCharSpans(table), ['格']);
});

test('插件保持命名函数与纯转换，遇到异常节点结构时安全降级不抛错', () => {
  assert.equal(annotateStreamingPresentation.name, 'annotateStreamingPresentation');
  const hostile = {
    type: 'element',
    tagName: 'p',
    get children(): PresentationHastNode[] {
      throw new Error('unexpected tree getter failure');
    },
  } as unknown as PresentationHastNode;

  assert.doesNotThrow(() => runPlugin(hostile));
});

test('接入真实 Streamdown + KaTeX 渲染管线时正确输出 data-u 与 data-limea-deco 标记', () => {
  const markdown = [
    '- 列表项',
    '',
    '> 引用内容',
    '',
    '---',
    '',
    '行内公式 $\\frac{x}{y}$',
    '',
    '|甲|乙|',
    '|---|---|',
    '|一|二|',
  ].join('\n');

  const html = renderToStaticMarkup(
    createElement(
      Streamdown,
      {
        mode: 'streaming',
        linkSafety: { enabled: false },
        plugins: { math },
        animated: false,
        BlockComponent: (props) =>
          createElement(StreamdownBlock, {
            ...props,
            rehypePlugins: [...(props.rehypePlugins ?? []), annotateStreamingPresentation],
          }),
        rehypePlugins: Object.values(defaultRehypePlugins),
      },
      markdown,
    ),
  );

  assert.match(html, /data-limea-deco="li"/);
  assert.match(html, /data-limea-deco="blockquote"/);
  assert.match(html, /data-limea-deco="table"/);
  assert.match(html, /<hr[^>]*data-u="o"[^>]*data-ok="hr"/);
  assert.match(html, /data-u="o"[^>]*data-ok="math-inline"/);
  assert.match(html, /<span data-u="c">列<\/span>/);
  // 确认公式内部未被打散成 data-u="c"。
  const katexMatch = /<span class="katex"[^>]*>([\s\S]*?)<\/span><\/p>/.exec(html);
  assert.ok(katexMatch, '应渲染 KaTeX 行内公式');
  assert.equal(katexMatch[1]!.includes('data-u="c"'), false);
});
