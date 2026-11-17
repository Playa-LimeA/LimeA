import assert from 'node:assert/strict';
import test from 'node:test';
import { composerSlashQuery, filterComposerCommands } from './composer-command.ts';
import { ComposerHistory, sameComposerValue } from './composer-history.ts';

test('光标处的独立斜杠能检索，路径、网址和代码不会变成命令候选', () => {
  for (const text of ['/', '/compact', '请先 /分支', '第一行\n/side'])
    assert.ok(composerSlashQuery(text, text.length), text);
  for (const text of [
    'https://example.com/a',
    'E:/LimeA/test',
    '/tmp/file',
    '`/compact',
    '```text\n/branch',
    '~~~\n/branch',
    '``code /branch',
    '`first line\nnext /branch',
    '``code ` inner /branch',
    '````\n```\n/branch',
  ])
    assert.equal(composerSlashQuery(text, text.length), null, text);
  assert.deepEqual(composerSlashQuery('/compact 后续文字', 8), {
    start: 0,
    end: 8,
    query: 'compact',
  });
  assert.ok(composerSlashQuery('```\ncode\n```\n/branch', 21));
  for (const text of ['``code`` /branch', '`first\nsecond` /branch', '\\` ordinary /branch'])
    assert.ok(composerSlashQuery(text, text.length), text);
});

test('命令名称、别名和说明检索保留禁用状态', () => {
  const options = [
    { id: 'compact' as const, label: '压缩上下文', description: '整理历史' },
    {
      id: 'side-chat' as const,
      label: '侧边对话',
      description: '独立追问',
      disabled: '模式不支持',
    },
  ];
  assert.equal(filterComposerCommands(options, 'COMP').at(0)?.id, 'compact');
  assert.equal(filterComposerCommands(options, '追问').at(0)?.disabled, '模式不支持');
  assert.equal(filterComposerCommands(options, 'unknown').length, 0);
});

test('空正文命令参与撤销、替换、删除和重做，普通文本没有执行身份', () => {
  const empty = { value: '', selection: { start: 0, end: 0 } };
  const history = new ComposerHistory(empty);
  history.prepare(empty);
  const branch = { ...empty, command: 'branch' as const };
  history.record(branch);
  assert.equal(history.enabled, true);
  assert.deepEqual(history.move(-1), empty);
  assert.deepEqual(history.move(1), branch);
  history.prepare(branch);
  const side = { ...empty, command: 'side-chat' as const };
  history.record(side);
  assert.deepEqual(history.move(-1), branch);
  assert.deepEqual(history.move(1), side);
  history.prepare(side);
  history.record(empty);
  assert.deepEqual(history.move(-1), side);
  assert.equal(sameComposerValue(branch, { value: '/branch' }), false);
  history.reset({ ...empty, value: '/branch' });
  assert.equal(history.current.command, undefined);
});
