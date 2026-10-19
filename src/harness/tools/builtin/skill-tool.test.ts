import assert from 'node:assert/strict';
import test from 'node:test';
import { createSkillTool } from './skill.ts';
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

test('Skill passes an explicit reference and rejects invalid names', async () => {
  const calls: unknown[] = [];
  const tool = createSkillTool({
    async load(input) {
      calls.push(input);
      return { ...loaded, reference: 'guide.md', content: 'guide' };
    },
  });
  const result = await tool.execute({ name: 'pdf-tools', reference: 'guide.md' });
  assert.deepEqual(calls, [{ name: 'pdf-tools', reference: 'guide.md' }]);
  assert.equal(result.reference, 'guide.md');
  assert.equal(result.content, 'guide');

  await assert.rejects(() => tool.execute({ name: 'PDF Tools' }));
  await assert.rejects(() => tool.execute({ name: 'pdf-tools', reference: '../x' }));
  assert.deepEqual(parseToolInput('Skill', { name: 'pdf-tools' }), { name: 'pdf-tools' });
});
