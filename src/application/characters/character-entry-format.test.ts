import assert from 'node:assert/strict';
import test from 'node:test';
import { parseWorldbook } from './worldbook.ts';
import {
  readExamples,
  readWorldbook,
  replaceEntry,
  writeExample,
  writeWorldbookEntry,
} from '../../shared/character-entry-format.ts';

test('世界书条目生成后可被真实解析器读取，原有不支持的字段不被丢弃', () => {
  const draft = {
    name: '翁法罗斯',
    id: 'world-1',
    triggers: '翁法罗斯, Amphoreus',
    permanent: false,
    linkedTriggers: '圣城',
    content: '第一段\n\n第二段\n\n## 正文中的标题',
  };
  const source = writeWorldbookEntry(draft);
  const parsed = parseWorldbook(source, 'worldbook/world.md');
  assert.deepEqual(parsed, [
    { ...draft, triggers: ['翁法罗斯', 'Amphoreus'], linkedTriggers: ['圣城'] },
  ]);
  const list = readWorldbook(source)!;
  assert.equal(list.entries[0]?.value.content, draft.content);
  const richContent = '段落\n\n- 项目一\n- 项目二\n\n> 引用\n\n```js\nconst value = 1;\n```';
  assert.equal(
    parseWorldbook(writeWorldbookEntry({ ...draft, content: richContent }), 'worldbook/world.md')[0]
      ?.content,
    richContent,
  );
  const original =
    '# 世界书说明\n\n## 旧条目\n- id: old\n- 触发词: 旧\n- 内在价值: 60\n- 内容: 保留\n';
  const old = readWorldbook(original)!;
  const rewritten = replaceEntry(
    old,
    0,
    writeWorldbookEntry({ ...old.entries[0]!.value, content: '新内容' }),
  );
  assert.match(rewritten, /内在价值: 60/);
  assert.match(rewritten, /内容: 新内容/);
  assert.equal(readWorldbook('## 未知\n- 触发词: a\n- 未知字段: b\n- 内容: c'), null);
  const first = '## 第一条\n- id: first\n- 触发词: 一\n- 内容: 原文\n';
  const second = '## 第二条\n- id: second\n- 触发词: 二\n- 内容: 保留\n';
  const before = `# 说明\n\n${first}${second}`;
  const updated = replaceEntry(readWorldbook(before)!, 0, source);
  assert.ok(updated.startsWith('# 说明\n\n'));
  assert.ok(updated.endsWith(second));
});

test('对话示例以描述和原话往返，不识别的原文保留供代码编辑', () => {
  const item = { description: '审美 / 粉色的爱', quote: '「没有人能拒绝粉色！\n像花瓣一样温柔♪」' };
  const raw = writeExample(item);
  assert.deepEqual(readExamples(raw)?.entries[0]?.value, item);
  const second = writeExample({ description: '问候', quote: '你好' });
  const combined = replaceEntry(readExamples(raw)!, 1, second);
  assert.equal(readExamples(combined)?.entries.length, 2);
  assert.deepEqual(
    readExamples(replaceEntry(readExamples(' \n')!, 0, raw))?.entries[0]?.value,
    item,
  );
  assert.equal(readExamples('# 自由格式\n\n原文内容'), null);
});
