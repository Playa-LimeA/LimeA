import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendPluginPrompt,
  pluginPromptBlocks,
  pluginPromptDisplayText,
  serializePluginPrompt,
} from './plugin-prompt.ts';
import { composerDraftBlocks } from '../ui/default/features/chat/composer-annotation.ts';
import { ComposerHistory } from '../ui/default/features/chat/composer-history.ts';
import { annotationInsertText } from './annotation-list.ts';

test('提示完整往返、保留既有输入、重复点击不叠加', () => {
  const prompt = { label: '试卷', content: '请出题\r\n保留😀和\n:::结束符' };
  const raw = serializePluginPrompt(prompt)!;
  const value = appendPluginPrompt('先前文字 ', prompt)!;
  assert.ok(value.startsWith('先前文字 \n'));
  assert.deepEqual(
    pluginPromptBlocks(value).map(({ label, content }) => ({ label, content })),
    [{ label: '试卷', content: prompt.content.replace(/\r\n/g, '\n') }],
  );
  assert.equal(appendPluginPrompt(value, prompt), value);
  assert.equal(appendPluginPrompt('```js\nconst value = 1;', prompt), null);
  assert.equal(composerDraftBlocks(raw)[0]?.value, raw);
});

test('损坏、超界、围栏内提示保留原文，嵌套只展示外层', () => {
  const raw = serializePluginPrompt({ label: '试卷', content: '正文' })!;
  for (const text of [
    raw.slice(0, -1),
    raw.replace('"length":2', '"length":3'),
    `\`\`\`text\n${raw}\n\`\`\``,
    `~~~\n${raw}\n~~~`,
  ])
    assert.deepEqual(pluginPromptBlocks(text), []);
  assert.equal(serializePluginPrompt({ label: 'a'.repeat(41), content: 'a' }), null);
  assert.equal(serializePluginPrompt({ label: 'a', content: 'a'.repeat(6001) }), null);
  assert.equal(serializePluginPrompt({ label: 'a\nb', content: 'a' }), null);
  const outer = serializePluginPrompt({ label: '外层', content: raw })!;
  assert.equal(pluginPromptBlocks(outer).length, 1);
  assert.equal(pluginPromptBlocks(outer)[0]?.content, raw);
});

test('知识标签在提示内部时显示原文，提示内标注不产生交叠插槽', () => {
  const annotation = annotationInsertText(
    {
      version: 1,
      target: { messageId: 'm', source: 'a.png' },
      nextIndex: 2,
      image: { width: 100, height: 100 },
      items: [
        {
          id: 'a',
          index: 1,
          kind: 'rect',
          box: { x: 0, y: 0, width: 0.5, height: 0.5 },
          note: '备注',
          createdAt: 0,
        },
      ],
    },
    'zh-CN',
    { relativePath: 'a.png' },
  );
  const raw = serializePluginPrompt({ label: '试卷', content: annotation })!;
  assert.equal(composerDraftBlocks(raw).length, 1);
  assert.equal(composerDraftBlocks(raw)[0]?.kind, 'prompt');
  assert.deepEqual(
    composerDraftBlocks(raw, {
      type: 'knowledge',
      version: 1,
      action: 'ask',
      baseId: 'base',
      baseName: '资料',
      textOffset: raw.indexOf(annotation),
    }),
    [],
  );
});

test('插入提示、删除与撤销重做保持完整原文', () => {
  const before = { value: '旧草稿', selection: { start: 3, end: 3 } };
  const history = new ComposerHistory(before);
  const raw = appendPluginPrompt(before.value, { label: '试卷', content: '完整内部要求' })!;
  history.record({ value: raw, selection: { start: raw.length, end: raw.length } });
  assert.equal(history.move(-1)?.value, before.value);
  assert.equal(history.move(1)?.value, raw);
  history.record({ value: '', selection: { start: 0, end: 0 } });
  assert.equal(history.move(-1)?.value, raw);
});

test('派生摘要只压缩完整提示，损坏或围栏中的示例保持原文', () => {
  const raw = serializePluginPrompt({ label: '试卷', content: '完整内部提示'.repeat(100) })!;
  assert.equal(pluginPromptDisplayText(`${raw}\n请出五题`), '试卷\n请出五题');
  for (const value of [raw.slice(0, 160), `\`\`\`\n${raw}\n\`\`\``, '普通内容'])
    assert.equal(pluginPromptDisplayText(value), value);
});
