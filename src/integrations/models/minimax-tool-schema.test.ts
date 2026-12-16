import assert from 'node:assert/strict';
import test from 'node:test';

import { withMinimaxToolSchemas } from './minimax-tool-schema.ts';

interface Captured {
  body: string;
}

function capture(): { calls: Captured[]; handler: typeof fetch } {
  const calls: Captured[] = [];
  const handler = async (_input: URL | RequestInfo, init?: RequestInit) => {
    calls.push({ body: String(init?.body ?? '') });
    return new Response('{}', { headers: { 'content-type': 'application/json' } });
  };
  return { calls, handler: handler as typeof fetch };
}

const union = {
  oneOf: [
    { type: 'object', properties: { action: { const: 'list' } }, required: ['action'] },
    {
      type: 'object',
      properties: { action: { const: 'get' }, id: { type: 'string' } },
      required: ['action', 'id'],
    },
  ],
};

test('Responses 工具参数顶层联合补 type:object，分支原样保留', async () => {
  const { calls, handler } = capture();
  const body = {
    model: 'DeepSeek-Flash',
    tools: [{ type: 'function', name: 'KnowledgeBase', parameters: union }],
  };
  await withMinimaxToolSchemas(handler)('https://example.test/v1/responses', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  const sent = JSON.parse(calls[0]!.body);
  assert.equal(sent.tools[0].parameters.type, 'object');
  assert.deepEqual(sent.tools[0].parameters.oneOf, union.oneOf);
  assert.equal(sent.model, 'DeepSeek-Flash');
});

test('Chat 与 Anthropic 的工具参数同样补 type:object', async () => {
  const { calls, handler } = capture();
  const wrapped = withMinimaxToolSchemas(handler);

  await wrapped('https://example.test/v1/chat/completions', {
    method: 'POST',
    body: JSON.stringify({
      tools: [{ type: 'function', function: { name: 'demo', parameters: union } }],
    }),
  });
  await wrapped('https://example.test/anthropic/v1/messages', {
    method: 'POST',
    body: JSON.stringify({ tools: [{ name: 'demo', input_schema: union }] }),
  });

  assert.equal(JSON.parse(calls[0]!.body).tools[0].function.parameters.type, 'object');
  assert.equal(JSON.parse(calls[1]!.body).tools[0].input_schema.type, 'object');
});

test('已有 type 的对象 schema、嵌套联合与非 JSON 请求体都不改写', async () => {
  const { calls, handler } = capture();
  const wrapped = withMinimaxToolSchemas(handler);
  const typed = { type: 'object', properties: { a: { oneOf: union.oneOf } }, required: ['a'] };

  await wrapped('https://example.test/v1/responses', {
    method: 'POST',
    body: JSON.stringify({ tools: [{ type: 'function', name: 'demo', parameters: typed }] }),
  });
  await wrapped('https://example.test/v1/responses', { method: 'POST', body: 'not-json' });
  await wrapped('https://example.test/v1/responses', {
    method: 'POST',
    body: JSON.stringify({
      tools: [{ type: 'function', name: 'demo', parameters: { type: 'object' } }],
    }),
  });

  assert.deepEqual(JSON.parse(calls[0]!.body).tools[0].parameters, typed);
  assert.equal(calls[1]!.body, 'not-json');
  assert.deepEqual(JSON.parse(calls[2]!.body).tools[0].parameters, { type: 'object' });
});
