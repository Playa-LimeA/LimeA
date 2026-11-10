import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { annotationInsertText, annotationListText } from './annotation-list.ts';
import type { AnnotationDocument } from './contracts/image-annotation.ts';

const item = (
  index: number,
  box: { x: number; y: number; width: number; height: number },
  note?: string,
) => ({
  id: randomUUID(),
  index,
  createdAt: index,
  kind: 'rect' as const,
  box,
  ...(note === undefined ? {} : { note }),
});

const document = (items: AnnotationDocument['items']): AnnotationDocument => ({
  version: 1,
  target: { messageId: 'assistant-1', source: 'draft.png' },
  nextIndex: Math.max(1, ...items.map((value) => value.index + 1)),
  image: { width: 1280, height: 720 },
  items,
});

test('清单按序号排序，坐标转百分比并保留一位小数', () => {
  const text = annotationListText(
    document([
      item(3, { x: 0.05, y: 0.8, width: 0.91, height: 0.185 }, '整块面板错位'),
      item(1, { x: 0.12, y: 0.44, width: 0.185, height: 0.142 }, '这个按钮点了没反应'),
    ]),
    'zh-CN',
  );
  assert.deepEqual(text.split('\n'), [
    '图片标注（共 2 处，坐标为相对图片宽高的百分比，编号可能不连续）：',
    '#1 区域 [x 12.0%–30.5%, y 44.0%–58.2%] 备注：这个按钮点了没反应',
    '#3 区域 [x 5.0%–96.0%, y 80.0%–98.5%] 备注：整块面板错位',
  ]);
});

test('空备注写“无备注”，换行与连续空白被压成单空格', () => {
  const text = annotationListText(
    document([
      item(1, { x: 0, y: 0, width: 0.5, height: 0.5 }),
      item(2, { x: 0, y: 0, width: 0.5, height: 0.5 }, '第一行\n第二行   还有空格'),
    ]),
    'zh-CN',
  );
  const lines = text.split('\n');
  assert.match(lines[1]!, /备注：无备注$/);
  assert.match(lines[2]!, /备注：第一行 第二行 还有空格$/);
  assert.equal(lines.length, 3);
});

test('英文清单使用英文标签，备注同样归一', () => {
  const text = annotationListText(
    document([item(1, { x: 0.1, y: 0.2, width: 0.3, height: 0.4 }, '')]),
    'en-US',
  );
  assert.deepEqual(text.split('\n'), [
    'Image annotations (1 total; coordinates are percentages of image width and height; numbering may skip):',
    '#1 area [x 10.0%–40.0%, y 20.0%–60.0%] note: no note',
  ]);
});

test('贴边与越界输入都钳制到 100%，不会输出 100.1%', () => {
  // schema 会挡住越界与 NaN，这里直接构造非法输入，验证纯函数自身不产生 100.1%。
  const outOfRange = document([item(1, { x: 0.9, y: 0.5, width: 0.1004, height: 0.5 })]);
  const clamped = annotationListText(outOfRange, 'zh-CN').split('\n');
  assert.match(clamped[1]!, /x 90\.0%–100\.0%/);
  assert.ok(!clamped[1]!.includes('100.1%'));
  const text = annotationListText(
    document([item(1, { x: 0.5, y: 0.5, width: 0.5, height: 0.4999 })]),
    'zh-CN',
  );
  const line = text.split('\n')[1]!;
  assert.match(line, /x 50\.0%–100\.0%/);
  assert.match(line, /y 50\.0%–100\.0%/);
  assert.ok(!line.includes('100.1%'));
});

test('没有标注时返回空串，调用方据此不插入说明', () => {
  assert.equal(annotationListText(document([]), 'zh-CN'), '');
});

test('插入草稿：有路径时带上原图位置与读取提示', () => {
  const text = annotationInsertText(
    document([item(2, { x: 0.18, y: 0.55, width: 0.16, height: 0.13 }, '这个按钮点不动')]),
    'zh-CN',
    { relativePath: 'docs/a.png' },
  );
  assert.deepEqual(text.split('\n'), [
    '图片标注（共 1 处，坐标为相对图片宽高的百分比，编号可能不连续）：',
    '原图：docs/a.png（插入时已核对，请用 ReadImage 读取）',
    '#2 区域 [x 18.0%–34.0%, y 55.0%–68.0%] 备注：这个按钮点不动',
  ]);
});

test('插入草稿：没有路径时标题写明仅清单，且不出现原图行', () => {
  const text = annotationInsertText(
    document([item(1, { x: 0.1, y: 0.2, width: 0.3, height: 0.4 })]),
    'zh-CN',
    { reason: 'version-changed' },
  );
  const lines = text.split('\n');
  assert.match(lines[0]!, /本次只插入清单/);
  assert.equal(lines.length, 2);
  assert.ok(!text.includes('原图：'));
});

test('插入草稿：英文文案同步，空标注返回空串', () => {
  const text = annotationInsertText(
    document([item(1, { x: 0.1, y: 0.2, width: 0.3, height: 0.4 }, '')]),
    'en-US',
    { relativePath: 'docs/a.png' },
  );
  assert.deepEqual(text.split('\n'), [
    'Image annotations (1 total; coordinates are percentages of image width and height; numbering may skip):',
    'Image: docs/a.png (verified at insert time; read it with ReadImage)',
    '#1 area [x 10.0%–40.0%, y 20.0%–60.0%] note: no note',
  ]);
  assert.equal(annotationInsertText(document([]), 'zh-CN', { reason: 'version-changed' }), '');
});
