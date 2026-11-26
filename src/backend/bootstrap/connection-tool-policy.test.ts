import assert from 'node:assert/strict';
import test from 'node:test';
import { applyConnectionToolPolicy } from './connection-tool-policy.ts';
import { createPluginToolRegistry } from '../../plugins/backend/tool-registry.ts';
import { parsePluginManifest } from '../../shared/contracts/plugin-manifest.ts';
import { createModelTools } from '../../integrations/models/model-tools.ts';

function registerTools(
  pluginId: string,
  version: 10 | 12,
  tools: Array<{ id: string; access: 'read' | 'write' | 'local' }>,
) {
  const manifest = parsePluginManifest({
    id: pluginId,
    name: pluginId,
    version: '1.0.0',
    apiVersion: version,
    hostVersion: '>=0.1.0',
    entry: 'backend.mjs',
    ...(version === 10
      ? {
          connections: [
            pluginId === 'connectors.github'
              ? { provider: 'github', permissionSet: 'github-repository' }
              : pluginId === 'connectors.gmail'
                ? { provider: 'google', permissionSet: 'gmail-modify' }
                : pluginId === 'connectors.todoist'
                  ? { provider: 'todoist', permissionSet: 'todoist-read-write' }
                  : pluginId === 'connectors.dida365'
                    ? { provider: 'dida365', permissionSet: 'dida365-read-write' }
                    : pluginId === 'connectors.baidu-netdisk'
                      ? { provider: 'baidu-netdisk', permissionSet: 'baidu-netdisk-read-write' }
                      : { provider: 'notion', permissionSet: 'notion-read-write' },
          ],
        }
      : {}),
    tools: tools.map(({ id, access }) => ({
      id,
      access,
      name: id,
      description: id,
      modes: ['work'],
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    })),
  });
  const registry = createPluginToolRegistry();
  const facade = registry.facade(manifest, () => true);
  for (const tool of tools) facade.register(tool.id, async () => ({ ok: true }));
  return { registry, manifest, facade };
}

const context = { runId: 'run', sessionId: 'session', mode: 'work' as const };

for (const [pluginId, writeIds] of [
  [
    'connectors.notion',
    ['request_write', 'create_page', 'append_blocks', 'update_page', 'create_comment'],
  ],
  ['connectors.gmail', ['create_draft', 'send_message', 'change_message', 'trash_message']],
  ['connectors.github', ['write']],
  [
    'connectors.todoist',
    [
      'create_task',
      'update_task',
      'complete_task',
      'reopen_task',
      'delete_task',
      'create_project',
      'create_comment',
    ],
  ],
  [
    'connectors.dida365',
    [
      'create_task',
      'update_task',
      'complete_task',
      'delete_task',
      'create_project',
      'update_project',
      'delete_project',
    ],
  ],
  [
    'connectors.baidu-netdisk',
    ['create_folder', 'rename_file', 'move_files', 'copy_files', 'delete_files'],
  ],
] as const) {
  test(`${pluginId} 的实际注册工具由宿主识别写入，读取不查询写审计`, () => {
    const { registry } = registerTools(pluginId, 10, [
      ...writeIds.map((id) => ({ id, access: 'write' as const })),
      { id: 'read', access: 'read' },
    ]);
    const registered = registry.definitions(context);
    const projected = applyConnectionToolPolicy(registered);
    assert.deepEqual(
      projected.map((definition) => definition.requiresWriteOutcomeConfirmation),
      [...writeIds.map(() => true), false],
    );
    for (const [index, definition] of projected.entries()) {
      assert.equal(registered[index]!.requiresWriteOutcomeConfirmation, undefined);
      assert.notEqual(definition, registered[index]);
      assert.equal(definition.execute, registered[index]!.execute);
      assert.equal(definition.inputSchema, registered[index]!.inputSchema);
    }
    registry.remove(pluginId);
  });
}

test('接口12的三档审批声明不能替代连接写策略，宿主覆盖冒充标记且不泄露给模型', () => {
  const { registry } = registerTools('fixture.policy', 12, [
    { id: 'read', access: 'read' },
    { id: 'write', access: 'write' },
    { id: 'local', access: 'local' },
  ]);
  const registered = registry.definitions(context);
  for (const definition of registered) definition.requiresWriteOutcomeConfirmation = true;
  const projected = applyConnectionToolPolicy(registered);
  assert.deepEqual(
    projected.map((definition) => definition.requiresWriteOutcomeConfirmation),
    [false, false, false],
  );
  assert.deepEqual(
    projected.map((definition) => registry.requiresWriteApproval(definition.name)),
    [false, true, false],
  );
  for (const definition of Object.values(createModelTools(projected)))
    assert.equal(Object.hasOwn(definition, 'requiresWriteOutcomeConfirmation'), false);
  assert.ok(registered.every((definition) => definition.requiresWriteOutcomeConfirmation));
  registry.remove('fixture.policy');
});

test('已捕获策略与注册表后续变化隔离，插件停用仍取消在途执行', async () => {
  const pluginId = 'connectors.github';
  const { registry, manifest } = registerTools(pluginId, 10, [{ id: 'write', access: 'write' }]);
  const started = Promise.withResolvers<void>();
  const raw = registry.definitions(context);
  const captured = applyConnectionToolPolicy(raw);
  raw[0]!.requiresWriteOutcomeConfirmation = false;
  registry.remove(pluginId);
  assert.deepEqual(applyConnectionToolPolicy(registry.definitions(context)), []);
  assert.equal(captured[0]!.requiresWriteOutcomeConfirmation, true);
  const live = registry.facade(manifest, () => true);
  live.register('write', async (_input, scope) => {
    started.resolve();
    await new Promise<void>((resolve) =>
      scope.signal.addEventListener('abort', () => resolve(), { once: true }),
    );
    return { ok: true };
  });
  const executing = applyConnectionToolPolicy(registry.definitions(context))[0]!;
  const pending = executing.execute(
    {},
    {
      ...context,
      executionId: 'execution',
      workspaceRoot: '',
      signal: new AbortController().signal,
    },
  );
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  await started.promise;
  registry.remove(pluginId);
  await rejected;
  assert.equal(executing.requiresWriteOutcomeConfirmation, true);
});
