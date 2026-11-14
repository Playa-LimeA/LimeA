import assert from 'node:assert/strict';
import test from 'node:test';
import { annotationInsertText, annotationListText } from '../../../../shared/annotation-list.ts';
import type { AnnotationDocument } from '../../../../shared/contracts/image-annotation.ts';
import { annotationMessageTitles } from './annotation-message-title.ts';
import {
  annotationDraftBlocks,
  composerSlotText,
  composerTaskOffset,
  type ComposerSlots,
} from './composer-annotation.ts';

const document: AnnotationDocument = {
  version: 1,
  target: { messageId: 'message', source: 'image.png' },
  nextIndex: 4,
  image: { width: 1000, height: 700 },
  items: [1, 3].map((index) => ({
    id: `item-${index}`,
    index,
    kind: 'rect',
    box: { x: 0.12, y: 0.154, width: 0.304, height: 0.188 },
    note: `备注 ${index}`,
    createdAt: 0,
  })),
};

test('识别中英完整生成清单，并保留混排正文的原始偏移与换行', () => {
  const zh = annotationInsertText(document, 'zh-CN', { reason: 'version-changed' });
  const en = annotationInsertText(document, 'en-US', { relativePath: '测试 image.png' });
  for (const newline of ['\n', '\r\n', '\r']) {
    const content = `之前😀\n${zh}\n\n${en}\n之后`.replaceAll('\n', newline);
    const titles = annotationMessageTitles(content);
    assert.equal(titles.length, 2);
    assert.deepEqual(
      titles.map(({ count, listOnly }) => ({ count, listOnly })),
      [
        { count: 2, listOnly: true },
        { count: 2, listOnly: false },
      ],
    );
    assert.equal(content.slice(titles[0]!.start, titles[0]!.end), zh.split('\n')[0]);
    assert.equal(content.slice(titles[1]!.start, titles[1]!.end), en.split('\n')[0]);
    for (const title of titles) {
      assert.equal(content.slice(title.end, title.contentStart), newline);
      assert.deepEqual(
        title.entries.map(({ index, note }) => ({ index, note })),
        [
          { index: '1', note: '备注 1' },
          { index: '3', note: '备注 3' },
        ],
      );
      for (const entry of title.entries) {
        const raw = content.slice(entry.start, entry.end);
        assert.ok(raw.startsWith(`#${entry.index} `));
        assert.ok(raw.endsWith(entry.note));
        assert.equal(content.slice(entry.end, entry.end + newline.length), newline);
      }
    }
  }
  assert.equal(annotationMessageTitles(annotationListText(document, 'zh-CN')).length, 1);
});

test('备注中的坐标、字段名和标记文本原样提取，不作为清单结构删除', () => {
  const note = '保留 x 12.0% 与备注：<strong>文字</strong>，以及 #3 区域';
  const text = annotationInsertText(
    { ...document, items: document.items.map((item) => ({ ...item, note })) },
    'zh-CN',
    { reason: 'version-changed' },
  );
  const entries = annotationMessageTitles(text)[0]!.entries;
  assert.deepEqual(
    entries.map((entry) => entry.note),
    [note, note],
  );
  assert.equal(entries.at(-1)!.end, text.length, '末行没有换行时也保留完整备注');
});

test('代码围栏中的清单不替换，匹配长度的围栏关闭后继续识别', () => {
  const text = annotationListText(document, 'zh-CN');
  for (const marker of ['````', '~~~~']) {
    const example = `${marker}text\n${text}\n${marker.slice(1)}\n${text}\n${marker}\n`;
    const content = `${example}${text}`;
    const titles = annotationMessageTitles(content);
    assert.equal(titles.length, 1);
    assert.equal(titles[0]!.start, example.length);
  }
  assert.deepEqual(annotationMessageTitles(`    ${text.replaceAll('\n', '\n    ')}`), []);
  assert.deepEqual(annotationMessageTitles(`\`\`\`text\n${text}`), []);
});

test('普通标题、修改格式、截断行与数量不符均保留原文', () => {
  const text = annotationListText(document, 'zh-CN');
  for (const content of [
    '图片标注',
    text.split('\n')[0]!,
    text.replace('编号可能不连续', '编号已改'),
    text.replace('共 2 处', '共 3 处'),
    text.replace('共 2 处', '共 1 处'),
    text.replace('共 2 处', '共 65 处'),
    text.replace('#3 区域', '#3 自定义'),
    text.slice(0, text.lastIndexOf('\n')),
  ])
    assert.deepEqual(annotationMessageTitles(content), [], content);
});

test('输入框折叠范围保留完整清单原文，知识库标签在块内部时不折叠', () => {
  const raw = annotationInsertText(document, 'zh-CN', { reason: 'version-changed' });
  const content = `前文\n${raw}\n后文`;
  const blocks = annotationDraftBlocks(content);
  assert.deepEqual(blocks, [{ start: 3, end: 3 + raw.length, value: raw }]);
  const context = {
    type: 'knowledge' as const,
    version: 1 as const,
    action: 'ask' as const,
    baseId: 'base',
    baseName: '资料',
  };
  assert.deepEqual(annotationDraftBlocks(content, { ...context, textOffset: 4 }), []);
  assert.deepEqual(annotationDraftBlocks(content, { ...context, textOffset: 3 }), blocks);
  assert.deepEqual(
    annotationDraftBlocks(content, { ...context, textOffset: 3 + raw.length }),
    blocks,
  );
});

test('输入框序列化与知识库位置累计完整标注原文，不累计显示标签的长度', () => {
  const raw = annotationInsertText(document, 'en-US', { relativePath: 'image.png' });
  const slots: ComposerSlots = [
    { type: 'text', value: '前文' },
    { type: 'custom', key: 'image-annotation-1', formatResult: () => raw },
    { type: 'text', value: '\n之后' },
    { type: 'custom', key: 'knowledge-task', formatResult: () => '' },
    { type: 'text', value: '问题' },
  ];
  assert.equal(slots.map(composerSlotText).join(''), `前文${raw}\n之后问题`);
  assert.equal(composerTaskOffset(slots, 'knowledge-task'), 2 + raw.length + 3);
  assert.equal(composerTaskOffset(slots.slice(0, 3), 'knowledge-task'), undefined);
});
