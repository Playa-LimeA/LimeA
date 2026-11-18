import assert from 'node:assert/strict';
import test from 'node:test';
import {
  serializeComposerMention,
  composerMentions,
  composerMentionDisplayText,
} from './composer-mention.ts';
import { serializePluginPrompt, pluginPromptDisplayText } from './plugin-prompt.ts';
import { composerDraftBlocks } from '../ui/default/features/chat/composer-annotation.ts';
import { ComposerHistory } from '../ui/default/features/chat/composer-history.ts';

test('技能引用保留完整插件身份，显示名转义且不接受路径或畸形地址', () => {
  const raw = serializeComposerMention('skill', 'connectors.notion:workspace', '知识库 [Notion]');
  assert.equal(composerMentions(raw)[0]?.name, 'connectors.notion:workspace');
  assert.equal(composerMentionDisplayText(raw), '知识库  Notion');
  assert.throws(() => serializeComposerMention('skill', '../test'));
  for (const bad of [
    '[$x](skill://../x)',
    '[$x](skill://x?y)',
    '[$x](skill://x#y)',
    '[$x](skill://x%3Ay)',
    '[$x](https://example.com)',
    '![$x](skill://x)',
  ])
    assert.deepEqual(composerMentions(bad), [], bad);
});

test('标记解析复用Markdown上下文并保持CRLF、列表、引用和重复链接的原文偏移', () => {
  const raw = serializeComposerMention('skill', 'skill-creator');
  for (const text of [
    `正文\r\n${raw}`,
    `- ${raw}\r\n- 文字 ${raw}`,
    `> ${raw}`,
    `> intro\r\n> ${raw}`,
    `- intro\n  ${raw}`,
    `正文 ${raw} ${raw}`,
  ]) {
    const entries = composerMentions(text);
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
    assert.deepEqual(composerMentions(text), [], text);
  const sameInCode = `\`${raw}\` ${raw}`;
  assert.equal(composerMentions(sameInCode)[0]?.start, sameInCode.lastIndexOf(raw));
  assert.deepEqual(composerMentions('`[$x](skill://x)` [$x](limea-composer-mention:1)'), []);
  const collision = '[$x](skill://x) [$x](limea-composer-mention:0)';
  assert.equal(composerMentions(collision).length, 1);
  assert.equal(composerMentionDisplayText(collision), 'x [$x](limea-composer-mention:0)');
});

test('插件与同名技能分别标识，投影保留代码和损坏的引用', () => {
  const plugin = serializeComposerMention('plugin', 'fixture.brand', '品牌');
  const skill = serializeComposerMention('skill', 'fixture', '品牌');
  assert.equal(plugin, '[@品牌](plugin://fixture.brand)');
  const text = `${plugin} ${skill} \`${plugin}\` [$品牌](plugin://fixture.brand) [@品牌](plugin://../brand)`;
  assert.deepEqual(
    composerDraftBlocks(text).map((block) => block.kind),
    ['plugin', 'skill'],
  );
  assert.equal(
    pluginPromptDisplayText(text),
    `品牌 品牌 \`${plugin}\` [$品牌](plugin://fixture.brand) [@品牌](plugin://../brand)`,
  );
  assert.throws(() => serializeComposerMention('plugin', 'brand:skill'));
});

test('技能块不递归折叠插件提示，原文参与草稿撤销和标题投影', () => {
  const raw = serializeComposerMention('skill', 'skill-creator');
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
