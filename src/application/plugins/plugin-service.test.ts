import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createPluginService } from './plugin-service.ts';
import { createSearchService } from '../search/search-service.ts';
import { createAbilityPluginHost, importPlugin } from '../../plugins/backend/plugin-host.ts';
import { DEFAULT_SEARCH_STATE } from '../../shared/contracts/web-search.ts';
import { createSearchHttp } from '../../infrastructure/web/search-http.ts';
import type { PluginState } from '../../shared/contracts/plugin-management.ts';
import { pluginToolName } from '../../plugins/backend/tool-registry.ts';
import type { ConnectionGrantIdentity, PluginTeamDirectGrant } from '../ports/plugin-store.ts';

test('独立窗口只向本次启用的插件派发，保存成功后撤销，更新或卸载不能复用旧命令', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-window-'));
  const directory = join(root, 'source');
  const pluginId = 'player.test',
    windowId = pluginId + '.main';
  const host = createAbilityPluginHost(undefined, undefined, { dataRoot: root });
  let state: PluginState = { revision: 0, plugins: [] },
    fail = false;
  const changes: unknown[] = [];
  const service = createPluginService({
    host,
    dataDirectory: root,
    onWindowInvalidation: (c) => changes.push(c),
    store: {
      getPluginState: async () => structuredClone(state),
      savePluginState: async (input) => {
        if (fail) throw new Error('conflict');
        state = structuredClone(input.state);
        return state;
      },
    },
  });
  t.after(async () => {
    await service.dispose();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  await mkdir(directory);
  const manifest = {
    id: pluginId,
    name: 'Player',
    apiVersion: 18,
    entry: 'backend.mjs',
    hostVersion: '>=0.1.0',
    windows: [
      { id: windowId, title: 'Player', entry: 'player.mjs' },
      { id: pluginId + '.other', title: 'Other', entry: 'player.mjs' },
    ],
  };
  const save = (version: string) =>
    writeFile(join(directory, 'limea.plugin.json'), JSON.stringify({ ...manifest, version }));
  await save('1.0.0');
  await writeFile(
    join(directory, 'backend.mjs'),
    `export function apply(ctx){
      const w=ctx.windowHost;
      ctx.commands.register('ping',()=>23);
      w.registerCommand('player.test.main','private',()=>w.installationKey);
      w.registerCommand('player.test.main','revoked',()=>new Promise(resolve=>w.signal.addEventListener('abort',()=>resolve(true))));
      for(const invalid of [()=>w.registerCommand('other.main','bad',()=>0),()=>ctx.commands.register('private',()=>0),()=>w.registerCommand('player.test.main','ping',()=>0)]) {
        try {invalid()} catch {continue}
        throw Error('invalid registration succeeded');
      }
    }`,
  );
  await service.initialize();
  await assert.rejects(service.import(directory), /windows.0.entry/);
  await writeFile(join(directory, 'player.mjs'), 'export function mount(){}');
  const disabled = (await service.import(directory)).plugins[0]!;
  assert.deepEqual(disabled.windows, {
    items: [
      { id: windowId, title: 'Player' },
      { id: pluginId + '.other', title: 'Other' },
    ],
  });
  const enable = async () =>
    (await service.enable(pluginId, true)).plugins[0]!.windows!.activationId!;
  const target = { pluginId, windowId, activationId: await enable() };
  const input = { pluginId, method: 'ping' };
  const binding = service.resolveWindow(target)!;
  assert.equal(binding.descriptor.width, 960);
  assert.equal(service.resolveWindow({ ...target, windowId: 'other.main' }), null);
  assert.equal(await service.windowCommand(target, input), 23);
  const secret = { pluginId, method: 'private', payload: { windowId } };
  await assert.rejects(service.command(secret));
  await assert.rejects(service.windowCommand({ ...target, windowId: pluginId + '.other' }, secret));
  const key = await service.windowCommand(target, secret);
  assert.match(String(key), /^[a-f0-9]{64}$/);
  const disabledSignal = host.invokeCommand(pluginId, 'revoked', undefined, windowId);
  await assert.rejects(service.windowCommand(target, { ...input, pluginId: 'other' }));
  fail = true;
  await assert.rejects(service.enable(pluginId, false));
  fail = false;
  await service.setViewMode('grid');
  assert.equal(changes.length, 0);
  assert.ok(service.resolveWindow(target));
  assert.equal(await service.windowCommand(target, secret), key);
  await service.enable(pluginId, false);
  assert.equal(await disabledSignal, true);
  assert.deepEqual(changes, [{ type: 'revoke', activationId: target.activationId }]);
  const next = { ...target, activationId: await enable() };
  await assert.rejects(service.windowCommand(target, input));
  assert.ok(service.resolveWindow(next));
  assert.equal(await service.windowCommand(next, secret), key);
  const updateSignal = host.invokeCommand(pluginId, 'revoked', undefined, windowId);
  await save('2.0.0');
  assert.equal((await service.import(directory, pluginId)).plugins[0]?.status, 'pending-restart');
  assert.equal(service.resolveWindow(next), null);
  assert.equal(await updateSignal, true);
  await assert.rejects(host.invokeCommand(pluginId, 'private', undefined, windowId));
  assert.deepEqual(changes.at(-1), { type: 'revoke', activationId: next.activationId });
  await service.remove(pluginId);
  assert.deepEqual(changes.at(-1), { type: 'remove', installationId: binding.installationId });
});
test('memory suppression conflicts reject before persistence and disabling revokes contributions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-memory-plugin-'));
  let state: PluginState = { revision: 0, plugins: [] };
  const host = createAbilityPluginHost(undefined, undefined, { dataRoot: root });
  const service = createPluginService({
    host,
    dataDirectory: join(root, 'managed'),
    store: {
      getPluginState: async () => structuredClone(state),
      savePluginState: async (input) => {
        state = structuredClone(input.state);
        return structuredClone(state);
      },
    },
  });
  try {
    await service.initialize();
    for (const id of ['first', 'second']) {
      const directory = join(root, id);
      await mkdir(directory);
      await writeFile(
        join(directory, 'limea.plugin.json'),
        JSON.stringify({
          id: `fixture.${id}`,
          name: id,
          version: '1.0.0',
          apiVersion: 14,
          hostVersion: '>=0.1.0',
          entry: 'backend.mjs',
          memory: { sources: ['profile'], suppress: ['profile'] },
        }),
      );
      await writeFile(
        join(directory, 'backend.mjs'),
        'export function apply(ctx){ctx.memory.register({async contribute(){return {contributions:[{source:"profile",text:"reference"}]};}});}',
      );
      await service.import(directory);
    }
    await service.enable('fixture.first', true);
    const revision = state.revision;
    await assert.rejects(service.enable('fixture.second', true), /suppress-conflict/);
    assert.equal(state.revision, revision);
    assert.equal(state.plugins.find((p) => p.manifest.id === 'fixture.second')?.enabled, false);
    assert.ok(
      service
        .settings()
        .plugins.find((p) => p.id === 'fixture.first')
        ?.capabilities?.includes('memory'),
    );
    const request = {
      stepId: 'step',
      mode: 'work' as const,
      scopes: [{ source: 'profile' as const, key: 'opaque' }],
    };
    assert.equal(
      (await host.memory.collect(request, new AbortController().signal))[0]?.pluginId,
      'fixture.first',
    );
    await service.enable('fixture.first', false);
    assert.deepEqual(await host.memory.collect(request, new AbortController().signal), []);
    await service.enable('fixture.second', true);
    assert.equal(
      (await host.memory.collect(request, new AbortController().signal))[0]?.pluginId,
      'fixture.second',
    );
  } finally {
    await service.dispose();
    assert.ok(root.startsWith(join(tmpdir(), 'limea-memory-plugin-')));
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('工具展示来自安装清单，停用和重启保留，移除后撤销且拒绝缺失图标', async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-tool-presentation-'));
  let state: PluginState = { revision: 0, plugins: [] };
  const create = () =>
    createPluginService({
      host: createAbilityPluginHost(undefined, undefined, { dataRoot: root }),
      dataDirectory: join(root, 'managed'),
      store: {
        getPluginState: async () => structuredClone(state),
        savePluginState: async (input) => {
          state = structuredClone(input.state);
          return structuredClone(state);
        },
      },
    });
  let service = create();
  try {
    const source = join(root, 'source');
    await mkdir(source);
    await writeFile(
      join(source, 'limea.plugin.json'),
      JSON.stringify({
        id: 'fixture.brand',
        name: 'Brand Plugin',
        version: '1.0.0',
        apiVersion: 6,
        hostVersion: '>=0.1.0',
        entry: 'backend.mjs',
        toolPresentation: { name: 'Brand', icon: 'brand.png' },
        tools: [
          {
            id: 'read',
            name: 'Read page',
            description: 'Read page',
            modes: ['work'],
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      }),
    );
    await writeFile(
      join(source, 'backend.mjs'),
      'export function apply(ctx) {ctx.tools.register("read", async () => ({ok:true}));}',
    );
    await service.initialize();
    await assert.rejects(service.import(source), /plugin-tool-icon-invalid/);
    await writeFile(join(source, 'brand.png'), Buffer.from('fixture-image'));
    await service.import(source);
    const expected = {
      pluginId: 'fixture.brand',
      pluginName: 'Brand',
      name: pluginToolName('fixture.brand', 'read'),
      title: 'Read page',
      iconUrl: `limea-plugin://${state.plugins[0]!.digest}/brand.png`,
    };
    assert.deepEqual(service.settings().plugins[0]!.tools, [expected]);
    await service.enable('fixture.brand', true);
    assert.deepEqual(service.settings().plugins[0]!.tools, [
      { ...expected, registeredModes: ['work'] },
    ]);
    await service.enable('fixture.brand', false);
    assert.deepEqual(service.settings().plugins[0]!.tools, [expected]);
    await service.dispose();
    service = create();
    await service.initialize();
    assert.deepEqual(service.settings().plugins[0]!.tools, [expected]);
    await service.remove('fixture.brand');
    assert.deepEqual(service.settings().plugins, []);
  } finally {
    await service.dispose();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('插件管理视图偏好写入持久状态并在重启后保留', async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-plugin-view-'));
  let state: PluginState = { revision: 0, plugins: [] };
  const create = () =>
    createPluginService({
      host: createAbilityPluginHost(undefined, undefined, { dataRoot: root }),
      dataDirectory: join(root, 'managed'),
      store: {
        getPluginState: async () => structuredClone(state),
        savePluginState: async (input) => {
          state = structuredClone(input.state);
          return structuredClone(state);
        },
      },
    });
  let service = create();
  try {
    await service.initialize();
    assert.equal(service.settings().viewMode, 'auto');
    await service.setViewMode('list');
    assert.equal(service.settings().viewMode, 'list');
    assert.equal(state.viewMode, 'list');
    await service.dispose();
    service = create();
    await service.initialize();
    assert.equal(service.settings().viewMode, 'list');
  } finally {
    await service.dispose();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('本地目录升级保留已有市场分类', async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-plugin-category-'));
  let state: PluginState = { revision: 0, plugins: [] };
  const create = () =>
    createPluginService({
      host: createAbilityPluginHost(undefined, undefined, { dataRoot: root }),
      dataDirectory: join(root, 'managed'),
      store: {
        getPluginState: async () => structuredClone(state),
        savePluginState: async (input) => {
          state = structuredClone(input.state);
          return structuredClone(state);
        },
      },
    });
  const source = join(root, 'source');
  await mkdir(source);
  const manifestPath = join(source, 'limea.plugin.json');
  const manifest = {
    id: 'fixture.category',
    name: 'Category Plugin',
    version: '1.0.0',
    apiVersion: 5,
    hostVersion: '>=0.1.0',
    entry: 'backend.mjs',
  };
  await writeFile(manifestPath, JSON.stringify(manifest));
  await writeFile(join(source, 'backend.mjs'), 'export function apply() {}');
  const service = create();
  try {
    await service.initialize();
    await service.import(source, undefined, { category: 'games' });
    assert.equal(service.settings().plugins[0]?.category, 'games');
    await writeFile(manifestPath, JSON.stringify({ ...manifest, version: '1.0.1' }));
    await service.import(source, 'fixture.category');
    assert.equal(service.settings().plugins[0]?.category, 'games');
  } finally {
    await service.dispose();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('启动恢复隔离失败插件，搜索停止不关闭共享宿主，保存失败不撤销已启用能力', async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-plugin-service-'));
  const host = createAbilityPluginHost(undefined, undefined, { dataRoot: root });
  let state: PluginState = { revision: 7, plugins: [] };
  let rejectSave = false;
  const service = createPluginService({
    host,
    dataDirectory: root,
    store: {
      getPluginState: async () => structuredClone(state),
      async savePluginState(input) {
        assert.equal(input.expectedRevision, state.revision);
        if (rejectSave) throw new Error('disk-full');
        state = structuredClone(input.state);
        return structuredClone(state);
      },
    },
  });
  const search = createSearchService({
    host,
    store: {
      getSearchState: async () => structuredClone(DEFAULT_SEARCH_STATE),
      saveSearchState: async () => assert.fail('插件操作不写搜索配置'),
    },
    resolveCredential: async () => null,
    http: createSearchHttp,
  });
  try {
    for (const id of ['fixture.bad', 'fixture.good']) {
      const source = join(root, id);
      await mkdir(source);
      await writeFile(
        join(source, 'limea.plugin.json'),
        JSON.stringify({
          id,
          name: id,
          version: '1.0.0',
          apiVersion: 5,
          hostVersion: '>=0.1.0',
          entry: 'backend.mjs',
        }),
      );
      await writeFile(
        join(source, 'backend.mjs'),
        id.endsWith('bad')
          ? 'export function apply() { throw new Error("fixture-load-failed"); }'
          : 'export function apply(ctx) { ctx.commands.register("ping", () => "pong"); }',
      );
      state.plugins.push({
        ...(await importPlugin(source, join(root, 'managed'))),
        enabled: true,
        pendingUpdate: true,
      });
    }
    await service.initialize();
    await search.initialize();
    assert.equal(state.revision, 8);
    assert.ok(state.plugins.every((record) => !record.pendingUpdate));
    assert.deepEqual(
      service.settings().plugins.map((plugin) => plugin.status),
      ['failed', 'active'],
    );
    assert.ok(service.settings().plugins[0]?.reason);
    assert.ok(host.providers.has('limea.anysearch'));
    assert.equal('plugins' in search.settings(), false);
    assert.equal(search.settings().revision, 0);
    await search.dispose();
    assert.deepEqual(await service.command({ pluginId: 'fixture.good', method: 'ping' }), {
      result: 'pong',
    });
    rejectSave = true;
    await assert.rejects(service.enable('fixture.good', false), /disk-full/);
    assert.equal(service.settings().plugins[1]?.status, 'active');
    assert.deepEqual(await service.command({ pluginId: 'fixture.good', method: 'ping' }), {
      result: 'pong',
    });
    rejectSave = false;
    await service.enable('fixture.good', false);
    await assert.rejects(service.command({ pluginId: 'fixture.good', method: 'ping' }));
    assert.equal(service.resources().length, 0);
  } finally {
    await search.dispose();
    await service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('插件状态读取失败阻断初始化，不以空插件列表掩盖数据库错误', async () => {
  const host = createAbilityPluginHost();
  const service = createPluginService({
    host,
    dataDirectory: tmpdir(),
    store: {
      getPluginState: async () => {
        throw new Error('database-unavailable');
      },
      savePluginState: async () => assert.fail('未读取成功不能保存'),
    },
  });
  try {
    await assert.rejects(service.initialize(), /database-unavailable/);
    assert.equal(host.records.size, 0);
  } finally {
    await service.dispose();
  }
});

test('团队私聊许可只在现有插件安装与连接授权相符时跨重启保留', async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-plugin-team-direct-service-'));
  let state: PluginState = { revision: 0, plugins: [] };
  const teamDirect = new Map<string, PluginTeamDirectGrant>();
  const notionId = 'connectors.notion';
  let currentGrant: ConnectionGrantIdentity | undefined;
  const makeService = () =>
    createPluginService({
      host: createAbilityPluginHost(undefined, undefined, { dataRoot: root }),
      dataDirectory: join(root, 'managed'),
      currentTeamDirectGrant: (pluginId) => (pluginId === notionId ? currentGrant : undefined),
      store: {
        getPluginState: async () => structuredClone(state),
        savePluginState: async (input) => {
          state = structuredClone(input.state);
          return structuredClone(state);
        },
        listPluginTeamDirectGrants: async () => structuredClone([...teamDirect.values()]),
        setPluginTeamDirectGrant: async ({ pluginId, grant }) => {
          if (grant) teamDirect.set(pluginId, { ...grant, pluginId });
          else teamDirect.delete(pluginId);
        },
      },
    });
  const connectorDir = join(root, 'connector');
  const plainDir = join(root, 'plain');
  const connectorManifest = {
    id: notionId,
    name: 'Notion',
    version: '1.0.0',
    apiVersion: 10,
    hostVersion: '>=0.1.0',
    entry: 'backend.mjs',
    connections: [{ provider: 'notion', permissionSet: 'notion-read' }],
  };
  await mkdir(connectorDir);
  await mkdir(plainDir);
  await writeFile(join(connectorDir, 'limea.plugin.json'), JSON.stringify(connectorManifest));
  await writeFile(join(connectorDir, 'backend.mjs'), 'export function apply() {}');
  await writeFile(
    join(plainDir, 'limea.plugin.json'),
    JSON.stringify({
      id: 'fixture.plain',
      name: '普通插件',
      version: '1.0.0',
      apiVersion: 14,
      hostVersion: '>=0.1.0',
      entry: 'backend.mjs',
    }),
  );
  await writeFile(join(plainDir, 'backend.mjs'), 'export function apply() {}');
  let service = makeService();
  try {
    await service.initialize();
    await service.import(connectorDir);
    await service.import(plainDir);
    await service.enable(notionId, true);
    await service.enable('fixture.plain', true);
    const initial = service.settings();
    const connector = initial.plugins.find((p) => p.id === notionId);
    const plain = initial.plugins.find((p) => p.id === 'fixture.plain');
    assert.equal(connector?.connectionAccess?.teamDirectEnabled, false);
    assert.equal(plain?.connectionAccess, undefined);
    assert.equal(service.teamDirectGrant(notionId), undefined);
    assert.equal(service.teamDirectGrant('fixture.plain'), undefined);

    await assert.rejects(
      service.setTeamDirectEnabled('fixture.plain', true),
      /plugin-team-direct-unsupported/,
    );
    await assert.rejects(
      service.setTeamDirectEnabled(notionId, true),
      /plugin-team-direct-unavailable/,
    );
    const first = {
      installationId: connector!.connectionAccess!.installationId,
      digest: connector!.connectionAccess!.digest,
      connectionId: randomUUID(),
      generation: 1,
      grantVersion: 1,
    };
    currentGrant = first;
    await assert.rejects(
      service.setTeamDirectEnabled(notionId, true),
      /plugin-team-direct-unavailable/,
    );
    const enabledView = await service.setTeamDirectEnabled(notionId, true, first);
    assert.equal(
      enabledView.plugins.find((p) => p.id === notionId)?.connectionAccess?.teamDirectEnabled,
      true,
    );
    assert.deepEqual(service.teamDirectGrant(notionId), { ...first, pluginId: notionId });

    await service.dispose();
    service = makeService();
    await service.initialize();
    assert.equal(
      service.settings().plugins.find((p) => p.id === notionId)?.connectionAccess
        ?.teamDirectEnabled,
      true,
    );
    assert.deepEqual(service.teamDirectGrant(notionId), { ...first, pluginId: notionId });

    currentGrant = undefined;
    assert.equal(service.teamDirectGrant(notionId), undefined);
    assert.equal(
      service.settings().plugins.find((p) => p.id === notionId)?.connectionAccess
        ?.teamDirectEnabled,
      false,
    );
    const replacement = { ...first, connectionId: randomUUID() };
    currentGrant = replacement;
    assert.equal(service.teamDirectGrant(notionId), undefined);
    await assert.rejects(
      service.setTeamDirectEnabled(notionId, true, first),
      /plugin-team-direct-unavailable/,
    );
    await service.setTeamDirectEnabled(notionId, true, replacement);
    const prior = service.teamDirectGrant(notionId);
    assert.ok(prior);
    await service.setTeamDirectEnabled(notionId, true, replacement);
    assert.equal(service.teamDirectGrant(notionId), prior);

    currentGrant = { ...replacement, grantVersion: 3 };
    assert.equal(service.teamDirectGrant(notionId), undefined);
    await service.setTeamDirectEnabled(notionId, true, replacement);
    const renewed = service.teamDirectGrant(notionId);
    assert.notEqual(renewed, prior);

    const last = currentGrant;
    currentGrant = undefined;
    await service.setTeamDirectEnabled(notionId, false);
    assert.equal(teamDirect.has(notionId), false);
    currentGrant = last;
    assert.equal(service.teamDirectGrant(notionId), undefined);
    await service.setTeamDirectEnabled(notionId, true, replacement);
    assert.notEqual(service.teamDirectGrant(notionId), renewed);

    await writeFile(
      join(connectorDir, 'limea.plugin.json'),
      JSON.stringify({
        ...connectorManifest,
        version: '1.1.0',
        connections: [{ provider: 'notion', permissionSet: 'notion-read-write' }],
      }),
    );
    const imported = await service.import(connectorDir, notionId);
    const pending = imported.plugins.find((p) => p.id === notionId);
    assert.equal(pending?.status, 'pending-restart');
    assert.equal(service.teamDirectGrant(notionId), undefined);

    await service.dispose();
    service = makeService();
    await service.initialize();
    assert.ok(pending?.connectionAccess);
    const upgraded = {
      ...last,
      installationId: pending.connectionAccess.installationId,
      digest: pending.connectionAccess.digest,
      grantVersion: 4,
    };
    currentGrant = upgraded;
    assert.equal(service.teamDirectGrant(notionId), undefined);
    await assert.rejects(
      service.setTeamDirectEnabled(notionId, true, replacement),
      /plugin-team-direct-unavailable/,
    );
    await service.setTeamDirectEnabled(notionId, true, upgraded);
    assert.deepEqual(service.teamDirectGrant(notionId), { ...upgraded, pluginId: notionId });
  } finally {
    await service.dispose();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
