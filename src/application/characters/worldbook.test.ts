import assert from 'node:assert/strict';
import test from 'node:test';
import { parseWorldbook } from './worldbook.ts';
import { activateWorldbook } from '../../shared/contracts/character-worldbook.ts';

const source = `# 世界书
## **A**
- id: alpha
- 触发词: 昔涟, Cyrene
- 常驻: 否
- 连带触发词: 翁法罗斯
- 内容：A 的正文

  第二段。

\`\`\`md
## 不应识别为条目
- 触发词: 伪条目
\`\`\`

## B
- id: beta
- 触发词: 翁法罗斯
- 常驻: 否
- 连带触发词: 遥远
- 内容: B 的正文

## C
- id: gamma
- 触发词: 遥远
- 常驻: 否
- 内容: C 的正文

## 常驻
- id: permanent
- 常驻: 是
- 内容: 一直在
`;
test('worldbook uses Markdown boundaries, stable ids, multiline content and one-hop activation', () => {
  const entries = parseWorldbook(source, 'world.md');
  assert.equal(entries.length, 4);
  assert.match(entries[0]!.content, /第二段/);
  assert.match(entries[0]!.content, /## 不应识别/);
  assert.deepEqual(activateWorldbook(entries, 'ＣＹＲＥＮＥ', []), ['alpha', 'beta', 'permanent']);
  const once = activateWorldbook(entries, '昔涟 昔涟 昔涟', []);
  assert.deepEqual(activateWorldbook(entries, '昔涟', once), once);
  assert.deepEqual(activateWorldbook(entries, '你好', []), ['permanent']);
});
test('worldbook rejects duplicate ids, invalid metadata and missing triggers', () => {
  assert.throws(
    () => parseWorldbook(source.replace('id: beta', 'id: alpha'), 'world.md'),
    /id 重复/,
  );
  assert.throws(() => parseWorldbook('## A\n- 常驻: 错\n- 内容: 正文', 'world.md'), /常驻/);
  assert.throws(() => parseWorldbook('## A\n无触发词正文', 'world.md'), /缺少触发词/);
  assert.deepEqual(parseWorldbook('', 'world.md'), []);
  const separated = parseWorldbook(
    '## A\n- id: a\n- 触发词: A\n\n正文\n---\n\n继续正文',
    'world.md',
  );
  assert.equal(separated.length, 1);
  assert.match(separated[0]!.content, /继续正文/);
});
