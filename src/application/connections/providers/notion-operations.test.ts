import assert from 'node:assert/strict';
import test from 'node:test';
import {
  resolveNotionToolWrite,
  notionOperations,
  isNotionWriteTool,
} from './notion-operations.ts';
import { pluginToolName } from '../../../harness/ports/plugin-tool-name.ts';
const id = '11111111-1111-4111-8111-111111111111';
test('语义操作固定官方方法与目标，不能传额外路径或改变请求', () => {
  const input = { blockId: id, children: [{ paragraph: { rich_text: [] } }] };
  const result = resolveNotionToolWrite(
    pluginToolName('connectors.notion', 'append_blocks'),
    input,
  );
  assert.equal(result.method, 'PATCH');
  assert.equal(result.path, `/v1/blocks/${id}/children`);
  assert.throws(() =>
    resolveNotionToolWrite(pluginToolName('connectors.notion', 'append_blocks'), {
      ...input,
      method: 'POST',
    }),
  );
  assert.throws(() =>
    resolveNotionToolWrite(pluginToolName('fake.notion', 'append_blocks'), input),
  );
  assert.equal(isNotionWriteTool(pluginToolName('connectors.notion', 'search')), false);
});
test('管理操作不接受不适用的目标、请求体和异步写入', () => {
  const name = pluginToolName('connectors.notion', 'request_write');
  for (const [operation, [method, path]] of Object.entries(notionOperations)) {
    const result = resolveNotionToolWrite(name, {
      operation,
      ...(path.includes('{id}') ? { targetId: id } : {}),
      ...(method === 'DELETE' ? {} : { body: {} }),
    });
    assert.equal(result.method, method);
    assert.equal(result.path, path.replace('{id}', id));
  }
  for (const value of [
    { operation: 'delete_view', targetId: id, body: {} },
    { operation: 'create_view', targetId: id, body: {} },
    { operation: 'update_page', body: {} },
    { operation: 'update_markdown', targetId: id, body: { allow_async: true } },
  ])
    assert.throws(() => resolveNotionToolWrite(name, value));
});
