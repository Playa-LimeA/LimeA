import assert from 'node:assert/strict';
import test from 'node:test';
import { annotationInsertText } from '../../../../shared/annotation-list.ts';
import {
  ComposerHistory,
  COMPOSER_UNDO_LIMIT,
  sameComposerValue,
  type ComposerCheckpoint,
} from './composer-history.ts';

const raw = annotationInsertText(
  {
    version: 1,
    target: { messageId: 'message', source: 'image.png' },
    nextIndex: 2,
    image: { width: 100, height: 100 },
    items: [
      {
        id: 'item',
        index: 1,
        kind: 'rect',
        box: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 },
        note: '备注',
        createdAt: 0,
      },
    ],
  },
  'zh-CN',
  { relativePath: 'image.png' },
);
const checkpoint = (value: string): ComposerCheckpoint => ({
  value,
  selection: { start: value.length, end: value.length },
});

test('首次引入标注前保留普通草稿基线，删空、撤销和重做还原原文与任务信息', () => {
  const before = { ...checkpoint('普通文字'), selection: { start: 0, end: 4 } };
  const history = new ComposerHistory(before);
  assert.equal(history.enabled, false);
  history.prepare(before);
  const annotated: ComposerCheckpoint = {
    ...checkpoint(`普通文字\n${raw}`),
    inputContext: {
      type: 'knowledge',
      version: 1,
      action: 'ask',
      baseId: 'base',
      baseName: '资料',
      textOffset: 5,
    },
  };
  history.record(annotated);
  assert.equal(history.enabled, true);
  assert.deepEqual(history.move(-1), before);
  assert.deepEqual(history.move(1), annotated);
  history.prepare(annotated);
  history.record(checkpoint(''));
  assert.deepEqual(history.move(-1), annotated);
  assert.equal(history.move(1)?.value, '');
  history.reset(checkpoint(''));
  assert.equal(history.enabled, false);
  assert.equal(history.move(-1), undefined);
});

test('连续相邻输入合并，剪切粘贴事务分开，撤销后新编辑丢弃重做分支', () => {
  const original = checkpoint(raw);
  const history = new ComposerHistory(original);
  history.prepare(original, 'insertText');
  history.record(checkpoint(`${raw}a`));
  history.prepare(checkpoint(`${raw}a`), 'insertText');
  history.record(checkpoint(`${raw}ab`));
  assert.deepEqual(history.move(-1), original);
  assert.equal(history.move(1)?.value, `${raw}ab`);
  history.prepare(history.current);
  history.record(checkpoint('替换文字'));
  assert.equal(history.move(-1)?.value, `${raw}ab`);
  history.prepare(history.current);
  history.record(checkpoint(`${raw}新编辑`));
  assert.equal(history.move(1), undefined);
});

test('普通草稿继续原生撤销，知识库默认偏移零不产生伪历史', () => {
  const history = new ComposerHistory(checkpoint(''));
  history.record(checkpoint('a'));
  history.record(checkpoint('ab'));
  assert.equal(history.enabled, false);
  assert.equal(history.move(-1), undefined);
  const inputContext = {
    type: 'knowledge' as const,
    version: 1 as const,
    action: 'ask' as const,
    baseId: 'base',
    baseName: '资料',
  };
  assert.equal(
    sameComposerValue(
      { value: raw, inputContext },
      { value: raw, inputContext: { ...inputContext, textOffset: 0 } },
    ),
    true,
  );
  assert.equal(
    sameComposerValue(
      { value: '短', inputContext: { ...inputContext, textOffset: 100 } },
      { value: '短', inputContext: { ...inputContext, textOffset: 1 } },
    ),
    true,
    '按实际可见位置比较，旧越界偏移不产生伪历史',
  );
  assert.equal(
    sameComposerValue(
      { value: '😀', inputContext: { ...inputContext, textOffset: 1 } },
      { value: '😀', inputContext: { ...inputContext, textOffset: 0 } },
    ),
    true,
    '标签不能落在代理对中间',
  );
});

test('程序填入普通建议后一次撤销恢复空草稿及选区', () => {
  const empty = checkpoint('');
  const suggestion = checkpoint('检查现有测试');
  const history = new ComposerHistory(empty);
  history.prepare(empty);
  history.record(suggestion, { trackPlainText: true });
  assert.equal(history.enabled, true);
  assert.deepEqual(history.move(-1), empty);
  assert.deepEqual(history.move(1), suggestion);
});

test('历史最多保留50次撤销，截断旧记录仍能完整恢复与重做', () => {
  const history = new ComposerHistory(checkpoint(raw));
  for (let index = 0; index < COMPOSER_UNDO_LIMIT + 20; index++)
    history.record(checkpoint(`${index}\n${raw}`));
  let steps = 0;
  while (history.move(-1)) steps++;
  assert.equal(steps, COMPOSER_UNDO_LIMIT);
  let redoSteps = 0;
  while (history.move(1)) redoSteps++;
  assert.equal(redoSteps, steps);
  assert.equal(history.current.value, `${COMPOSER_UNDO_LIMIT + 19}\n${raw}`);
});

test('原文与任务元数据都计入8MiB预算，超限丢弃旧记录而不截断当前草稿', () => {
  for (const metadata of [false, true]) {
    const history = new ComposerHistory(checkpoint(raw));
    for (let index = 0; index < 10; index++) {
      const next: ComposerCheckpoint = checkpoint(
        `${index}\n${raw}${metadata ? '' : 'x'.repeat(700000)}`,
      );
      if (metadata)
        next.inputContext = {
          type: 'knowledge',
          version: 1,
          action: 'ask',
          baseId: 'base',
          baseName: 'x'.repeat(700000),
          textOffset: index,
        };
      history.record(next);
    }
    const last = history.current;
    let steps = 0;
    while (history.move(-1)) steps++;
    assert.ok(steps > 0 && steps < 9);
    while (history.move(1)) {
      /* 重做全部保留的快照 */
    }
    assert.deepEqual(history.current, last);
  }
});
