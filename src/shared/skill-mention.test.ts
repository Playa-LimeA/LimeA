import assert from 'node:assert/strict';
import test from 'node:test';
import { serializeSkillMention, skillMentions, skillMentionDisplayText } from './skill-mention.ts';
import { serializePluginPrompt, pluginPromptDisplayText } from './plugin-prompt.ts';
import { composerDraftBlocks } from '../ui/default/features/chat/composer-annotation.ts';
import { ComposerHistory } from '../ui/default/features/chat/composer-history.ts';

test('技能引用保留完整插件身份，显示名转义且不接受路径或畸形地址', () => {
  const raw = serializeSkillMention('connectors.notion:workspace', '知识库 [Notion]');
  assert.equal(skillMentions(raw)[0]?.name, 'connectors.notion:workspace');
  assert.equal(skillMentionDisplayText(raw), '知识库  Notion');
  assert.throws(() => serializeSkillMention('../test'));
  for (const bad of [
    '[$x](skill://../x)',
    '[$x](skill://x?y)',
    '[$x](skill://x#y)',
    '[$x](skill://x%3Ay)',
    '[$x](https://example.com)',
    '![$x](skill://x)',
  ])
    assert.deepEqual(skillMentions(bad), [], bad);
});

test('标记解析复用Markdown上下文并保持CRLF、列表、引用和重复链接的原文偏移', () => {
  const raw = serializeSkillMention('skill-creator');
  for (const text of [
    `正文\r\n${raw}`,
    `- ${raw}\r\n- 文字 ${raw}`,
    `> ${raw}`,
    `> intro\r\n> ${raw}`,
    `- intro\n  ${raw}`,
    `正文 ${raw} ${raw}`,
  ]) {
    const entries = skillMentions(text);
    assert.ok(entries.length > 0);
    for (const entry of entries) assert.equal(text.slice(entry.start, entry.end), raw);
  }
  for (const text of [
    `\`${raw}\``,
    `\`\`\`\n${raw}\n\`\`\``,
    `    ${raw}`,
    `\\${raw}`,
    `<div>\n${raw}\n</div>`,
  ])
    assert.deepEqual(skillMentions(text), [], text);
  const sameInCode = `\`${raw}\` ${raw}`;
  assert.equal(skillMentions(sameInCode)[0]?.start, sameInCode.lastIndexOf(raw));
  assert.deepEqual(skillMentions('`[$x](skill://x)` [$x](limea-skill-mention:1)'), []);
  const collision = '[$x](skill://x) [$x](limea-skill-mention:0)';
  assert.equal(skillMentions(collision).length, 1);
  assert.equal(skillMentionDisplayText(collision), 'x [$x](limea-skill-mention:0)');
});

test('技能块不递归折叠插件提示，原文参与草稿撤销和标题投影', () => {
  const raw = serializeSkillMention('skill-creator');
  const prompt = serializePluginPrompt({ label: '试卷', content: raw })!;
  assert.deepEqual(
    composerDraftBlocks(prompt).map((block) => block.kind),
    ['prompt'],
  );
  assert.equal(pluginPromptDisplayText(`${raw}\n${prompt}`), 'skill-creator\n试卷');
  const baseline = { value: '/', selection: { start: 1, end: 1 } };
  const selected = { value: `${raw} `, selection: { start: raw.length + 1, end: raw.length + 1 } };
  const history = new ComposerHistory(baseline);
  history.record(selected);
  assert.equal(history.enabled, true);
  assert.deepEqual(history.move(-1), baseline);
  assert.deepEqual(history.move(1), selected);
  history.record({ value: '', selection: { start: 0, end: 0 } });
  assert.equal(history.move(-1)?.value, selected.value);
});
