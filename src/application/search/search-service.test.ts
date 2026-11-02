import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { createSearchService } from './search-service.ts';
import type { SearchStore } from '../ports/search-store.ts';
import {
  DEFAULT_SEARCH_STATE,
  type SearchState,
  type SearchPlan,
} from '../../shared/contracts/web-search.ts';
import type { ToolScope } from '../../harness/ports/tool.ts';
import type { WebSearchProvider } from '../../plugins/backend/search-api.ts';

function memoryStore(): SearchStore {
  let state = structuredClone(DEFAULT_SEARCH_STATE);
  return {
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
  const service = createSearchService({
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
    await service.import(source);
    const plugin = service.settings().plugins[0]!;
    assert.match(plugin.iconUrl!, /^limea-plugin:\/\/[a-f0-9]{64}\/icon.png$/);
    assert.deepEqual(plugin.capabilities, ['settings', 'miniGame']);
    assert.equal(plugin.settingsPanel, undefined);
    assert.equal(service.resources().length, 0);
    assert.equal(service.resources({ includeInactiveIcons: true })[0]?.enabled, false);
    await service.enable(plugin.id, true);
    assert.equal(service.settings().plugins[0]?.panels?.length, 1);
    assert.equal(service.settings().plugins[0]?.settingsPanel?.entry, 'settings.mjs');
    assert.match(
      service.settings().plugins[0]?.settingsPanel?.resourceBase ?? '',
      /^limea-plugin:\/\/[a-f0-9]{64}\/$/,
    );
    await service.enable(plugin.id, false);
    assert.equal(service.settings().plugins[0]?.iconUrl, plugin.iconUrl);
    assert.equal(service.settings().plugins[0]?.settingsPanel, undefined);
    assert.equal(service.resources().length, 0);
    await service.enable(plugin.id, true);
    const manifestPath = join(source, 'limea.plugin.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { version: string };
    manifest.version = '1.1.0';
    await writeFile(manifestPath, JSON.stringify(manifest));
    await service.import(source, plugin.id);
    assert.equal(service.settings().plugins[0]?.status, 'pending-restart');
    assert.equal(service.settings().plugins[0]?.settingsPanel, undefined);
    assert.equal(service.resources({ includeInactiveIcons: true })[0]?.enabled, false);
  } finally {
    await service.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test('没有密钥时来源不可用；显式停用不偷偷换回内置来源', async () => {
  const service = createSearchService({
    store: memoryStore(),
    dataDirectory: tmpdir(),
    resolveCredential: async () => assert.fail('must not resolve a key'),
    http: () => assert.fail('must not request'),
  });
  await service.initialize();
  assert.equal(service.externalPlan().mode, 'disabled');
  await service.select('missing.provider');
  assert.equal(service.settings().selectedProviderId, 'missing.provider');
  assert.equal(service.externalPlan().mode, 'disabled');
  await service.select(null);
  assert.equal(service.externalPlan().mode, 'disabled');
  await service.dispose();
});

test('运行固定旧配置；密钥轮换在下一请求生效，结果有界并保留合法空列表', async () => {
  const requests: { body: unknown; key: string | undefined }[] = [];
  let empty = false;
  const service = createSearchService({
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
  await service.saveSource({
    providerId: 'limea.anysearch',
    endpoint: 'https://api.anysearch.com/',
    options: { zone: 'cn' },
    credential: 'opaque-first',
  });
  const plan = service.externalPlan();
  assert.equal(plan.mode, 'external');
  await service.saveSource({
    providerId: 'limea.anysearch',
    endpoint: 'https://api.anysearch.com/',
    options: { zone: 'intl' },
    credential: 'opaque-second',
  });
  const result = await service.execute({ query: '搜索', max_results: 10 }, scope(plan));
  assert.equal(requests[0]?.key, 'Bearer opaque-second');
  assert.equal((requests[0]?.body as { zone: string }).zone, 'cn');
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 20 * 1024);
  assert.ok(result.truncated);
  assert.ok(result.sources.length);
  empty = true;
  assert.deepEqual((await service.execute({ query: '空结果' }, scope(plan))).sources, []);
  await service.dispose();
});

test('更换来源地址不转发旧密钥；缺少授权时不发请求', async () => {
  let resolved = 0;
  let requested = 0;
  const service = createSearchService({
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
  await service.saveSource({
    providerId: 'limea.anysearch',
    endpoint: 'https://api.anysearch.com/',
    options: {},
    credential: 'opaque',
  });
  const plan = service.externalPlan();
  const deniedScope = scope(plan);
  delete deniedScope.approvedWebOrigin;
  await assert.rejects(service.execute({ query: 'test' }, deniedScope), {
    code: 'search-domain-not-approved',
  });
  await service.saveSource({
    providerId: 'limea.anysearch',
    endpoint: 'https://other.example/',
    options: {},
  });
  await assert.rejects(service.execute({ query: 'test' }, scope(plan)), {
    code: 'search-key-required',
  });
  assert.equal(resolved, 0);
  assert.equal(requested, 0);
  await service.dispose();
});

test('插件错误只返回安全分类，不能把异常中的密钥交给模型', async () => {
  const service = createSearchService({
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
  await service.saveSource({
    providerId: 'test.errors',
    endpoint: 'https://example.com/',
    options: {},
  });
  await service.select('test.errors');
  await assert.rejects(
    service.execute({ query: 'test' }, scope(service.externalPlan())),
    (e: unknown) => e instanceof Error && e.message === 'search-service-unavailable',
  );
  await service.dispose();
});

test('取消会停止不响应的来源等待，不接受迟到结果', async () => {
  const service = createSearchService({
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
  await service.saveSource({
    providerId: provider.id,
    endpoint: 'https://example.com/',
    options: {},
  });
  await service.select(provider.id);
  const controller = new AbortController();
  const pending = service.execute(
    { query: 'wait' },
    scope(service.externalPlan(), controller.signal),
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
  const service = createSearchService({
    store: memoryStore(),
    dataDirectory: directory,
    resolveCredential: async () => null,
  });
  try {
    await service.initialize();
    await service.import(source);
    const { existsSync } = await import('node:fs');
    assert.equal(existsSync(marker), false);
    await service.enable('test.plugin', true);
    assert.equal(existsSync(marker), true);
    assert.ok(service.host.providers.has('test.plugin'));
    await service.saveSource({
      providerId: 'test.plugin',
      endpoint: 'https://example.com/',
      options: {},
    });
    await service.select('test.plugin');
    const pending = service.execute({ query: 'wait' }, scope(service.externalPlan()));
    const rejected = assert.rejects(pending, { code: 'search-source-disabled' });
    await service.enable('test.plugin', false);
    await rejected;
    assert.equal(service.host.providers.has('test.plugin'), false);
    assert.equal(service.settings().selectedProviderId, 'test.plugin');
    assert.equal(service.externalPlan().mode, 'disabled');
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
  let service = createSearchService({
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
    await service.import(source);
    await service.enable('test.update', true);
    await service.saveSource({
      providerId: 'test.update',
      endpoint: 'https://example.com/',
      options: {},
    });
    await service.select('test.update');
    const oldPlan = service.externalPlan();
    await writeVersion('2.0.0');
    await assert.rejects(service.import(source), { code: 'search-plugin-duplicate-id' });
    assert.equal(service.settings().plugins[0]?.version, '1.0.0');
    await assert.rejects(service.import(source, 'different.plugin'), {
      code: 'search-plugin-update-target',
    });
    await service.import(source, 'test.update');
    assert.equal(service.settings().plugins[0]?.status, 'pending-restart');
    assert.equal(
      (await service.execute({ query: 'test' }, scope(oldPlan))).sources[0]?.title,
      '1.0.0',
    );
    await service.dispose();
    service = createSearchService({
      store,
      dataDirectory: directory,
      resolveCredential: async () => null,
    });
    await service.initialize();
    await assert.rejects(service.execute({ query: 'test' }, scope(oldPlan)), {
      code: 'search-source-disabled',
    });
    assert.equal(
      (await service.execute({ query: 'test' }, scope(service.externalPlan()))).sources[0]?.title,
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
  const service = createSearchService({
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
    await assert.rejects(service.import(source));
    manifest.entry = 'index.mjs';
    await writeFile(
      join(source, 'index.mjs'),
      `export function apply(ctx) { ctx.webSearch.register({id:'test.integrity',name:'Integrity',checkConfig:()=>({status:'ready'}),search:async()=>({sources:[]})}); }`,
    );
    await writeFile(
      join(source, 'limea.plugin.json'),
      JSON.stringify({ ...manifest, providers: [...manifest.providers, ...manifest.providers] }),
    );
    await assert.rejects(service.import(source));
    await writeFile(join(source, 'limea.plugin.json'), JSON.stringify(manifest));
    await service.import(source);
    await assert.rejects(service.import(source), { code: 'search-plugin-duplicate-id' });
    assert.equal(
      (await readdir(join(directory, 'search-plugins'))).some((name) =>
        name.startsWith('.import-'),
      ),
      false,
    );
    const state = await store.getSearchState();
    await writeFile(join(state.plugins[0]!.directory, 'index.mjs'), 'throw new Error("changed")');
    await service.enable('test.integrity', true);
    assert.equal(service.settings().plugins[0]?.status, 'failed');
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
  const service = createSearchService({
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
    await service.import(source);
    assert.equal(service.settings().plugins[0]?.backgroundUrl, undefined);
    await service.enable('test.wallpaper', true);
    const enabled = service.settings().plugins[0]?.backgroundUrl;
    assert.ok(enabled?.startsWith('limea-plugin://') && enabled.endsWith('/background.mjs'));
    await service.enable('test.wallpaper', false);
    assert.equal(service.settings().plugins[0]?.backgroundUrl, undefined);
  } finally {
    await service.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});
