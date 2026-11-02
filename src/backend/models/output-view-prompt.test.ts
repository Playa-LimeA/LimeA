import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { loadSystemPrompts } from '../../infrastructure/filesystem/system-prompts.ts';
import { MODE_CONFIG } from '../../shared/conversation-modes.ts';
import { selectOutputViewPrompt } from './output-view-prompt.ts';

test('只向已启用模式注入可用类型，保留其他共享能力边界', async () => {
  const prompts = await loadSystemPrompts(resolve('.'));
  for (const text of Object.values(prompts.views)) {
    for (const mode of ['work', 'chat'] as const) {
      const prompt = selectOutputViewPrompt(text, MODE_CONFIG[mode].outputViews)!;
      assert.match(prompt, /limea-view/);
      for (const type of MODE_CONFIG[mode].outputViews) assert.ok(prompt.includes(`## ${type}`));
    }
    const timeline = selectOutputViewPrompt(text, ['timeline'])!;
    assert.match(timeline, /## timeline/);
    assert.doesNotMatch(timeline, /## image-list|## distribution/);
    for (const mode of ['learn', 'group'] as const)
      assert.equal(selectOutputViewPrompt(text, MODE_CONFIG[mode].outputViews), undefined);
  }
});
