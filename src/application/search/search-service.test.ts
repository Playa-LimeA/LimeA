import type { PluginStore } from '../ports/plugin-store.ts';
import { DEFAULT_PLUGIN_STATE } from '../../shared/contracts/plugin-management.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { createPluginSearchFixture } from '../../../tests/fixtures/plugin-search.ts';
import type { SearchStore } from '../ports/search-store.ts';
import {
  DEFAULT_SEARCH_STATE,
  type SearchState,
  type SearchPlan,
} from '../../shared/contracts/web-search.ts';
import type { ToolScope } from '../../harness/ports/tool.ts';
import type { WebSearchProvider } from '../../plugins/backend/search-api.ts';

function memoryStore(): SearchStore & PluginStore {
  let state = structuredClone(DEFAULT_SEARCH_STATE);
  let plugins = structuredClone(DEFAULT_PLUGIN_STATE);
  return {
    async getPluginState() {
      return structuredClone(plugins);
    },
    async savePluginState(input) {
      assert.equal(input.expectedRevision, plugins.revision);
      plugins = structuredClone(input.state);
      return structuredClone(plugins);
    },
    async getSearchState() {
      return structuredClone(state);
    },
    async saveSearchState(input) {
      assert.equal(input.expectedRevision, state.revision);
      state = structuredClone(input.state);
      return state;
    },
  };
}
const scope = (plan: SearchPlan, signal = new AbortController().signal): ToolScope => ({
  searchPlan: plan,
  approvedWebOrigin: plan.mode === 'external' ? new URL(plan.publicConfig.endpoint).origin : '',
  workspaceRoot: process.cwd(),
  signal,
});

test('插件管理元数据在停用时保留图标与能力，常规运行资源仍要求启用', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-plugin-metadata-'));
  const source = join(directory, 'source');
  await mkdir(source);
  const service = createPluginSearchFixture({
    store: memoryStore(),
    dataDirectory: directory,
    resolveCredential: async () => null,
  });
  try {
    await writeFile(
      join(source, 'limea.plugin.json'),
      JSON.stringify({
        id: 'fixture.metadata',
        name: 'Metadata',
        version: '1.0.0',
        apiVersion: 7,
        settings: 'settings.mjs',
        hostVersion: '>=0.1.0 <1',
        entry: 'backend.mjs',
        panels: [
          {
            id: 'fixture.metadata.play',
            name: 'Play',
            placement: 'miniGame',
            modes: ['chat'],
            entry: 'panel.mjs',
            icon: 'icon.png',
          },
        ],
      }),
    );
    await writeFile(join(source, 'backend.mjs'), 'export async function apply() {}');
    await writeFile(join(source, 'panel.mjs'), 'export function mount() {}');
    await writeFile(join(source, 'settings.mjs'), 'export function mount() {}');
    await writeFile(join(source, 'icon.png'), new Uint8Array([1, 2, 3]));
    await service.initialize();
    await service.plugins.import(source);
    const plugin = service.plugins.settings().plugins[0]!;
    assert.match(plugin.iconUrl!, /^limea-plugin:\/\/[a-f0-9]{64}\/icon.png$/);
    assert.deepEqual(plugin.capabilities, ['settings', 'miniGame']);
    assert.equal(plugin.settingsPanel, undefined);
    assert.equal(service.plugins.resources().length, 0);
    assert.equal(service.plugins.resources({ includeInactiveIcons: true })[0]?.enabled, false);
    await service.plugins.enable(plugin.id, true);
    assert.equal(service.plugins.settings().plugins[0]?.panels?.length, 1);
    assert.equal(service.plugins.settings().plugins[0]?.settingsPanel?.entry, 'settings.mjs');
    assert.match(
      service.plugins.settings().plugins[0]?.settingsPanel?.resourceBase ?? '',
      /^limea-plugin:\/\/[a-f0-9]{64}\/$/,
    );
    await service.plugins.enable(plugin.id, false);
    assert.equal(service.plugins.settings().plugins[0]?.iconUrl, plugin.iconUrl);
    assert.equal(service.plugins.settings().plugins[0]?.settingsPanel, undefined);
    assert.equal(service.plugins.resources().length, 0);
    await service.plugins.enable(plugin.id, true);
    const manifestPath = join(source, 'limea.plugin.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { version: string };
    manifest.version = '1.1.0';
    await writeFile(manifestPath, JSON.stringify(manifest));
    await service.plugins.import(source, plugin.id);
    assert.equal(service.plugins.settings().plugins[0]?.status, 'pending-restart');
    assert.equal(service.plugins.settings().plugins[0]?.settingsPanel, undefined);
    assert.equal(service.plugins.resources({ includeInactiveIcons: true })[0]?.enabled, false);
  } finally {
    await service.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test('没有密钥时来源不可用；显式停用不偷偷换回内置来源', async () => {
  const service = createPluginSearchFixture({
    store: memoryStore(),
    dataDirectory: tmpdir(),
    resolveCredential: async () => assert.fail('must not resolve a key'),
    http: () => assert.fail('must not request'),
  });
  await service.initialize();
  assert.equal(service.search.externalPlan().mode, 'disabled');
  await service.search.select('missing.provider');
  assert.equal(service.search.settings().selectedProviderId, 'missing.provider');
  assert.equal(service.search.externalPlan().mode, 'disabled');
  await service.search.select(null);
  assert.equal(service.search.externalPlan().mode, 'disabled');
  await service.dispose();
});

test('运行固定旧配置；密钥轮换在下一请求生效，结果有界并保留合法空列表', async () => {
  const requests: { body: unknown; key: string | undefined }[] = [];
  let empty = false;
  const service = createPluginSearchFixture({
    store: memoryStore(),
    dataDirectory: tmpdir(),
    resolveCredential: async (r) => r.ciphertext,
    http: () => ({
      async post(_path, body, headers) {
        requests.push({ body, key: headers?.['Authorization'] });
        return {
          code: 0,
          data: {
            results: empty
              ? []
              : Array.from({ length: 10 }, (_, i) => ({
                  title: `结果 ${i}`,
                  url: `https://example.com/${i}`,
                  snippet: '中文'.repeat(2000),
                })),
          },
        };
      },
    }),
  });
  await service.initialize();
  await service.search.saveSource({
    providerId: 'limea.anysearch',
    endpoint: 'https://api.anysearch.com/',
    options: { zone: 'cn' },
    credential: 'opaque-first',
  });
  const plan = service.search.externalPlan();
  assert.equal(plan.mode, 'external');
  await service.search.saveSource({
    providerId: 'limea.anysearch',
    endpoint: 'https://api.anysearch.com/',
    options: { zone: 'intl' },
    credential: 'opaque-second',
  });
  const result = await service.search.execute({ query: '搜索', max_results: 10 }, scope(plan));
  assert.equal(requests[0]?.key, 'Bearer opaque-second');
  assert.equal((requests[0]?.body as { zone: string }).zone, 'cn');
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 20 * 1024);
  assert.ok(result.truncated);
  assert.ok(result.sources.length);
  empty = true;
  assert.deepEqual((await service.search.execute({ query: '空结果' }, scope(plan))).sources, []);
  await service.dispose();
});

test('更换来源地址不转发旧密钥；缺少授权时不发请求', async () => {
  let resolved = 0;
  let requested = 0;
  const service = createPluginSearchFixture({
    store: memoryStore(),
    dataDirectory: tmpdir(),
    resolveCredential: async () => {
      resolved++;
      return 'fake-key';
    },
    http: () => ({
      async post() {
        requested++;
        return {};
      },
    }),
  });
  await service.initialize();
  await service.search.saveSource({
    providerId: 'limea.anysearch',
    endpoint: 'https://api.anysearch.com/',
    options: {},
    credential: 'opaque',
  });
  const plan = service.search.externalPlan();
  const deniedScope = scope(plan);
  delete deniedScope.approvedWebOrigin;
  await assert.rejects(service.search.execute({ query: 'test' }, deniedScope), {
    code: 'search-domain-not-approved',
  });
  await service.search.saveSource({
    providerId: 'limea.anysearch',
    endpoint: 'https://other.example/',
    options: {},
  });
  await assert.rejects(service.search.execute({ query: 'test' }, scope(plan)), {
    code: 'search-key-required',
  });
  assert.equal(resolved, 0);
  assert.equal(requested, 0);
  await service.dispose();
});

test('插件错误只返回安全分类，不能把异常中的密钥交给模型', async () => {
  const service = createPluginSearchFixture({
    store: memoryStore(),
    dataDirectory: tmpdir(),
    resolveCredential: async () => null,
  });
  service.host.registerBuiltin({
    id: 'test.errors',
    name: 'Test',
    checkConfig: () => ({ status: 'ready' }),
    async search() {
      throw new Error('password=do-not-disclose');
    },
  });
  await service.initialize();
  await service.search.saveSource({
    providerId: 'test.errors',
    endpoint: 'https://example.com/',
    options: {},
  });
  await service.search.select('test.errors');
  await assert.rejects(
    service.search.execute({ query: 'test' }, scope(service.search.externalPlan())),
    (e: unknown) => e instanceof Error && e.message === 'search-service-unavailable',
  );
  await service.dispose();
});

test('取消会停止不响应的来源等待，不接受迟到结果', async () => {
  const service = createPluginSearchFixture({
    store: memoryStore(),
    dataDirectory: tmpdir(),
    resolveCredential: async () => null,
  });
  const provider: WebSearchProvider = {
    id: 'test.wait',
    name: 'Wait',
    checkConfig: () => ({ status: 'ready' }),
    search: async () => new Promise(() => {}),
  };
  service.host.registerBuiltin(provider);
  await service.initialize();
  await service.search.saveSource({
    providerId: provider.id,
    endpoint: 'https://example.com/',
    options: {},
  });
  await service.search.select(provider.id);
  const controller = new AbortController();
  const pending = service.search.execute(
    { query: 'wait' },
    scope(service.search.externalPlan(), controller.signal),
  );
  controller.abort();
  await assert.rejects(pending, { code: 'search-cancelled' });
  await service.dispose();
});

test('SQLite 保存配置并在重新打开后读回，旧版本写入被拒绝', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-search-db-'));
  const databasePath = join(directory, 'state.sqlite');
  try {
    let database = await openDatabase({
      databasePath,
      migrationsDirectory: resolve('src/infrastructure/database/migrations'),
    });
    const state: SearchState = {
      ...structuredClone(DEFAULT_SEARCH_STATE),
      revision: 1,
      selectedProviderId: 'custom.missing',
    };
    database.store.saveSearchState({ expectedRevision: 0, state });
    assert.throws(() => database.store.saveSearchState({ expectedRevision: 0, state }));
    database.close();
    database = await openDatabase({
      databasePath,
      migrationsDirectory: resolve('src/infrastructure/database/migrations'),
    });
    assert.deepEqual(database.store.getSearchState(), state);
    database.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('导入不执行代码；启用注册来源，停用取消在途请求且撤销注册', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-search-plugin-'));
  const source = join(directory, 'source');
  await mkdir(source);
  const marker = join(directory, 'marker');
  const manifest = {
    id: 'test.plugin',
    name: 'Test',
    version: '1.0.0',
    apiVersion: 1,
    hostVersion: '>=0.1.0 <0.2.0',
    entry: 'index.mjs',
    providers: [{ id: 'test.plugin', name: 'Test provider' }],
  };
  await writeFile(join(source, 'limea.plugin.json'), JSON.stringify(manifest));
  await writeFile(
    join(source, 'index.mjs'),
    `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(marker)},'executed'); export function apply(ctx) { ctx.webSearch.register({id:'test.plugin',name:'Test',checkConfig:()=>({status:'ready'}),search:()=>new Promise(()=>{})}); }`,
  );
  const service = createPluginSearchFixture({
    store: memoryStore(),
    dataDirectory: directory,
    resolveCredential: async () => null,
  });
  try {
    await service.initialize();
    await service.plugins.import(source);
    const { existsSync } = await import('node:fs');
    assert.equal(existsSync(marker), false);
    await service.plugins.enable('test.plugin', true);
    assert.equal(existsSync(marker), true);
    assert.ok(service.host.providers.has('test.plugin'));
    await service.search.saveSource({
      providerId: 'test.plugin',
      endpoint: 'https://example.com/',
      options: {},
    });
    await service.search.select('test.plugin');
    const pending = service.search.execute({ query: 'wait' }, scope(service.search.externalPlan()));
    const rejected = assert.rejects(pending, { code: 'search-source-disabled' });
    await service.plugins.enable('test.plugin', false);
    await rejected;
    assert.equal(service.host.providers.has('test.plugin'), false);
    assert.equal(service.search.settings().selectedProviderId, 'test.plugin');
    assert.equal(service.search.externalPlan().mode, 'disabled');
  } finally {
    await service.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test('插件更新等待重启，当前版本不被替换，重启不执行旧版本计划', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-search-update-'));
  const source = join(directory, 'source');
  await mkdir(source);
  const store = memoryStore();
  let service = createPluginSearchFixture({
    store,
    dataDirectory: directory,
    resolveCredential: async () => null,
  });
  const writeVersion = async (version: string) => {
    await writeFile(
      join(source, 'limea.plugin.json'),
      JSON.stringify({
        id: 'test.update',
        name: 'Update',
        version,
        apiVersion: 1,
        hostVersion: '>=0.1.0 <0.2.0',
        entry: 'index.mjs',
        providers: [{ id: 'test.update', name: 'Update' }],
      }),
    );
    await writeFile(
      join(source, 'index.mjs'),
      `export function apply(ctx) { ctx.webSearch.register({id:'test.update',name:'Update',checkConfig:()=>({status:'ready'}),search:async()=>({sources:[{title:${JSON.stringify(version)},url:'https://example.com/'}]})}); }`,
    );
  };
  try {
    await service.initialize();
    await writeVersion('1.0.0');
    await service.plugins.import(source);
    await service.plugins.enable('test.update', true);
    await service.search.saveSource({
      providerId: 'test.update',
      endpoint: 'https://example.com/',
      options: {},
    });
    await service.search.select('test.update');
    const oldPlan = service.search.externalPlan();
    await service.plugins.enable('test.update', false);
    await assert.rejects(service.search.execute({ query: 'test' }, scope(oldPlan)), {
      code: 'search-source-disabled',
    });
    await service.plugins.enable('test.update', true);
    assert.equal(
      (await service.search.execute({ query: 'test' }, scope(oldPlan))).sources[0]?.title,
      '1.0.0',
    );
    await writeVersion('2.0.0');
    await assert.rejects(service.plugins.import(source), { code: 'search-plugin-duplicate-id' });
    assert.equal(service.plugins.settings().plugins[0]?.version, '1.0.0');
    await assert.rejects(service.plugins.import(source, 'different.plugin'), {
      code: 'search-plugin-update-target',
    });
    await service.plugins.import(source, 'test.update');
    assert.equal(service.plugins.settings().plugins[0]?.status, 'pending-restart');
    assert.equal(
      (await service.search.execute({ query: 'test' }, scope(oldPlan))).sources[0]?.title,
      '1.0.0',
    );
    await service.dispose();
    service = createPluginSearchFixture({
      store,
      dataDirectory: directory,
      resolveCredential: async () => null,
    });
    await service.initialize();
    await assert.rejects(service.search.execute({ query: 'test' }, scope(oldPlan)), {
      code: 'search-source-disabled',
    });
    assert.equal(
      (await service.search.execute({ query: 'test' }, scope(service.search.externalPlan())))
        .sources[0]?.title,
      '2.0.0',
    );
  } finally {
    await service.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test('越界入口、重复声明与被修改的插件产物不会启用', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-search-integrity-'));
  const source = join(directory, 'source');
  await mkdir(source);
  const store = memoryStore();
  const service = createPluginSearchFixture({
    store,
    dataDirectory: directory,
    resolveCredential: async () => null,
  });
  const manifest = {
    id: 'test.integrity',
    name: 'Integrity',
    version: '1.0.0',
    apiVersion: 1,
    hostVersion: '>=0.1.0 <0.2.0',
    entry: '../outside.mjs',
    providers: [{ id: 'test.integrity', name: 'Integrity' }],
  };
  try {
    await service.initialize();
    await writeFile(join(source, 'limea.plugin.json'), JSON.stringify(manifest));
    await assert.rejects(service.plugins.import(source));
    manifest.entry = 'index.mjs';
    await writeFile(
      join(source, 'index.mjs'),
      `export function apply(ctx) { ctx.webSearch.register({id:'test.integrity',name:'Integrity',checkConfig:()=>({status:'ready'}),search:async()=>({sources:[]})}); }`,
    );
    await writeFile(
      join(source, 'limea.plugin.json'),
      JSON.stringify({ ...manifest, providers: [...manifest.providers, ...manifest.providers] }),
    );
    await assert.rejects(service.plugins.import(source));
    await writeFile(join(source, 'limea.plugin.json'), JSON.stringify(manifest));
    await service.plugins.import(source);
    await assert.rejects(service.plugins.import(source), { code: 'search-plugin-duplicate-id' });
    assert.equal(
      (await readdir(join(directory, 'search-plugins'))).some((name) =>
        name.startsWith('.import-'),
      ),
      false,
    );
    const state = await store.getPluginState();
    await writeFile(join(state.plugins[0]!.directory, 'index.mjs'), 'throw new Error("changed")');
    await service.plugins.enable('test.integrity', true);
    assert.equal(service.plugins.settings().plugins[0]?.status, 'failed');
    assert.equal(service.host.providers.has('test.integrity'), false);
    assert.ok(service.host.providers.has('limea.anysearch'));
  } finally {
    await service.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test('背景插件启用时下发受控背景地址，停用即撤回', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-background-service-'));
  const source = join(directory, 'source');
  await mkdir(source);
  const service = createPluginSearchFixture({
    store: memoryStore(),
    dataDirectory: directory,
    resolveCredential: async () => null,
  });
  try {
    await service.initialize();
    await writeFile(
      join(source, 'limea.plugin.json'),
      JSON.stringify({
        id: 'test.wallpaper',
        name: 'Wallpaper',
        version: '1.0.0',
        apiVersion: 3,
        hostVersion: '>=0.1.0 <0.2.0',
        entry: 'backend.mjs',
        background: 'background.mjs',
        permissions: [],
      }),
    );
    await writeFile(join(source, 'backend.mjs'), 'export async function apply() {}');
    await writeFile(join(source, 'background.mjs'), 'export function mount() {}');
    await service.plugins.import(source);
    assert.equal(service.plugins.settings().plugins[0]?.backgroundUrl, undefined);
    await service.plugins.enable('test.wallpaper', true);
    const enabled = service.plugins.settings().plugins[0]?.backgroundUrl;
    assert.ok(enabled?.startsWith('limea-plugin://') && enabled.endsWith('/background.mjs'));
    await service.plugins.enable('test.wallpaper', false);
    assert.equal(service.plugins.settings().plugins[0]?.backgroundUrl, undefined);
  } finally {
    await service.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});
