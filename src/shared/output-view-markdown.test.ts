import assert from 'node:assert/strict';
import test from 'node:test';
import { marked } from 'marked';
import { parseOutputView, OUTPUT_VIEW_MAX_BYTES } from './contracts/output-view.ts';
import { readOutputViewBlock, outputViewsToMarkdown } from './output-view-markdown.ts';
import { outputFence, outputViews } from '../../tests/fixtures/output-views.ts';
import { markdownToSpeechText } from '../integrations/speech/markdown-to-speech-text.ts';

test('三类数据可验证、转为可读文本且不修改原始输入', () => {
  for (const view of outputViews) {
    const original = JSON.stringify(view);
    assert.deepEqual(parseOutputView(original), view);
    const text = outputViewsToMarkdown(`开头\n\n${outputFence(view)}\n\n结尾`);
    assert.match(text, /开头/);
    assert.match(text, /结尾/);
    assert.ok(text.includes(view.title));
    assert.doesNotMatch(text, /limea-view|"items"/);
    assert.equal(JSON.stringify(view), original);
  }
});

test('任意分块只有真实闭合围栏才完成，停止和重放不会补齐', () => {
  const raw = outputFence(outputViews[2]);
  for (let length = 1; length < raw.length; length++) {
    const partial = raw.slice(0, length);
    assert.notEqual(readOutputViewBlock(partial)?.closed, true, `offset ${length}`);
    assert.equal(outputViewsToMarkdown(partial), partial);
  }
  assert.equal(readOutputViewBlock(raw)?.closed, true);
  assert.equal(readOutputViewBlock(raw.replaceAll('```', '~~~~'))?.closed, true);
  assert.equal(readOutputViewBlock(raw.replaceAll('\n', '\r\n'))?.closed, true);
  assert.deepEqual(
    readOutputViewBlock('[repo]: https://example.com\n\n' + raw),
    readOutputViewBlock(raw),
  );
  assert.equal(readOutputViewBlock(raw.replace('```limea-view', '````limea-view'))?.closed, false);
});

test('嵌套代码示例、普通 JSON 和引用不误识别，多个相同块各自判断', () => {
  const raw = outputFence(outputViews[2]);
  for (const literal of [
    '````markdown\n' + raw + '\n````',
    raw.replace('limea-view', 'json'),
    raw
      .split('\n')
      .map((line) => '> ' + line)
      .join('\n'),
  ]) {
    assert.equal(readOutputViewBlock(literal), null);
    assert.equal(outputViewsToMarkdown(literal), literal);
  }
  const partial = raw.slice(0, -3);
  const converted = outputViewsToMarkdown(raw + '\n\n' + partial);
  assert.ok(converted.endsWith(partial));
  assert.equal(converted.match(/limea-view/g)?.length, 1);
});

test('拒绝未知协议、危险资源、额外字段、负数和溢出，不吞掉原文', () => {
  const item = outputViews[0].items[0];
  const invalid: unknown[] = [
    null,
    [],
    { ...outputViews[0], v: 2 },
    { ...outputViews[0], type: 'html' },
    { ...outputViews[0], style: 'color:red' },
    ...[
      'http://example.com/a.png',
      'file:///C:/a.png',
      'data:image/png;base64,AA',
      'javascript:alert(1)',
      'https://user:pass@example.com/a',
      'https://example.com/<x>',
    ].map((url) => ({ ...outputViews[0], items: [{ ...item, image: { url, alt: '图片' } }] })),
    ...[
      '',
      '//example.com/image.png',
      'https://example.com/image.png',
      'generated:123',
      'a\0.png',
    ].map((path) => ({ ...outputViews[0], items: [{ ...item, image: { path, alt: '图片' } }] })),
    { ...outputViews[0], items: [{ ...item, image: { ...item.image, path: 'out/image.png' } }] },
    { ...outputViews[2], items: [{ label: '负数', value: -1 }] },
    {
      ...outputViews[2],
      items: [
        { label: '溢出', value: 1e308 },
        { label: '溢出', value: 1e308 },
      ],
    },
    { ...outputViews[2], items: Array.from({ length: 13 }, () => ({ label: 'x', value: 1 })) },
  ];
  for (const input of invalid) {
    assert.equal(parseOutputView(JSON.stringify(input)), null);
    const raw = outputFence(input);
    assert.equal(outputViewsToMarkdown(raw), raw);
  }
  assert.equal(parseOutputView('{broken'), null);
  assert.equal(parseOutputView(' '.repeat(OUTPUT_VIEW_MAX_BYTES + 1)), null);
  assert.equal(parseOutputView('中'.repeat(OUTPUT_VIEW_MAX_BYTES / 2)), null);
  assert.ok(
    parseOutputView(JSON.stringify({ ...outputViews[2], items: [{ label: '零', value: 0 }] })),
  );
});

test('图文列表保留本地路径，并继续接受现有网络图片', () => {
  const view = {
    ...outputViews[0],
    items: [
      outputViews[0].items[0],
      { ...outputViews[0].items[1], image: { path: 'out/测试 image.png', alt: '本地图片' } },
    ],
  };
  assert.deepEqual(parseOutputView(JSON.stringify(view)), view);
});

test('纯文本字段在复制时保持文字，不变成嵌套组件或恶意链接', () => {
  const view = {
    ...outputViews[1],
    title: '[链接](javascript:alert(1))',
    items: [
      {
        label: '第一步',
        title: '```limea-view',
        description: '<img src=x onerror=alert(1)> **text**',
      },
    ],
  };
  const markdown = outputViewsToMarkdown(outputFence(view));
  const tokens = marked.lexer(markdown);
  assert.equal(
    tokens.some((token) => token.type === 'code' || token.type === 'html'),
    false,
  );
  const html = marked.parse(markdown) as string;
  assert.doesNotMatch(html, /<img|href="javascript/);
});

test('朗读能理解组件的名称、阶段与数值，而非朗读 JSON 或跳过数据', () => {
  const spoken = markdownToSpeechText(outputViews.map(outputFence).join('\n\n'));
  assert.match(spoken.text, /你画我猜/);
  assert.match(spoken.text, /掌握基础/);
  assert.match(spoken.text, /120 分钟/);
  assert.doesNotMatch(spoken.text, /JSON|limea-view|代码块/);
  assert.equal(spoken.converterVersion, 'markdown-v3');
});
