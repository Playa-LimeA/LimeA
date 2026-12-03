import assert from 'node:assert/strict';
import test from 'node:test';
import { asSchema } from 'ai';
import { createSkillTool, createTeamSkillTool } from './skill.ts';
import {
  parseToolInput,
  parseToolResult,
  summarizeToolResult,
} from '../../../shared/contracts/tools/tool.ts';

const loaded = {
  name: 'pdf-tools',
  content: '# PDF tools\n\nRead references/guide.md.',
  references: ['guide.md'],
  scripts: ['make.py'],
  assets: [],
  truncated: false,
};

test('Skill loads a body through the reader and returns a typed result', async () => {
  const calls: unknown[] = [];
  const tool = createSkillTool({
    async load(input) {
      calls.push(input);
      return loaded;
    },
  });
  const result = await tool.execute({ name: 'pdf-tools' });
  assert.deepEqual(calls, [{ name: 'pdf-tools' }]);
  assert.deepEqual(result, { type: 'skill', ...loaded });
  assert.deepEqual(parseToolResult('Skill', result), result);
  assert.deepEqual(summarizeToolResult(result), {
    type: 'skill',
    name: 'pdf-tools',
    truncated: false,
    referenceCount: 1,
    scriptCount: 1,
    assetCount: 0,
  });
});

test('Skill preserves the full plugin identity and prefixed input through dispatch validation', async () => {
  const calls: unknown[] = [];
  const tool = createSkillTool({
    async load(input) {
      calls.push(input);
      return { ...loaded, name: input.name, reference: 'guide.md', content: 'guide' };
    },
  });
  const input = { name: 'connectors.notes:pdf-tools', reference: 'references/guide.md' };
  const parsed = parseToolInput('Skill', input);
  assert.deepEqual(parsed, input);
  const result = await tool.execute(parsed);
  assert.deepEqual(calls, [input]);
  assert.equal(result.name, input.name);
  assert.equal(result.reference, 'guide.md');
  assert.equal(result.content, 'guide');
  assert.deepEqual(parseToolResult('Skill', result), result);

  await assert.rejects(() => tool.execute({ name: 'PDF Tools' }));
  await assert.rejects(() => tool.execute({ name: 'pdf-tools', reference: '../x' }));
  assert.deepEqual(parseToolInput('Skill', { name: 'pdf-tools' }), { name: 'pdf-tools' });
});

test('Work and Team expose localized Skill descriptions and JSON Schema parameters', async () => {
  const reader = {
    async load() {
      return loaded;
    },
  };
  const work = createSkillTool(reader);
  const team = createTeamSkillTool(reader);
  assert.match(work.description, /skill:\/\//);
  assert.match(work.descriptionByLanguage['zh-CN'], /完整标识/);
  assert.match(team.description, /current role’s installed skill catalog/);
  assert.match(team.descriptionByLanguage['zh-CN'], /当前角色已安装/);
  assert.doesNotMatch(team.description, /skill:\/\/|plugin|shell/i);
  assert.doesNotMatch(team.descriptionByLanguage['zh-CN'], /skill:\/\/|插件|shell/i);

  for (const tool of [work, team]) {
    const en = await asSchema(tool.inputSchema).jsonSchema;
    const zh = await asSchema(tool.inputSchemaByLanguage['zh-CN']).jsonSchema;
    const enName = en.properties?.['name'];
    const zhName = zh.properties?.['name'];
    const enReference = en.properties?.['reference'];
    const zhReference = zh.properties?.['reference'];
    assert.ok(typeof enName === 'object' && typeof zhName === 'object');
    assert.ok(typeof enReference === 'object' && typeof zhReference === 'object');
    assert.match(enName.description ?? '', tool === work ? /full skill identifier/ : /role/);
    assert.match(zhName.description ?? '', tool === work ? /完整标识/ : /角色已安装/);
    assert.match(enReference.description ?? '', /references\/.+scripts\//);
    assert.match(zhReference.description ?? '', /references\/文件名.+scripts\/文件名/);
  }
});
