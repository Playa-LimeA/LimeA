import type { PluginStore } from '../../application/ports/plugin-store.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ZipFile } from 'yazl';
import sharp from 'sharp';
import { createPluginMarketService } from './plugin-market-service.ts';
import { createPluginSearchFixture } from '../../../tests/fixtures/plugin-search.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { pluginMarketCatalogSchema } from '../../shared/contracts/plugin-market.ts';
import type { SearchStore } from '../../application/ports/search-store.ts';

async function archive(
  version = '1.0.0',
  permissions = ['fs:plugin-data'],
  assetSizes: number[] = [],
) {
  const manifest = {
    id: 'fixture.market',
    name: '市场测试',
    version,
    apiVersion: 4,
    hostVersion: '>=0.1.0 <1',
    entry: 'backend.mjs',
    permissions,
    panels: [
      {
        id: 'fixture.market.panel',
        name: '测试面板',
        entry: 'panel.mjs',
        placement: 'miniGame',
        modes: ['chat'],
      },
    ],
  };
  const zip = new ZipFile();
  zip.addBuffer(Buffer.from(JSON.stringify(manifest)), 'limea.plugin.json');
  zip.addBuffer(
    Buffer.from('export function apply(ctx) { ctx.commands.register("ping", () => "pong"); }'),
    'backend.mjs',
  );
  zip.addBuffer(Buffer.from('export function mount() {}'), 'panel.mjs');
  for (const [index, size] of assetSizes.entries()) {
    zip.addBuffer(Buffer.alloc(size), `assets/${index}.bin`);
  }
  zip.end();
  const chunks = [];
  for await (const chunk of zip.outputStream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'limea-plugin-market-test-'));
  const database = await openDatabase({
    databasePath: join(root, 'db.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  const options = {
    store: database.store as unknown as SearchStore & PluginStore,
    dataDirectory: root,
    resolveCredential: async () => null,
  };
  let runtime = createPluginSearchFixture(options);
  let plugins = runtime.plugins;
  await runtime.initialize();
  let bytes: Buffer = await archive();
  const entry = {
    id: 'fixture.market',
    name: '市场测试',
    version: '1.0.0',
    hostVersion: '>=0.1.0 <1',
    permissions: ['fs:plugin-data'],
    author: '测试作者',
    description: '测试插件',
    category: 'games',
    tier: 'official' as const,
    archive: 'packages/fixture.market/1.0.0.zip',
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
  let response: number | null = null;
  const fetcher: typeof fetch = async (url, init) => {
    const catalog = new URL(String(url)).pathname.endsWith('/contents/catalog.json');
    if (catalog) {
      assert.equal(
        String(url),
        'https://api.github.com/repos/Playa-LimeA/LimeA-Plugins/contents/catalog.json?ref=main',
      );
      assert.equal(init?.cache, 'no-store');
      assert.equal(new Headers(init?.headers).get('accept'), 'application/vnd.github.raw+json');
    } else
      assert.match(
        String(url),
        /^https:\/\/raw\.githubusercontent\.com\/Playa-LimeA\/LimeA-Plugins\/main\//,
      );
    if (response) return new Response(null, { status: response });
    return new Response(
      catalog ? JSON.stringify({ version: 1, plugins: [entry] }) : new Uint8Array(bytes),
    );
  };
  const market = () => createPluginMarketService({ plugins, hostVersion: '0.1.0', fetch: fetcher });
  return {
    entry,
    market,
    plugins: () => plugins,
    host: () => runtime.host,
    response: (status: number | null) => {
      response = status;
    },
    bytes: (value: Buffer) => {
      bytes = value;
    },
    async version(version: string) {
      bytes = await archive(version);
      entry.version = version;
      entry.sha256 = createHash('sha256').update(bytes).digest('hex');
    },
    async restart() {
      await runtime.dispose();
      runtime = createPluginSearchFixture(options);
      plugins = runtime.plugins;
      await runtime.initialize();
    },
    async close() {
      await runtime.dispose();
      database.close();
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

test('市场安装不执行代码；启用、更新、重启状态由现有插件库持久保存', async () => {
  const f = await fixture();
  try {
    const selected = () => ({ id: f.entry.id, sha256: f.entry.sha256 });
    assert.equal((await f.market().list())[0]?.installedVersion, null);
    const installed = await f.market().install(selected());
    assert.equal(installed.plugins[0]?.status, 'disabled');
    assert.equal(installed.plugins[0]?.tier, 'official');
    assert.equal(installed.plugins[0]?.category, 'games');
    assert.equal(f.host().records.size, 0);
    await f.restart();
    assert.equal(f.plugins().settings().plugins[0]?.tier, 'official');
    assert.equal(f.plugins().settings().plugins[0]?.category, 'games');
    assert.equal((await f.market().list())[0]?.installedVersion, '1.0.0');
    await f.plugins().enable(f.entry.id, true);
    assert.equal(
      (await f.plugins().command({ pluginId: f.entry.id, method: 'ping' })).result,
      'pong',
    );
    await f.version('1.1.0');
    assert.equal((await f.market().list())[0]?.updateAvailable, true);
    await assert.rejects(() => f.market().install(selected()), /标识已存在/);
    f.entry.category = 'efficiency';
    const updated = await f.market().install({ ...selected(), update: true });
    assert.equal(updated.plugins[0]?.status, 'pending-restart');
    assert.equal(updated.plugins[0]?.category, 'efficiency');
    await f.restart();
    const entry = (await f.market().list())[0]!;
    assert.equal(entry.installedVersion, '1.1.0');
    assert.equal(entry.installedStatus, 'active');
    assert.equal(entry.updateAvailable, false);
    assert.equal(f.plugins().settings().plugins[0]?.category, 'efficiency');
    await f.version('1.0.0');
    await assert.rejects(() => f.market().install({ ...selected(), update: true }), /降级/);
  } finally {
    await f.close();
  }
});

test('GitCode 下载源读取插件清单与二进制安装包', async () => {
  const f = await fixture();
  try {
    const bytes = await archive();
    const entry = {
      id: 'fixture.market',
      name: '市场测试',
      version: '1.0.0',
      hostVersion: '>=0.1.0 <1',
      permissions: ['fs:plugin-data'],
      author: '测试作者',
      description: '测试插件',
      category: 'games',
      archive: 'packages/fixture.market/1.0.0.zip',
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
    const paths: string[] = [];
    const market = createPluginMarketService({
      plugins: f.plugins(),
      hostVersion: '0.1.0',
      source: async () => 'gitcode',
      fetch: async (url, init) => {
        const address = new URL(String(url));
        paths.push(address.pathname);
        assert.equal(address.hostname, 'api.gitcode.com');
        assert.equal(address.search, '');
        if (address.pathname.endsWith('/raw/catalog.json')) {
          assert.equal(init?.cache, 'no-store');
          return Response.json({ version: 1, plugins: [entry] });
        }
        assert.equal(
          address.pathname,
          `/api/v5/repos/Playa-LimeA/LimeA-Plugins/raw/${entry.archive}`,
        );
        return new Response(new Uint8Array(bytes));
      },
    });
    assert.equal((await market.list())[0]?.id, entry.id);
    const installed = await market.install({ id: entry.id, sha256: entry.sha256 });
    assert.equal(installed.plugins[0]?.status, 'disabled');
    assert.ok(paths.includes('/api/v5/repos/Playa-LimeA/LimeA-Plugins/raw/catalog.json'));
    assert.ok(paths.includes(`/api/v5/repos/Playa-LimeA/LimeA-Plugins/raw/${entry.archive}`));
  } finally {
    await f.close();
  }
});

test('市场接受超过 32 MiB 的解压总量，并拒绝超限的总量或单文件', async () => {
  const f = await fixture();
  try {
    const market = f.market();
    const mib = 1024 * 1024;
    const install = async (...assetSizes: number[]) => {
      const bytes = await archive(f.entry.version, f.entry.permissions, assetSizes);
      f.bytes(bytes);
      f.entry.sha256 = createHash('sha256').update(bytes).digest('hex');
      return market.install({ id: f.entry.id, sha256: f.entry.sha256 });
    };

    await assert.rejects(() => install(20 * mib, 21 * mib), /解压大小超过限制/);
    await assert.rejects(() => install(32 * mib + 1), /解压大小超过限制/);
    assert.equal(f.plugins().settings().plugins.length, 0);

    const result = await install(32 * mib, mib);
    assert.equal(result.plugins[0]?.status, 'disabled');
    await f.plugins().enable(f.entry.id, true);
    assert.equal(f.plugins().settings().plugins[0]?.status, 'active');
  } finally {
    await f.close();
  }
});

test('清单漂移、下载损坏、权限不一致及不兼容均不改变已安装状态', async () => {
  const f = await fixture();
  try {
    const market = f.market();
    const selected = () => ({ id: f.entry.id, sha256: f.entry.sha256 });
    await assert.rejects(
      () => market.install({ id: f.entry.id, sha256: 'a'.repeat(64) }),
      /内容已变化/,
    );
    f.bytes(Buffer.from('corrupted'));
    await assert.rejects(() => market.install(selected()), /校验失败/);
    await f.version('1.0.0');
    f.entry.permissions = ['net:any'];
    await assert.rejects(() => market.install(selected()), /清单与市场信息不一致/);
    f.entry.permissions = ['fs:plugin-data'];
    f.entry.hostVersion = '>=2';
    assert.equal((await market.list())[0]?.compatible, false);
    await assert.rejects(() => market.install(selected()), /不兼容/);
    assert.equal(f.plugins().settings().plugins.length, 0);
    f.entry.hostVersion = '>=0.1.0 <1';
    await market.install(selected()); // A failed install must release its lock.
    assert.equal(f.plugins().settings().plugins.length, 1);
  } finally {
    await f.close();
  }
});

test('空仓库、网络错误和超限响应分别处理；市场目录拒绝外部路径和重复标识', async () => {
  const f = await fixture();
  try {
    f.response(404);
    assert.deepEqual(await f.market().list(), []);
    f.response(503);
    await assert.rejects(() => f.market().list(), /503/);
    const huge = createPluginMarketService({
      plugins: f.plugins(),
      hostVersion: '0.1.0',
      fetch: async () => new Response(new Uint8Array(1024 * 1024 + 1)),
    });
    await assert.rejects(() => huge.list(), /大小限制/);
    for (const path of [
      '../bad.zip',
      '/absolute.zip',
      'https://evil.test/p.zip',
      'packages/%2e.zip',
      'packages\\bad.zip',
    ]) {
      assert.equal(
        pluginMarketCatalogSchema.safeParse({
          version: 1,
          plugins: [{ ...f.entry, archive: path }],
        }).success,
        false,
      );
    }
    assert.equal(
      pluginMarketCatalogSchema.safeParse({ version: 1, plugins: [f.entry, f.entry] }).success,
      false,
    );
  } finally {
    await f.close();
  }
});

test('刷新避开分支文件旧缓存，图标复用显示目录，安装仍重新核对目录', async () => {
  const f = await fixture();
  try {
    const image = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#fff' } })
      .png()
      .toBuffer();
    const entry = {
      ...f.entry,
      id: 'connectors.notion',
      name: 'Notion',
      version: '2.1.0',
      icon: {
        path: 'icons/connectors.notion/2.1.0.png',
        sha256: createHash('sha256').update(image).digest('hex'),
      },
    };
    let catalogReads = 0,
      staleReads = 0,
      imageReads = 0;
    const market = createPluginMarketService({
      plugins: f.plugins(),
      hostVersion: '0.1.0',
      fetch: async (url, init) => {
        const address = new URL(String(url));
        if (address.hostname === 'api.github.com') {
          catalogReads++;
          assert.equal(init?.cache, 'no-store');
          assert.equal(new Headers(init?.headers).get('accept'), 'application/vnd.github.raw+json');
          return Response.json({ version: 1, plugins: [entry] });
        }
        if (address.pathname.endsWith('/catalog.json')) {
          staleReads++;
          return Response.json({ version: 1, plugins: [] });
        }
        assert.equal(address.hostname, 'raw.githubusercontent.com');
        assert.ok(address.pathname.endsWith(entry.icon.path));
        imageReads++;
        return new Response(new Uint8Array(image));
      },
    });
    const selection = { id: entry.id, sha256: entry.sha256 };
    assert.equal((await market.list())[0]?.version, '2.1.0');
    assert.match((await market.icon(selection))!, /^data:image\/webp;base64,/);
    await market.icon(selection);
    assert.equal(catalogReads, 1);
    assert.equal(imageReads, 1);
    entry.version = '2.2.0';
    entry.sha256 = 'a'.repeat(64);
    await assert.rejects(() => market.install(selection), /内容已变化/);
    assert.equal(catalogReads, 2);
    assert.equal((await market.list())[0]?.version, '2.2.0');
    assert.equal(catalogReads, 3);
    assert.equal(staleReads, 0);
    assert.equal(f.plugins().settings().plugins.length, 0);
  } finally {
    await f.close();
  }
});
