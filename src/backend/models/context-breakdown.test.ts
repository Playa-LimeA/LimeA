import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import type { ModelMessage } from 'ai';
import type { ToolDefinition } from '../../harness/ports/tool.ts';
import { estimateRequestBreakdown } from './context-breakdown.ts';

test('请求分类包含实际工具模式并排除图片内容', async () => {
  const tool = {
    name: 'Read',
    description: '读取文件',
    inputSchema: z.object({ path: z.string() }),
    async execute() {
      throw new Error('not used');
    },
  } satisfies ToolDefinition;
  const input = {
    messages: [
      { role: 'user', content: [{ type: 'file', mediaType: 'image/png', data: 'x' }] },
    ] as ModelMessage[],
    tools: [tool],
    language: 'zh-CN' as const,
    system: '系统提示词',
    skills: '技能目录',
  };
  const first = await estimateRequestBreakdown(input);
  const second = await estimateRequestBreakdown({
    ...input,
    messages: [
      {
        role: 'user',
        content: [{ type: 'file', mediaType: 'image/png', data: 'x'.repeat(100000) }],
      },
    ] as ModelMessage[],
  });
  assert.deepEqual(first, second);
  assert.ok(first && first.messages > 0 && first.tools > 0 && first.system > 0 && first.skills > 0);
  const withoutTools = await estimateRequestBreakdown({ ...input, tools: [] });
  assert.equal(withoutTools?.tools, 0);
});
