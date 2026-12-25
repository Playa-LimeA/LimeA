import { z } from 'zod';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { createPluginToolRegistry, pluginToolName } from './tool-registry.ts';
import { pluginManifestSchema } from '../../shared/contracts/plugin-manifest.ts';
import { loadMigrations, migrateDatabase } from '../../infrastructure/database/migrations.ts';
import { createRepositories } from '../../infrastructure/database/repositories.ts';
import { createRunController } from '../../harness/core/run-controller.ts';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import type { RunStore, RunRecord } from '../../harness/ports/run-store.ts';
import type { ToolStore } from '../../harness/ports/tool-store.ts';
import type { RunEvent } from '../../harness/ports/run-events.ts';
import { createPrivateModel } from '../../harness/core/private-model.ts';

const manifest = pluginManifestSchema.parse({
  id: 'fixture.game',
  name: 'Game',
  version: '1.0.0',
  apiVersion: 6,
  hostVersion: '>=0.1.0',
  entry: 'backend.mjs',
  tools: [
    {
      id: 'start',
      name: '陪玩',
      description: 'Start game',
      modes: ['chat'],
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
  ],
});
const context = { runId: 'run', sessionId: 'session', mode: 'chat' as const };
const runtimeContext = (run: RunRecord) => ({
  runId: run.runId,
  sessionId: run.sessionId,
  mode: run.conversationMode ?? ('work' as const),
});
const name = pluginToolName(manifest.id, 'start');

test('主会话工具要求本轮准入，目录、审批和缓存定义都检查会话与模式', async () => {
  const reg = createPluginToolRegistry();
  const facade = reg.facade(manifest, () => true);
  let calls = 0;
  facade.registerForUserRun!('start', async () => ++calls);
  assert.deepEqual(reg.definitions(context), []);
  assert.throws(() => reg.assertRunAccess(name, context));
  reg.admitUserRun(context);
  reg.assertRunAccess(name, context);
  const tool = reg.definitions(context)[0]!;
  const scope = {
    workspaceRoot: resolve('.'),
    ...context,
    conversationMode: 'chat' as const,
    executionId: 'one',
    signal: new AbortController().signal,
  };
  for (const wrong of [
    { ...context, runId: 'other' },
    { ...context, sessionId: 'other' },
    { ...context, mode: 'work' as const },
  ]) {
    assert.deepEqual(reg.definitions(wrong), []);
    assert.throws(() => reg.assertRunAccess(name, wrong));
    await assert.rejects(tool.execute({}, { ...scope, ...wrong, conversationMode: wrong.mode }));
  }
  await tool.execute({}, scope);
  const late = tool.execute({}, scope);
  await reg.finished(context);
  await assert.rejects(late);
  await assert.rejects(tool.execute({}, scope));
  reg.admitUserRun(context);
  reg.remove(manifest.id);
  await assert.rejects(tool.execute({}, scope));
  assert.equal(calls, 1);
});

test('混合交互重试只选择本轮开放的工具，不能强制调用排在前面的受限工具', async () => {
  const registry = createPluginToolRegistry();
  const tools = ['start', 'read'].map((id) => ({
    id,
    name: id,
    description: id,
    modes: ['chat'],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  }));
  const api = registry.facade(pluginManifestSchema.parse({ ...manifest, tools }), () => true);
  api.registerForUserRun!('start', async () => true);
  api.register('read', async () => true);
  let toolIds = ['start', 'read'];
  api.interaction({
    policy: async () => ({ revision: 'one', toolIds, required: true, instruction: '继续' }),
    finished: async () => {},
  });
  const read = pluginToolName(manifest.id, 'read');
  await registry.definitions(context)[0]!.execute(
    {},
    {
      ...context,
      workspaceRoot: resolve('.'),
      executionId: 'read',
      conversationMode: context.mode,
      signal: new AbortController().signal,
    },
  );
  assert.deepEqual((await registry.policy(context))?.toolNames, [read]);
  toolIds = ['start'];
  assert.deepEqual((await registry.policy(context))?.toolNames, []);
  registry.admitUserRun(context);
  toolIds = ['start', 'read'];
  assert.deepEqual((await registry.policy(context))?.toolNames, [name, read]);
  await registry.finished(context);
  assert.equal(await registry.policy(context), null);
  assert.deepEqual(
    registry.definitions(context).map((tool) => tool.name),
    [read],
  );
});

test('小镇工具只接受宿主绑定的本轮住客与入住所代次', async () => {
  const originalActor = { characterId: 'role-a', residentGeneration: 4 };
  let actor: typeof originalActor | null = originalActor;
  const registry = createPluginToolRegistry(undefined, async () => actor);
  const permissions = ['character:town-state', 'character:town-residents'];
  const town = pluginManifestSchema.parse({ ...manifest, id: 'chat.town', permissions });
  const other = pluginManifestSchema.parse({ ...manifest, id: 'other.town', permissions });
  registry
    .facade(town, () => true)
    .register('start', async (_input, execution) => ({
      characterId: execution.characterId ?? null,
      residentGeneration: execution.residentGeneration ?? null,
      executionId: execution.executionId,
    }));
  registry
    .facade(other, () => true)
    .register('start', async (_input, execution) => ({
      characterId: execution.characterId ?? null,
      residentGeneration: execution.residentGeneration ?? null,
    }));
  const townName = pluginToolName(town.id, 'start');
  assert.deepEqual(
    registry.definitions(context).map((tool) => tool.name),
    [pluginToolName(other.id, 'start')],
  );
  const tools = registry.definitions(context, originalActor);
  const tool = tools.find((definition) => definition.name === townName)!;
  const scope = {
    workspaceRoot: resolve('.'),
    ...context,
    conversationMode: 'chat' as const,
    executionId: 'execution',
    signal: new AbortController().signal,
  };
  await assert.rejects(tool.execute({ characterId: 'forged' }, scope), /plugin-tool-invalid-input/);
  assert.deepEqual(await tool.execute({}, scope), {
    type: 'plugin',
    pluginId: 'chat.town',
    toolId: 'start',
    title: '陪玩',
    data: { ...originalActor, executionId: 'execution' },
  });
  const unrelated = await tools
    .find((definition) => definition.name !== townName)!
    .execute({}, scope);
  assert.equal(unrelated.type, 'plugin');
  assert.deepEqual(unrelated.data, { characterId: null, residentGeneration: null });
  await assert.rejects(
    tool.execute({}, { ...scope, runId: 'other-run' }),
    /plugin-tool-unavailable/,
  );
  actor = null;
  await assert.rejects(tool.execute({}, scope), /plugin-tool-unavailable/);
  actor = { ...originalActor, residentGeneration: 5 };
  await assert.rejects(tool.execute({}, scope), /plugin-tool-unavailable/);
});

test('插件写入声明交给宿主审批，插件停用撤销运行定义', () => {
  const registry = createPluginToolRegistry();
  assert.ok('tools' in manifest);
  const declared = pluginManifestSchema.parse({
    ...manifest,
    tools: [{ ...manifest.tools[0], access: 'write' }],
  });
  registry.facade(declared, () => true).register('start', async () => ({ ok: true }));
  assert.equal(registry.requiresWriteApproval(name), true);
  assert.doesNotThrow(() => registry.validateInput(name, {}));
  assert.throws(
    () => registry.validateInput(name, { unexpected: true }),
    /plugin-tool-invalid-input/,
  );
  assert.throws(() => registry.validateInput(name, null), /plugin-tool-invalid-input/);
  registry.remove(declared.id);
  assert.throws(() => registry.validateInput(name, {}), /plugin-tool-unavailable/);
  assert.equal(registry.requiresWriteApproval(name), false);
  assert.deepEqual(registry.definitions(context), []);
});

test('接口10连接句柄绑定真实工具执行，收尾和插件停用立即撤销，旧接口不获得连接', async () => {
  const contexts: { signal: AbortSignal; runId: string; sessionId: string; executionId: string }[] =
    [];
  const registry = createPluginToolRegistry((_record, scope) => {
    contexts.push(scope);
    const read = async () => {
      scope.signal.throwIfAborted();
      return { status: 200, headers: {}, body: '{}' };
    };
    return { request: read };
  });
  const current = pluginManifestSchema.parse({
    ...manifest,
    apiVersion: 10,
    connections: [{ provider: 'notion', permissionSet: 'notion-read' }],
  });
  const record = {
    manifest: current,
    directory: '.',
    digest: 'a'.repeat(64),
    installationId: '11111111-1111-4111-8111-111111111111',
    enabled: true,
    pendingUpdate: false,
  };
  let retained: import('@limea/plugin-api').PluginConnections | undefined;
  registry
    .facade(current, () => true, record)
    .register('start', async (_input, context) => {
      retained = context.connections;
      assert.ok(retained);
      await retained.request({
        provider: 'notion',
        url: 'https://api.notion.com/v1/search',
        method: 'POST',
      });
      return null;
    });
  const scope = {
    runId: 'real-run',
    sessionId: 'real-session',
    executionId: 'real-execution',
    conversationMode: 'chat' as const,
    signal: new AbortController().signal,
    workspaceRoot: resolve('.'),
  };
  await registry.definitions(context)[0]!.execute({}, scope);
  assert.equal(contexts[0]!.runId, scope.runId);
  assert.equal(contexts[0]!.executionId, scope.executionId);
  await assert.rejects(
    retained!.request({
      provider: 'notion',
      url: 'https://api.notion.com/v1/search',
      method: 'POST',
    }),
  );
  registry.remove(current.id);
  assert.equal(contexts[0]!.signal.aborted, true);
  registry
    .facade(manifest, () => true, { ...record, manifest })
    .register('start', async (_input, context) => {
      assert.equal(context.connections, undefined);
      return null;
    });
  await registry.definitions(context)[0]!.execute({}, scope);
  assert.equal(contexts.length, 1);
});

for (const apiVersion of [8, 11, 12, 13, 14, 15, 16]) {
  test(`接口${apiVersion}私有模型能力只存在于本次工具执行，公开结果不带私有响应`, async () => {
    const registry = createPluginToolRegistry();
    const current = pluginManifestSchema.parse({
      ...manifest,
      apiVersion,
      // 接口 12 起工具必须声明写入级别，其余版本保持原样。
      ...(apiVersion >= 12 && 'tools' in manifest
        ? { tools: manifest.tools.map((tool) => ({ ...tool, access: 'local' as const })) }
        : {}),
    });
    let retained: import('@limea/plugin-api').PluginPrivateModel | undefined;
    const request = {
      inheritCharacter: false,
      prompt: 'private-word',
      outputSchema: {
        type: 'object',
        properties: { secret: { type: 'string' } },
        required: ['secret'],
        additionalProperties: false,
      },
    };
    registry
      .facade(current, () => true)
      .register('start', async (_input, context) => {
        retained = context.privateModel;
        assert.ok(retained);
        assert.deepEqual((await retained.request(request)).value, { secret: 'word-secret' });
        return { status: 'finished' };
      });
    const signal = new AbortController().signal;
    const privateModel = createPrivateModel(
      {
        async *stream() {
          yield { type: 'text-delta', delta: '{"secret":"word-secret"}' };
          yield { type: 'finish' };
        },
      },
      signal,
    );
    const result = await registry.definitions(context)[0]!.execute(
      {},
      {
        ...context,
        conversationMode: 'chat',
        executionId: 'execution',
        workspaceRoot: resolve('.'),
        signal,
        privateModel,
      },
    );
    assert.doesNotMatch(JSON.stringify(result), /word-secret|private-word/);
    await assert.rejects(retained!.request(request));
  });
}

test('插件工具声明、命名空间、输入校验、模式隔离和停用撤销', async () => {
  const registry = createPluginToolRegistry();
  let alive = true;
  const api = registry.facade(manifest, () => alive);
  api.register('start', async () => ({ ok: true }));
  assert.throws(() => api.register('undeclared', async () => null));
  assert.throws(() => api.register('start', async () => null));
  assert.notEqual(name, pluginToolName('other.game', 'start'));
  assert.equal(registry.definitions({ ...context, mode: 'work' }).length, 0);
  assert.equal(registry.definitions({ ...context, mode: 'learn' }).length, 0);
  const tool = registry.definitions(context)[0]!;
  const scope = {
    workspaceRoot: resolve('.'),
    sessionId: 'session',
    runId: 'run',
    executionId: 'execution',
    conversationMode: 'chat' as const,
    signal: new AbortController().signal,
  };
  await assert.rejects(tool.execute({ extra: 1 }, scope), /plugin-tool-invalid-input/);
  assert.deepEqual((await tool.execute({}, scope)).type, 'plugin');
  await assert.rejects(
    tool.execute({}, { ...scope, conversationMode: 'work' }),
    /plugin-tool-unavailable/,
  );
  alive = false;
  registry.remove(manifest.id);
  assert.equal(registry.definitions(context).length, 0);
  await assert.rejects(tool.execute({}, scope), /plugin-tool-unavailable/);
});

test('绑定面板的工具跟随面板可用性，miniApp 面板无入口时任何模式都不暴露', () => {
  assert.ok('tools' in manifest);
  const bound = pluginManifestSchema.parse({
    ...manifest,
    panels: [
      {
        id: 'fixture.game.app',
        name: 'App',
        entry: 'panel.mjs',
        placement: 'miniApp',
        modes: ['work', 'chat', 'learn'],
      },
    ],
    tools: [
      { ...manifest.tools[0], modes: ['work', 'chat', 'learn'], panelId: 'fixture.game.app' },
    ],
  });
  assert.ok('tools' in bound);
  const registry = createPluginToolRegistry();
  // 注册本身不报错：插件显示为已启用，只是工具不会进入任何模式的工具面。
  assert.doesNotThrow(() =>
    registry.facade(bound, () => true).register('start', async () => ({ ok: true })),
  );
  for (const mode of ['work', 'chat', 'learn'] as const)
    assert.deepEqual(registry.definitions({ ...context, mode }), [], mode);
  // 正向对照：miniGame 面板绑定的工具只在 Chat 可见，说明这里是被模式交集过滤，而非注册丢失。
  const gameBound = pluginManifestSchema.parse({
    ...manifest,
    panels: [
      {
        id: 'fixture.game.play',
        name: 'Play',
        entry: 'panel.mjs',
        placement: 'miniGame',
        modes: ['chat'],
      },
    ],
    tools: [{ ...manifest.tools[0], panelId: 'fixture.game.play' }],
  });
  const gameRegistry = createPluginToolRegistry();
  assert.deepEqual(registry.registeredModes(name), []);
  gameRegistry.facade(gameBound, () => true).register('start', async () => ({ ok: true }));
  assert.deepEqual(gameRegistry.registeredModes(name), ['chat']);
  assert.equal(gameRegistry.definitions({ ...context, mode: 'chat' }).length, 1);
  assert.equal(gameRegistry.definitions({ ...context, mode: 'work' }).length, 0);
});

async function database() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  await migrateDatabase(
    db,
    loadMigrations(resolve('src/infrastructure/database/migrations')),
    () => {},
    async () => {},
  );
  const repository = createRepositories(db);
  repository.createSession({ sessionId: 'session', title: 'Game', conversationMode: 'chat' });
  const store = new Proxy(repository, {
    get(target, key) {
      const value = Reflect.get(target, key);
      return typeof value === 'function'
        ? async (...args: unknown[]) => Reflect.apply(value, target, args)
        : value;
    },
  }) as unknown as RunStore & ToolStore;
  return { db, repository, store };
}

test('停用取消在途工具但保留运行归属，收尾后其他插件才能接管', async () => {
  const registry = createPluginToolRegistry();
  const entered = Promise.withResolvers<void>();
  const first = registry.facade(manifest, () => true);
  first.register('start', async (_input, call) => {
    entered.resolve();
    return new Promise((_, reject) => {
      call.signal.addEventListener('abort', () => reject(new Error('fixture-cancelled')), {
        once: true,
      });
    });
  });
  first.interaction({ policy: async () => null, finished: async () => {} });
  const other = pluginManifestSchema.parse({ ...manifest, id: 'fixture.other' });
  const second = registry.facade(other, () => true);
  second.register('start', async () => ({ ok: true }));
  const tools = registry.definitions(context);
  const one = tools.find((tool) => tool.name === name)!;
  const two = tools.find((tool) => tool.name === pluginToolName(other.id, 'start'))!;
  const scope = {
    ...context,
    workspaceRoot: resolve('.'),
    executionId: 'execution',
    conversationMode: 'chat' as const,
    signal: new AbortController().signal,
  };
  const running = one.execute({}, scope);
  const cancelled = assert.rejects(running, /fixture-cancelled/);
  await entered.promise;
  registry.remove(manifest.id);
  await cancelled;
  assert.equal(
    registry.definitions(context).some((tool) => tool.name === name),
    false,
  );
  await assert.rejects(registry.policy(context), /plugin-tool-unavailable/);
  await assert.rejects(two.execute({}, scope), /plugin-interaction-busy/);
  await registry.finished(context);
  assert.equal((await two.execute({}, scope)).type, 'plugin');
});

test(
  '漏调用补一次指定工具，等待玩家期间不请求模型，结果后收尾持久保存',
  { timeout: 10000 },
  async () => {
    const { db, repository, store } = await database();
    const registry = createPluginToolRegistry();
    const api = registry.facade(manifest, () => true);
    const entered = Promise.withResolvers<void>(),
      player = Promise.withResolvers<void>(),
      terminal = Promise.withResolvers<RunEvent>();
    let ended = false,
      requests = 0;
    api.register('start', async () => {
      entered.resolve();
      await player.promise;
      ended = true;
      return { ended: true, reason: 'user-ended' };
    });
    api.interaction({
      policy: async () =>
        ended
          ? {
              revision: 'ended',
              toolIds: [],
              required: false,
              instruction: '用户手动结束，请告别。',
            }
          : null,
      finished: async () => {},
    });
    const model: ModelDriver = {
      toolsSupported: true,
      async *stream(input) {
        requests++;
        if (requests === 2) {
          assert.deepEqual(input.toolChoice, { type: 'tool', toolName: name });
          yield { type: 'tool-call', id: 'call', name, input: {} };
          yield { type: 'finish', toolCalls: true };
        } else {
          if (requests === 3) {
            assert.ok(ended);
            assert.equal(input.tools?.length ?? 0, 0);
            assert.ok(input.interactionInstructions?.includes('用户手动结束'));
          }
          yield { type: 'text-delta', delta: requests === 1 ? '来玩吧' : '下次再玩' };
          yield { type: 'finish' };
        }
      },
    };
    const controller = createRunController({
      store,
      emit: (e) => {
        if (e.type === 'run-finished') terminal.resolve(e);
      },
      tools: {
        definitions: [],
        store,
        dynamicDefinitions: (r) => registry.definitions(runtimeContext(r)),
        interactionPolicy: (r) => registry.policy(runtimeContext(r)),
        finished: (r) => registry.finished(runtimeContext(r)),
      },
    });
    try {
      const run = await controller.start({
        sessionId: 'session',
        requestKey: 'start',
        conversationMode: 'chat',
        requiredTool: name,
        content: '一起玩',
        modelRef: 'fixture',
        model,
        workspaceRoot: resolve('.'),
        loadHistory: async () => [],
      });
      await Promise.race([
        entered.promise,
        terminal.promise.then(() => {
          throw new Error('ended-before-tool');
        }),
      ]);
      await tick();
      assert.equal(requests, 2);
      assert.equal(repository.getRun(run.runId)?.status, 'running');
      player.resolve();
      const final = await terminal.promise;
      assert.equal(final.type === 'run-finished' && final.status, 'completed');
      assert.equal(requests, 3);
      const output = repository.getMessage(run.outputMessageId)!;
      const part = output.parts.find((p) => p.kind === 'tool')!;
      assert.equal(part.tool?.status, 'succeeded');
      assert.equal(part.tool?.result?.type, 'plugin');
      assert.equal(part.tool?.name, name);
    } finally {
      player.resolve();
      await controller.dispose();
      db.close();
    }
  },
);

test('连续两次漏调用停止空转，工作模式不能借入口启用聊天工具', { timeout: 10000 }, async () => {
  for (const mode of ['chat', 'work'] as const) {
    const { db, repository, store } = await database();
    if (mode === 'work') repository.createSession({ sessionId: 'work', title: 'Work' });
    const registry = createPluginToolRegistry();
    registry
      .facade(manifest, () => true)
      .register('start', async () => {
        throw new Error('must-not-execute');
      });
    let requests = 0;
    const terminal = Promise.withResolvers<RunEvent>();
    const model: ModelDriver = {
      toolsSupported: true,
      async *stream() {
        requests++;
        yield { type: 'text-delta', delta: '没有调用工具' };
        yield { type: 'finish' };
      },
    };
    const controller = createRunController({
      store,
      emit: (e) => {
        if (e.type === 'run-finished') terminal.resolve(e);
      },
      tools: {
        definitions: [],
        store,
        dynamicDefinitions: (r) => registry.definitions(runtimeContext(r)),
      },
    });
    try {
      await controller.start({
        sessionId: mode === 'work' ? 'work' : 'session',
        requestKey: mode,
        conversationMode: mode,
        requiredTool: name,
        content: 'play',
        modelRef: 'fixture',
        model,
        workspaceRoot: resolve('.'),
        loadHistory: async () => [],
      });
      const final = await terminal.promise;
      assert.equal(final.type === 'run-finished' && final.errorCode, 'plugin-tool-required');
      assert.equal(requests, mode === 'chat' ? 2 : 0);
    } finally {
      await controller.dispose();
      db.close();
    }
  }
});

for (const actions of [
  ['invalid', 'failed', 'correct'],
  ['missing', 'invalid', 'missing', 'failed', 'correct'],
] as const) {
  test(
    `工具失败继续反馈并纠正，漏调用单独计数：${actions.join(' → ')}`,
    { timeout: 10000 },
    async () => {
      const { db, repository, store } = await database();
      const registry = createPluginToolRegistry();
      const api = registry.facade(manifest, () => true);
      const terminal = Promise.withResolvers<RunEvent>();
      let started = false,
        ended = false,
        requests = 0;
      let currentAction: string;
      const executionIds = new Set<string>();
      api.register('start', async (_input, context) => {
        assert.ok(
          !executionIds.has(context.executionId),
          'each corrected call has its own execution',
        );
        executionIds.add(context.executionId);
        if (currentAction === 'failed') throw new Error('fixture-execution-failed');
        if (!started) started = true;
        else ended = true;
        return { ended };
      });
      api.interaction({
        policy: async () =>
          !started
            ? null
            : {
                revision: ended ? 'ended' : 'same-board',
                required: !ended,
                toolIds: ended ? [] : ['start'],
                instruction: ended ? '游戏已结束，请告别。' : '请完成本回合动作。',
              },
        finished: async () => {},
      });
      const model: ModelDriver = {
        toolsSupported: true,
        async *stream(input) {
          requests++;
          assert.ok(
            requests <= actions.length + 2,
            'stop after the corrected action and final reply',
          );
          const previous = actions[requests - 3];
          if (previous === 'invalid' || previous === 'failed') {
            const last = input.messages.at(-1)!;
            assert.equal(last.role, 'tool');
            assert.ok(
              JSON.stringify(last.content).includes(
                previous === 'invalid' ? 'plugin-invalid-input' : 'plugin-io-failed',
              ),
              'the next request must receive the persisted failure',
            );
          }
          if (previous === 'missing')
            assert.deepEqual(input.toolChoice, { type: 'tool', toolName: name });
          else assert.equal(input.toolChoice, undefined);
          currentAction = requests === 1 ? 'start' : (actions[requests - 2] ?? 'finish');
          if (currentAction === 'missing' || currentAction === 'finish') {
            if (currentAction === 'finish') assert.ok(ended);
            yield {
              type: 'text-delta',
              delta: currentAction === 'missing' ? '我想想' : '下次再玩',
            };
            yield { type: 'finish' };
          } else {
            yield {
              type: 'tool-call',
              id: `call-${requests}`,
              name,
              input: currentAction === 'invalid' ? { extra: true } : {},
              invalid: currentAction === 'invalid',
            };
            yield { type: 'finish', toolCalls: true };
          }
        },
      };
      const controller = createRunController({
        store,
        emit: (event) => {
          if (event.type === 'run-finished') terminal.resolve(event);
        },
        tools: {
          definitions: [],
          store,
          dynamicDefinitions: (run) => registry.definitions(runtimeContext(run)),
          interactionPolicy: (run) => registry.policy(runtimeContext(run)),
          finished: (run) => registry.finished(runtimeContext(run)),
        },
      });
      try {
        const run = await controller.start({
          sessionId: 'session',
          requestKey: 'retry-failed-call',
          conversationMode: 'chat',
          requiredTool: name,
          content: 'play',
          modelRef: 'fixture',
          model,
          workspaceRoot: resolve('.'),
          loadHistory: async () => [],
        });
        const final = await terminal.promise;
        assert.equal(final.type === 'run-finished' && final.status, 'completed');
        assert.equal(requests, actions.length + 2);
        const parts = repository
          .getMessage(run.outputMessageId)!
          .parts.filter((p) => p.kind === 'tool');
        assert.deepEqual(
          parts.map((p) => p.tool?.status),
          ['succeeded', 'failed', 'failed', 'succeeded'],
        );
        assert.deepEqual(
          parts.filter((p) => p.tool?.status === 'failed').map((p) => p.tool?.errorCode),
          ['plugin-invalid-input', 'plugin-io-failed'],
        );
        assert.equal(executionIds.size, 3, 'invalid parameters do not execute the handler');
      } finally {
        await controller.dispose();
        db.close();
      }
    },
  );
}

test('工具父表升级保留未知级联子表，失败迁移回滚且恢复外键约束', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  const migrations = loadMigrations(resolve('src/infrastructure/database/migrations'));
  try {
    await migrateDatabase(
      db,
      migrations.slice(0, -1),
      () => {},
      async () => {},
    );
    const repository = createRepositories(db);
    repository.createSession({ sessionId: 's', title: 's' });
    repository.beginRun({
      sessionId: 's',
      runId: 'r',
      requestKey: 'k',
      inputMessageId: 'i',
      outputMessageId: 'o',
      content: 'test',
    });
    repository.beginModelStep({ runId: 'r', stepId: 'step', ordinal: 0 });
    db.exec(`INSERT INTO tool_executions(execution_id,run_id,step_id,call_id,message_id,part_id,ordinal,name,status,created_at,finished_at) VALUES ('e','r','step','call','o','part',0,'Ask','failed',1,2);
    CREATE TABLE feature_child(execution_id TEXT REFERENCES tool_executions(execution_id) ON DELETE CASCADE,payload TEXT);
    INSERT INTO feature_child VALUES ('e','keep');`);
    await migrateDatabase(
      db,
      migrations,
      () => {},
      async () => {},
    );
    assert.equal(db.prepare('SELECT payload FROM feature_child').get()?.payload, 'keep');
    assert.equal(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys, 1);
    assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined);
    await assert.rejects(
      migrateDatabase(
        db,
        [
          ...migrations,
          {
            id: '0042_bad',
            checksum: 'f'.repeat(64),
            sql: "INSERT INTO feature_child VALUES ('missing','bad');",
          },
        ],
        () => {},
        async () => {},
      ),
    );
    assert.equal(db.prepare('SELECT count(*) AS n FROM feature_child').get()?.n, 1);
    assert.equal(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys, 1);
  } finally {
    db.close();
  }
});

test('AI 主动开始交互后同条回复夹带的工具不执行', { timeout: 10000 }, async () => {
  const { db, repository, store } = await database();
  const registry = createPluginToolRegistry(),
    api = registry.facade(manifest, () => true);
  let started = false,
    unwanted = 0,
    requests = 0;
  api.register('start', async () => {
    started = true;
    return { ended: true };
  });
  api.interaction({
    policy: async () =>
      started ? { revision: 'ended', toolIds: [], required: false, instruction: '结束。' } : null,
    finished: async () => {},
  });
  const terminal = Promise.withResolvers<RunEvent>();
  const model: ModelDriver = {
    toolsSupported: true,
    async *stream() {
      requests++;
      if (requests === 1) {
        yield { type: 'tool-call', id: 'start', name, input: {} };
        yield {
          type: 'tool-call',
          id: 'extra',
          name: 'Read',
          input: { file_path: 'unwanted.txt' },
        };
        yield { type: 'finish', toolCalls: true };
      } else {
        yield { type: 'text-delta', delta: '结束。' };
        yield { type: 'finish' };
      }
    },
  };
  const controller = createRunController({
    store,
    emit: (event) => {
      if (event.type === 'run-finished') terminal.resolve(event);
    },
    tools: {
      store,
      definitions: [
        {
          name: 'Read',
          description: 'Read',
          inputSchema: z.object({ file_path: z.string() }),
          execute: async () => {
            unwanted++;
            throw new Error('must-not-run');
          },
        },
      ],
      dynamicDefinitions: (run) => registry.definitions(runtimeContext(run)),
      interactionPolicy: (run) => registry.policy(runtimeContext(run)),
    },
  });
  try {
    const run = await controller.start({
      sessionId: 'session',
      conversationMode: 'chat',
      requestKey: 'auto',
      content: '玩游戏',
      modelRef: 'fixture',
      model,
      workspaceRoot: resolve('.'),
      loadHistory: async () => [],
    });
    const final = await terminal.promise;
    assert.equal(final.type === 'run-finished' && final.status, 'completed');
    assert.equal(unwanted, 0);
    assert.equal(requests, 2);
    const tools = repository
      .getMessage(run.outputMessageId)!
      .parts.filter((part) => part.kind === 'tool');
    assert.deepEqual(
      tools.map((part) => part.tool?.status),
      ['succeeded', 'failed'],
    );
  } finally {
    await controller.dispose();
    db.close();
  }
});

test('pluginIdOf 返回已注册工具所属插件并在卸载后清除', () => {
  const registry = createPluginToolRegistry();
  const manifest = pluginManifestSchema.parse({
    id: 'connectors.notion',
    name: 'Notion',
    version: '1.0.0',
    apiVersion: 10,
    hostVersion: '>=0.1.0',
    entry: 'backend.mjs',
    connections: [{ provider: 'notion', permissionSet: 'notion-read' }],
    tools: [
      {
        id: 'search',
        name: '搜索',
        description: 'Search',
        modes: ['work', 'chat'],
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      },
    ],
  });
  const facade = registry.facade(manifest, () => true);
  facade.register('search', async () => ({ ok: true }));
  const name = pluginToolName('connectors.notion', 'search');
  assert.equal(registry.pluginIdOf(name), 'connectors.notion');
  registry.remove('connectors.notion');
  assert.equal(registry.pluginIdOf(name), undefined);
});

test('版本 19 声明 modes 含 group 的工具仅对部门群会话投影，执行时传入 group 模式', async () => {
  const seenModes: string[] = [];
  const registry = createPluginToolRegistry();
  const manifest = pluginManifestSchema.parse({
    id: 'example.group.helper',
    name: '群助手',
    version: '1.0.0',
    apiVersion: 19,
    hostVersion: '>=0.1.0',
    entry: 'backend.mjs',
    tools: [
      {
        id: 'group_ping',
        name: '群内查询',
        description: 'Group ping',
        access: 'read',
        modes: ['group'],
        groupNote: '仅在群聊中读取公开状态。',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      },
    ],
  });
  const facade = registry.facade(manifest, () => true);
  facade.register('group_ping', async (_input, context) => {
    seenModes.push(context.mode);
    return { ok: true };
  });

  // 普通会话不会看到仅声明 group 的工具，非部门群会话传 mode: 'group' 也不会暴露
  assert.equal(
    registry.definitions({ runId: 'r1', sessionId: 'normal-session', mode: 'chat' }).length,
    0,
  );
  assert.equal(
    registry.definitions({ runId: 'r1', sessionId: 'normal-session', mode: 'group' }).length,
    0,
  );

  const defs = registry.definitions({
    runId: 'r2',
    sessionId: 'team-group:reply-1',
    mode: 'group',
  });
  assert.equal(defs.length, 1);
  await defs[0]!.execute(
    {},
    {
      workspaceRoot: '',
      runId: 'r2',
      sessionId: 'team-group:reply-1',
      executionId: 'exec-1',
      conversationMode: 'chat',
      signal: new AbortController().signal,
    },
  );
  assert.deepEqual(seenModes, ['group']);

  // apiVersion < 19 声明 modes: ['group'] 和 registerForUserRun 均不会进入 group 模式
  const legacyManifest = pluginManifestSchema.parse({
    id: 'example.legacy.group',
    name: '旧插件',
    version: '1.0.0',
    apiVersion: 10,
    hostVersion: '>=0.1.0',
    entry: 'backend.mjs',
    tools: [
      {
        id: 'old_tool',
        name: '旧工具',
        description: 'Old',
        modes: ['group'],
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      },
    ],
  });
  registry.facade(legacyManifest, () => true).register('old_tool', async () => ({ ok: true }));
  assert.deepEqual(
    registry.registeredModes(pluginToolName('example.legacy.group', 'old_tool')),
    [],
  );

  const userOnlyManifest = pluginManifestSchema.parse({
    id: 'example.user.only',
    name: '用户主会话工具',
    version: '1.0.0',
    apiVersion: 19,
    hostVersion: '>=0.1.0',
    entry: 'backend.mjs',
    tools: [
      {
        id: 'user_only_tool',
        name: '仅主会话',
        description: 'User only',
        access: 'read',
        modes: ['chat', 'group'],
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      },
    ],
  });
  registry.facade(userOnlyManifest, () => true).registerForUserRun!('user_only_tool', async () => ({
    ok: true,
  }));
  assert.deepEqual(
    registry.registeredModes(pluginToolName('example.user.only', 'user_only_tool')),
    ['chat'],
  );
});
