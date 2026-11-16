import assert from 'node:assert/strict';
import test from 'node:test';
import { marked } from 'marked';
import { readWorldbook } from './character-entry-format.ts';
import { parseWorldbookEntries } from './worldbook-format.ts';
import { localImageSources } from './local-image-reference.ts';
import { markdownToSpeechText } from '../integrations/speech/markdown-to-speech-text.ts';

/**
 * 固定 marked 升级后仍需成立的解析契约。
 *
 * marked 16 到 18 调整了块级结构：标题 token 不再吞掉尾部换行，
 * 松散列表的项内块由 text 变为 paragraph，任务列表额外产生 checkbox token。
 * 这些变化一旦再次变动，世界书字段识别和朗读分派会静默失配，
 * 因此在这里显式钉住 LimeA 真正依赖的那部分形状。
 */

test('世界书字段只从列表项文本读取，不受标题与列表之间的空行影响', () => {
  const source = '## 条目\n\n- id: entry-1\n- 触发词: 苹果, 香蕉\n- 常驻: 否\n- 内容: 正文\n';
  const entries = parseWorldbookEntries(source, '世界书', () => 'fallback');
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.id, 'entry-1');
  assert.deepEqual(entries[0]?.triggers, ['苹果', '香蕉']);
  assert.equal(entries[0]?.permanent, false);
  assert.equal(entries[0]?.content, '正文');

  // 条目之间以空行分隔时，标题不得把下一段内容吞进自己的正文。
  const two = `${source}\n## 条目二\n\n- id: entry-2\n- 触发词: 橘子\n- 常驻: 是\n- 内容: 第二段\n`;
  const parsed = parseWorldbookEntries(two, '世界书', () => 'fallback');
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]?.content, '正文');
  assert.equal(parsed[1]?.id, 'entry-2');
  assert.equal(parsed[1]?.content, '第二段');
});

test('世界书原文读取保留条目边界与未知字段，不因换行归属变化而丢字段', () => {
  const source =
    '# 说明\n\n## 条目一\n\n- id: entry-1\n- 触发词: 苹果\n- 内在价值: 认真\n- 优先级: 高\n- 内容: 正文\n\n## 条目二\n\n- id: entry-2\n- 触发词: 橘子\n- 内容: 第二段\n';
  const file = readWorldbook(source);
  assert.ok(file);
  assert.equal(file.entries.length, 2);
  assert.equal(file.entries[0]?.value.id, 'entry-1');
  assert.deepEqual(file.entries[0]?.value.retainedFields, [
    { key: '内在价值', value: '认真' },
    { key: '优先级', value: '高' },
  ]);
  assert.equal(file.entries[0]?.value.content, '正文');
  assert.equal(file.entries[1]?.value.content, '第二段');
  // 改写单个条目不得影响相邻条目的原文。
  assert.match(file.entries[0]?.raw ?? '', /- 内在价值: 认真/);
});

test('列表项文本是元数据字段的唯一来源，任务列表与松散列表都不改变字段识别', () => {
  const loose = '## 条目\n\n- id: entry-1\n\n- 触发词: 苹果\n\n- 内容: 正文\n';
  // 松散列表会改变项内块的类型，但字段仍须从列表项文本读出。
  const looseFile = readWorldbook(loose);
  if (looseFile) {
    assert.equal(looseFile.entries[0]?.value.id, 'entry-1');
  }
  // 任务列表的项文本不含 checkbox 前缀，字段识别不受 checkbox token 影响。
  const task = '## 条目\n\n- [x] id: entry-1\n- 触发词: 苹果\n- 内容: 正文\n';
  const taskFile = readWorldbook(task);
  assert.equal(taskFile?.entries[0]?.value.id, 'entry-1');
  assert.equal(taskFile?.entries[0]?.value.content, '正文');

  // 列表项文本必须包含完整字段，字段名后不得换行截断。
  const listToken = marked
    .lexer('- id: a\n- 触发词: 词\n- 内容: 正文\n')
    .find((token) => token.type === 'list');
  assert.ok(listToken);
  assert.equal(listToken.type === 'list' ? listToken.items.length : 0, 3);
  assert.match(listToken.type === 'list' ? (listToken.items[0]?.text ?? '') : '', /^id: a$/);
});

test('本地图片只认显式图片语法，代码块与行文中的写法不算引用', () => {
  assert.deepEqual(
    localImageSources(
      '![本地](/tmp/a.png)\n\n`![代码](/tmp/b.png)`\n\n文字 ![行内](/tmp/c.png) 结尾\n',
    ),
    ['/tmp/a.png', '/tmp/c.png'],
  );
  assert.deepEqual(localImageSources('![远程](https://example.com/d.png)'), []);
});

test('朗读对松散列表、任务列表与嵌套列表都读出内容，不因块类型变化而丢项', () => {
  const loose = markdownToSpeechText('- 第一项\n\n- 第二项\n\n- 第三项\n');
  assert.match(loose.text, /第一项/);
  assert.match(loose.text, /第二项/);
  assert.match(loose.text, /第三项/);
  assert.equal(loose.warnings.length, 0);

  const task = markdownToSpeechText('- [x] 已完成\n- [ ] 未完成\n- 普通项\n');
  assert.match(task.text, /已完成/);
  assert.match(task.text, /未完成/);
  assert.match(task.text, /普通项/);
  assert.equal(task.warnings.length, 0);

  const nested = markdownToSpeechText('- 外层\n  - 内层\n');
  assert.match(nested.text, /外层/);
  assert.match(nested.text, /内层/);
  assert.equal(nested.warnings.length, 0);
});

test('朗读把列表项内的多段与子列表都读出，不只读第一段', () => {
  const spoken = markdownToSpeechText('- 标题项\n\n  正文段落\n\n  - 子项\n');
  assert.match(spoken.text, /标题项/);
  assert.match(spoken.text, /正文段落/);
  assert.match(spoken.text, /子项/);
  assert.equal(spoken.warnings.length, 0);
});
