import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createCharacterMarketService } from './character-market-service.ts';
import { CharacterMarketError } from './character-market-http.ts';
import {
  CHARACTER_MARKET_ROOTS,
  characterMarketIssueUrl,
  type CharacterMarketSource,
} from '../../shared/contracts/character-market.ts';
import { createCharacterLibraryService } from './character-library-service.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { writeCharacterArchive } from '../../infrastructure/filesystem/character-card.ts';
import type { CharacterLibraryStore } from '../../application/ports/character-library-store.ts';

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'limea-market-test-'));
  const database = await openDatabase({
    databasePath: join(dir, 'test.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  const library = createCharacterLibraryService({
    store: database.store as unknown as CharacterLibraryStore,
    legacy: async () => ({
      state: { revision: 0, mode: 'none', soul: '', voiceExamples: '', avatar: null },
      builtin: { soul: '默认角色', voiceExamples: '' },
    }),
  });
  await library.initialize();
  const manifest = {
    format: 'limea-character',
    formatVersion: 1,
    id: 'test.cyrene',
    version: '1.0.0',
    name: '昔涟',
    description: '测试',
    author: { name: 'Playa', url: 'https://github.com/Playa-0v0' },
    prompts: { fixed: ['prompts/soul.md'], worldbooks: [] },
    files: [],
  };
  const archive = await writeCharacterArchive(
    new Map([
      ['character.json', Buffer.from(JSON.stringify(manifest))],
      ['prompts/soul.md', Buffer.from('原始人设')],
    ]),
  );
  const sha256 = createHash('sha256').update(archive).digest('hex');
  const entry = {
    id: manifest.id,
    name: manifest.name,
    description: manifest.description,
    archive: 'honkai-star-rail/cyrene.limea',
    sha256,
  };
  const catalog = {
    version: 1,
    works: [
      { id: 'empty-work', name: '空作品', characters: [] },
      { id: 'honkai-star-rail', name: '星穹铁道', characters: [entry] },
    ],
  };
  const fetcher: typeof fetch = async (url) => {
    if (String(url).endsWith('community.json')) return new Response(null, { status: 404 });
    return new Response(
      String(url).endsWith('catalog.json') ? JSON.stringify(catalog) : new Uint8Array(archive),
    );
  };
  return {
    archive,
    entry,
    catalog,
    manifest,
    library,
    market: createCharacterMarketService({ library, fetch: fetcher }),
    close: async () => {
      database.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

const positionPrompt = '# 产品经理\n梳理用户需求与验收条件。\n';
const positionCatalogEntry = {
  id: 'product-manager',
  name: '产品经理',
  description: '负责梳理用户需求。',
  sha256: createHash('sha256').update(positionPrompt).digest('hex'),
  path: 'positions/product-manager.md',
  source: {
    repository: 'jnMetaCode/agency-agents-zh',
    commit: 'a'.repeat(40),
    path: 'product/product-manager.md',
  },
};
const positionSelection = { id: positionCatalogEntry.id, sha256: positionCatalogEntry.sha256 };
const positionCatalog = (positions: (typeof positionCatalogEntry)[]) => ({
  version: 1,
  license: 'positions/LICENSE.agency-agents-zh',
  positions,
});

test('职位市场进入时只读清单，选择后沿用同一个下载源读取正文', async () => {
  const f = await fixture();
  try {
    let source: CharacterMarketSource = 'github';
    let sourceReads = 0;
    const requested: string[] = [];
    const market = createCharacterMarketService({
      library: f.library,
      source: async () => {
        sourceReads++;
        return source;
      },
      fetch: async (url, init) => {
        assert.equal(init?.redirect, 'error');
        assert.ok(init?.signal);
        requested.push(String(url));
        if (String(url).endsWith('/categories.json'))
          return Response.json({
            version: 1,
            categories: [
              {
                id: 'product',
                name: '产品',
                positionIds: [positionCatalogEntry.id, 'unpublished'],
              },
              { id: 'unused', name: '无关', positionIds: ['unknown'] },
            ],
          });
        return String(url).endsWith('/catalog.json')
          ? Response.json(positionCatalog([positionCatalogEntry]))
          : new Response(positionPrompt);
      },
    });
    assert.deepEqual(await market.positions.list(), {
      items: [
        {
          ...positionSelection,
          name: positionCatalogEntry.name,
          description: positionCatalogEntry.description,
          categoryId: 'product',
        },
      ],
      categories: [{ id: 'product', name: '产品' }],
    });
    assert.deepEqual(requested, [
      CHARACTER_MARKET_ROOTS.github + 'positions/catalog.json',
      CHARACTER_MARKET_ROOTS.github + 'positions/categories.json',
    ]);

    source = 'gitcode';
    assert.deepEqual(await market.positions.read(positionSelection), {
      name: positionCatalogEntry.name,
      prompt: positionPrompt,
    });
    assert.equal(sourceReads, 2);
    assert.deepEqual(requested.slice(2), [
      CHARACTER_MARKET_ROOTS.gitcode + 'positions/catalog.json',
      CHARACTER_MARKET_ROOTS.gitcode + positionCatalogEntry.path,
    ]);
  } finally {
    await f.close();
  }
});

test('职位市场区分清单未发布并拒绝非法路径、过期选择和摘要不匹配', async () => {
  const f = await fixture();
  try {
    let positions: (typeof positionCatalogEntry)[] | null = null;
    let invalidCategories = false;
    let bodyRequests = 0;
    const market = createCharacterMarketService({
      library: f.library,
      fetch: async (url) => {
        if (String(url).endsWith('/catalog.json'))
          return positions
            ? Response.json(positionCatalog(positions))
            : new Response(null, { status: 404 });
        if (String(url).endsWith('/categories.json'))
          return invalidCategories
            ? Response.json({
                version: 1,
                categories: [
                  { id: 'product', name: '产品', positionIds: [positionCatalogEntry.id] },
                  { id: 'other', name: '其他', positionIds: [positionCatalogEntry.id] },
                ],
              })
            : new Response(null, { status: 404 });
        bodyRequests++;
        return new Response('内容已被替换');
      },
    });
    assert.equal(await market.positions.list(), null);
    positions = [];
    assert.deepEqual(await market.positions.list(), { items: [], categories: [] });
    positions = [{ ...positionCatalogEntry, path: 'positions/../README.md' }];
    await assert.rejects(market.positions.read(positionSelection));
    positions = [positionCatalogEntry, positionCatalogEntry];
    await assert.rejects(market.positions.list());
    positions = [positionCatalogEntry];
    const unclassified = {
      items: [
        {
          ...positionSelection,
          name: positionCatalogEntry.name,
          description: positionCatalogEntry.description,
        },
      ],
      categories: [],
    };
    assert.deepEqual(await market.positions.list(), unclassified);
    invalidCategories = true;
    assert.deepEqual(await market.positions.list(), unclassified);
    await assert.rejects(
      market.positions.read({ ...positionSelection, sha256: 'b'.repeat(64) }),
      /职位模板已变化/,
    );
    assert.equal(bodyRequests, 0);
    await assert.rejects(market.positions.read(positionSelection), /摘要不匹配/);
    assert.equal(bodyRequests, 1);
  } finally {
    await f.close();
  }
});

test('商店隐藏空作品，安装后显示已安装并保护本地修改', async () => {
  const f = await fixture();
  try {
    const list = await f.market.list();
    assert.equal(list.length, 1);
    assert.equal(list[0]!.characters[0]!.installed, false);
    const input = { workId: 'honkai-star-rail', characterId: f.entry.id, sha256: f.entry.sha256 };
    const installed = await f.market.install(input);
    assert.equal(installed.name, '昔涟');
    assert.equal((await f.market.list())[0]!.characters[0]!.installed, true);
    const edited = await f.library.request({
      type: 'save',
      characterId: installed.characterId,
      expectedRevision: installed.revision,
      name: installed.name,
      description: installed.description,
      texts: { ...installed.texts, 'prompts/soul.md': '本地修改' },
    });
    await assert.rejects(f.market.install(input), /已安装/);
    assert.equal(
      (await f.library.request({ type: 'get', characterId: edited.characterId })).texts[
        'prompts/soul.md'
      ],
      '本地修改',
    );
  } finally {
    await f.close();
  }
});

test('商店拒绝路径逃逸、文件不匹配和过期的清单', async () => {
  const f = await fixture();
  try {
    const invalid = structuredClone(f.catalog);
    invalid.works[1]!.characters[0]!.archive = '../cyrene.limea';
    const badPath = createCharacterMarketService({
      library: f.library,
      fetch: async () => new Response(JSON.stringify(invalid)),
    });
    await assert.rejects(badPath.list());
    const input = { workId: 'honkai-star-rail', characterId: f.entry.id, sha256: f.entry.sha256 };
    await assert.rejects(f.market.install({ ...input, sha256: '0'.repeat(64) }), /已变化/);
    const badBytes = createCharacterMarketService({
      library: f.library,
      fetch: async (url) =>
        new Response(String(url).endsWith('catalog.json') ? JSON.stringify(f.catalog) : 'changed'),
    });
    await assert.rejects(badBytes.install(input), /校验失败/);
    const changedName = structuredClone(f.catalog);
    changedName.works[1]!.characters[0]!.name = '其他角色';
    const badName = createCharacterMarketService({
      library: f.library,
      fetch: async (url) =>
        new Response(
          String(url).endsWith('catalog.json')
            ? JSON.stringify(changedName)
            : new Uint8Array(f.archive),
        ),
    });
    await assert.rejects(badName.install(input), /清单不一致/);
  } finally {
    await f.close();
  }
});

test('清单不存在时为空，其他网络错误与过大文件明确失败', async () => {
  const f = await fixture();
  try {
    const absent = createCharacterMarketService({
      library: f.library,
      fetch: async () => new Response(null, { status: 404 }),
    });
    assert.deepEqual(await absent.list(), []);
    const unavailable = createCharacterMarketService({
      library: f.library,
      fetch: async () => new Response(null, { status: 503 }),
    });
    await assert.rejects(unavailable.list(), /503/);
    const oversized = createCharacterMarketService({
      library: f.library,
      fetch: async () => new Response('x'.repeat(1024 * 1024 + 1)),
    });
    await assert.rejects(oversized.list(), {
      code: 'character-market-response-too-large',
      message: /大小限制/,
    });
  } finally {
    await f.close();
  }
});

test('商店封面按清单校验并限制图片格式，缺图不影响角色', async () => {
  const f = await fixture();
  try {
    const preview = await sharp({
      create: { width: 24, height: 32, channels: 3, background: '#ee99bb' },
    })
      .webp()
      .toBuffer();
    const checksum = createHash('sha256').update(preview).digest('hex');
    const catalog = structuredClone(f.catalog);
    const entry = catalog.works[1]!.characters[0]! as typeof f.entry & {
      cover?: { path: string; sha256: string };
    };
    entry.cover = { path: 'honkai-star-rail/cyrene-cover.webp', sha256: checksum };
    const market = createCharacterMarketService({
      library: f.library,
      fetch: async (url) =>
        new Response(
          String(url).endsWith('catalog.json') ? JSON.stringify(catalog) : new Uint8Array(preview),
        ),
    });
    assert.equal((await market.list())[0]!.characters[0]!.coverSha256, checksum);
    const input = { workId: 'honkai-star-rail', characterId: f.entry.id, sha256: checksum };
    assert.match((await market.cover(input))!, /^data:image\/webp;base64,/);
    assert.equal(await market.cover({ ...input, sha256: '0'.repeat(64) }), null);
    const altered = createCharacterMarketService({
      library: f.library,
      fetch: async (url) =>
        new Response(String(url).endsWith('catalog.json') ? JSON.stringify(catalog) : 'tampered'),
    });
    assert.equal(await altered.cover(input), null);
    entry.cover.path = 'other-work/cyrene.webp';
    await assert.rejects(market.list());
  } finally {
    await f.close();
  }
});

test('查看详情读取经校验的角色卡，不安装或更改本地角色库', async () => {
  const f = await fixture();
  try {
    const input = { workId: 'honkai-star-rail', characterId: f.entry.id, sha256: f.entry.sha256 };
    const before = await f.library.request({ type: 'list' });
    const detail = await f.market.detail(input);
    assert.equal(detail.name, '昔涟');
    assert.equal(detail.description, '测试');
    assert.equal(detail.version, '1.0.0');
    assert.equal(detail.author, 'Playa');
    assert.equal(detail.authorUrl, 'https://github.com/Playa-0v0');
    assert.equal(detail.worldbookEntryCount, 0);
    assert.equal(detail.cover, null);
    assert.equal(detail.issueNumber, null);
    assert.deepEqual(await f.library.request({ type: 'list' }), before);
    await assert.rejects(f.market.detail({ ...input, sha256: '0'.repeat(64) }), /已变化/);

    // 作者主页只接受 http(s) 地址，其他协议不下发给界面。
    const unsafeManifest = {
      ...f.manifest,
      author: { name: 'Playa', url: 'javascript:alert(1)' },
    };
    const unsafeArchive = await writeCharacterArchive(
      new Map([
        ['character.json', Buffer.from(JSON.stringify(unsafeManifest))],
        ['prompts/soul.md', Buffer.from('原始人设')],
      ]),
    );
    const unsafeSha = createHash('sha256').update(unsafeArchive).digest('hex');
    const unsafeCatalog = {
      version: 1,
      works: [
        {
          id: 'honkai-star-rail',
          name: '星穹铁道',
          characters: [{ ...f.entry, sha256: unsafeSha }],
        },
      ],
    };
    const unsafeMarket = createCharacterMarketService({
      library: f.library,
      fetch: async (url) =>
        new Response(
          String(url).endsWith('catalog.json')
            ? JSON.stringify(unsafeCatalog)
            : new Uint8Array(unsafeArchive),
        ),
    });
    const unsafeDetail = await unsafeMarket.detail({
      workId: 'honkai-star-rail',
      characterId: f.entry.id,
      sha256: unsafeSha,
    });
    assert.equal(unsafeDetail.author, 'Playa');
    assert.equal(unsafeDetail.authorUrl, null);
    const altered = createCharacterMarketService({
      library: f.library,
      fetch: async (url) =>
        new Response(String(url).endsWith('catalog.json') ? JSON.stringify(f.catalog) : 'changed'),
    });
    await assert.rejects(altered.detail(input), /校验失败/);
  } finally {
    await f.close();
  }
});

test('角色议题评论只读分页、限制地址并缓存，未绑定议题时不请求 GitHub', async () => {
  const f = await fixture();
  try {
    const input = {
      workId: 'honkai-star-rail',
      characterId: f.entry.id,
      sha256: f.entry.sha256,
      page: 1,
    };
    assert.deepEqual(await f.market.comments(input), {
      configured: false,
      issueNumber: null,
      comments: [],
      hasNext: false,
    });
    const catalog = structuredClone(f.catalog);
    const community = { version: 1, issues: { [f.entry.id]: 42 } };
    const calls: string[] = [];
    const market = createCharacterMarketService({
      library: f.library,
      fetch: async (url, init) => {
        const address = new URL(String(url));
        if (address.hostname === 'raw.githubusercontent.com') {
          if (address.pathname.endsWith('.limea')) return new Response(new Uint8Array(f.archive));
          return new Response(
            JSON.stringify(address.pathname.endsWith('community.json') ? community : catalog),
          );
        }
        assert.equal(address.hostname, 'api.github.com');
        assert.equal(address.pathname, '/repos/Playa-LimeA/LimeA-Characters/issues/42/comments');
        assert.equal(address.searchParams.get('per_page'), '20');
        assert.equal(init?.method, undefined);
        assert.equal(
          (init?.headers as Record<string, string>).accept,
          'application/vnd.github.text+json',
        );
        calls.push(address.searchParams.get('page')!);
        const first = address.searchParams.get('page') === '1';
        return new Response(
          JSON.stringify([
            {
              id: first ? 1 : 2,
              user: first ? { login: 'reader' } : null,
              body_text: first ? '评论 <script>alert(1)</script>' : '第二页',
              created_at: '2026-10-29T12:00:00Z',
            },
          ]),
          { headers: first ? { link: '<https://api.github.com/next>; rel="next"' } : {} },
        );
      },
    });
    const first = await market.comments(input);
    assert.equal(first.configured, true);
    assert.equal(first.issueNumber, 42);
    assert.equal(
      (
        await market.detail({
          workId: input.workId,
          characterId: input.characterId,
          sha256: input.sha256,
        })
      ).issueNumber,
      42,
    );
    assert.equal(first.hasNext, true);
    assert.equal(first.comments[0]!.author, 'reader');
    assert.equal(first.comments[0]!.text, '评论 <script>alert(1)</script>');
    assert.deepEqual(await market.comments(input), first);
    const second = await market.comments({ ...input, page: 2 });
    assert.equal(second.hasNext, false);
    assert.equal(second.comments[0]!.author, null);
    assert.deepEqual(calls, ['1', '2']);
    await assert.rejects(market.comments({ ...input, page: 0 }));
    await assert.rejects(market.comments({ ...input, sha256: '0'.repeat(64) }), /已变化/);
    const failed = createCharacterMarketService({
      library: f.library,
      fetch: async (url) =>
        String(url).endsWith('.limea')
          ? new Response(new Uint8Array(f.archive))
          : String(url).includes('catalog.json')
            ? new Response(JSON.stringify(catalog))
            : String(url).includes('community.json')
              ? new Response(JSON.stringify(community))
              : new Response(null, { status: 403 }),
    });
    assert.deepEqual((await failed.comments(input)).problem, { kind: 'http', status: 403 });
    assert.equal(
      (
        await failed.detail({
          workId: input.workId,
          characterId: input.characterId,
          sha256: input.sha256,
        })
      ).issueNumber,
      42,
    );
  } finally {
    await f.close();
  }
});

test('角色点赞数读取 GitHub 议题、缓存并支持返回后刷新', async () => {
  const f = await fixture();
  try {
    const input = { workId: 'honkai-star-rail', characterId: f.entry.id, sha256: f.entry.sha256 };
    assert.equal(await f.market.likes(input), null);
    const community = { version: 1, issues: { [f.entry.id]: 42 } };
    let count = 8;
    let requests = 0;
    let now = Date.now();
    const market = createCharacterMarketService({
      library: f.library,
      now: () => now,
      fetch: async (url, init) => {
        const address = new URL(String(url));
        if (address.hostname === 'raw.githubusercontent.com')
          return new Response(
            JSON.stringify(address.pathname.endsWith('community.json') ? community : f.catalog),
          );
        assert.equal(address.hostname, 'api.github.com');
        assert.equal(address.pathname, '/repos/Playa-LimeA/LimeA-Characters/issues/42');
        assert.equal(init?.method, undefined);
        requests++;
        return new Response(JSON.stringify({ number: 42, reactions: { '+1': count } }));
      },
    });
    assert.deepEqual(await market.likes(input), { issueNumber: 42, count: 8 });
    count = 9;
    assert.deepEqual(await market.likes(input), { issueNumber: 42, count: 8 });
    assert.deepEqual(await market.likes({ ...input, refresh: true }), {
      issueNumber: 42,
      count: 8,
    });
    now += 30_001;
    assert.deepEqual(await market.likes({ ...input, refresh: true }), {
      issueNumber: 42,
      count: 9,
    });
    assert.deepEqual(await market.likes(input), { issueNumber: 42, count: 9 });
    assert.equal(requests, 2);
    await assert.rejects(market.likes({ ...input, sha256: '0'.repeat(64) }), /已变化/);
    const wrong = createCharacterMarketService({
      library: f.library,
      fetch: async (url) => {
        const address = new URL(String(url));
        if (address.hostname === 'raw.githubusercontent.com')
          return new Response(
            JSON.stringify(address.pathname.endsWith('community.json') ? community : f.catalog),
          );
        return new Response(
          JSON.stringify({ number: 42, pull_request: {}, reactions: { '+1': 5 } }),
        );
      },
    });
    assert.deepEqual((await wrong.likes(input))?.problem, { kind: 'invalid-response' });
  } finally {
    await f.close();
  }
});

test('社区校验合并并发、重启离线回退，已变化的清单和议题映射不会被旧缓存覆盖', async () => {
  const f = await fixture();
  const directory = await mkdtemp(join(tmpdir(), 'limea-market-community-'));
  let now = Date.now();
  let offline = false;
  let changed = false;
  let issueNumber = 42;
  let catalogRequests = 0;
  let mappingRequests = 0;
  let apiRequests = 0;
  const input = { workId: 'honkai-star-rail', characterId: f.entry.id, sha256: f.entry.sha256 };
  const options = {
    library: f.library,
    cacheDirectory: directory,
    now: () => now,
    fetch: async (url: string | URL | Request) => {
      if (offline) throw new TypeError('offline');
      const address = new URL(String(url));
      if (address.pathname.endsWith('catalog.json')) {
        catalogRequests++;
        const catalog = structuredClone(f.catalog);
        if (changed) catalog.works[1]!.characters[0]!.sha256 = '0'.repeat(64);
        return new Response(JSON.stringify(catalog));
      }
      if (address.pathname.endsWith('community.json')) {
        mappingRequests++;
        return new Response(JSON.stringify({ version: 1, issues: { [f.entry.id]: issueNumber } }));
      }
      assert.equal(address.hostname, 'api.github.com');
      apiRequests++;
      return new Response(
        JSON.stringify(
          address.pathname.endsWith('/comments')
            ? [
                {
                  id: issueNumber,
                  user: { login: 'reader' },
                  body_text: `议题 ${issueNumber}`,
                  created_at: '2026-11-05T00:00:00Z',
                },
              ]
            : { number: issueNumber, reactions: { '+1': 8 } },
        ),
      );
    },
  };
  try {
    const service = createCharacterMarketService(options);
    await Promise.all(
      Array.from({ length: 10 }, () =>
        Promise.all([service.likes(input), service.comments({ ...input, page: 1 })]),
      ),
    );
    assert.equal(catalogRequests, 1);
    assert.equal(mappingRequests, 1);
    assert.equal(apiRequests, 2);
    changed = true;
    await assert.rejects(service.install(input), /已变化/);
    now += 60_001;
    await assert.rejects(service.comments({ ...input, page: 1 }), /已变化/);
    assert.equal(apiRequests, 2);
    changed = false;
    issueNumber = 43;
    const remapped = await service.comments({ ...input, page: 1 });
    assert.equal(remapped.issueNumber, 43);
    assert.equal(remapped.comments[0]?.id, 43);
    assert.equal(apiRequests, 3);
    offline = true;
    now += 5 * 60_000;
    const restarted = createCharacterMarketService(options);
    const cached = await restarted.comments({ ...input, page: 1 });
    assert.equal(cached.issueNumber, 43);
    assert.equal(cached.comments[0]?.id, 43);
    assert.equal(cached.cachedAt, now - 5 * 60_000);
    assert.deepEqual(cached.problem, { kind: 'network' });
    await assert.rejects(restarted.comments({ ...input, sha256: 'b'.repeat(64), page: 1 }));
  } finally {
    await f.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('下载源切换到 GitCode 后清单与角色包走镜像地址', async () => {
  const f = await fixture();
  try {
    const urls: string[] = [];
    const market = createCharacterMarketService({
      library: f.library,
      source: async () => 'gitcode',
      fetch: async (url) => {
        const address = new URL(String(url));
        urls.push(`${address.hostname}${address.pathname}`);
        if (address.pathname.endsWith('community.json')) return new Response(null, { status: 404 });
        return new Response(
          address.pathname.endsWith('catalog.json')
            ? JSON.stringify(f.catalog)
            : new Uint8Array(f.archive),
        );
      },
    });
    assert.equal((await market.list())[0]!.characters[0]!.id, f.entry.id);
    await market.install({
      workId: 'honkai-star-rail',
      characterId: f.entry.id,
      sha256: f.entry.sha256,
    });
    assert.ok(urls.length >= 2);
    assert.ok(
      urls.every((url) =>
        url.startsWith('api.gitcode.com/api/v5/repos/Playa-LimeA/LimeA-Characters/raw/'),
      ),
    );
  } finally {
    await f.close();
  }
});

test('GitCode 源使用独立议题映射与评论接口，点赞不可用', async () => {
  const f = await fixture();
  try {
    let source: 'github' | 'gitcode' = 'gitcode';
    const gitcodeResponse = (url: URL) => {
      if (url.pathname.endsWith('/raw/catalog.json')) return Response.json(f.catalog);
      if (url.pathname.endsWith('/raw/community-gitcode.json'))
        return Response.json({ version: 1, issues: { [f.entry.id]: 7 } });
      if (url.pathname.endsWith('/issues/7/comments'))
        return Response.json([
          {
            id: 1,
            body: 'GitCode 评论',
            user: { login: 'reader' },
            created_at: '2026-11-06T12:00:00+08:00',
          },
        ]);
      return new Response(new Uint8Array(f.archive));
    };
    const githubResponse = (url: URL) => {
      if (url.pathname.endsWith('/main/catalog.json')) return Response.json(f.catalog);
      if (url.pathname.endsWith('/main/community.json'))
        return Response.json({ version: 1, issues: { [f.entry.id]: 42 } });
      return Response.json([
        {
          id: 2,
          user: { login: 'reader' },
          body_text: 'GitHub 评论',
          created_at: '2026-11-06T12:00:00Z',
        },
      ]);
    };
    const market = createCharacterMarketService({
      library: f.library,
      source: async () => source,
      fetch: async (url) => {
        const address = new URL(String(url));
        return address.hostname === 'api.gitcode.com'
          ? gitcodeResponse(address)
          : githubResponse(address);
      },
    });
    const input = {
      workId: 'honkai-star-rail',
      characterId: f.entry.id,
      sha256: f.entry.sha256,
    };
    const detail = await market.detail(input);
    assert.equal(detail.issueNumber, 7);
    assert.equal(detail.communitySource, 'gitcode');
    assert.equal(
      characterMarketIssueUrl(detail.communitySource, 7),
      'https://gitcode.com/Playa-LimeA/LimeA-Characters/issues/7',
    );
    const comments = await market.comments({ ...input, page: 1 });
    assert.equal(comments.configured, true);
    assert.equal(comments.issueNumber, 7);
    assert.equal(comments.comments[0]?.text, 'GitCode 评论');
    assert.equal(await market.likes(input), null);
    source = 'github';
    const githubComments = await market.comments({ ...input, page: 1 });
    assert.equal(githubComments.issueNumber, 42);
    assert.equal(githubComments.comments[0]?.text, 'GitHub 评论');
  } finally {
    await f.close();
  }
});

test('单次操作固定同一来源，中途切换不影响清单与角色包', async () => {
  const f = await fixture();
  try {
    let reads = 0;
    const hosts: string[] = [];
    const market = createCharacterMarketService({
      library: f.library,
      source: async () => (++reads === 1 ? 'gitcode' : 'github'),
      fetch: async (url) => {
        const address = new URL(String(url));
        hosts.push(address.hostname);
        if (address.pathname.endsWith('community.json')) return new Response(null, { status: 404 });
        return new Response(
          address.pathname.endsWith('catalog.json')
            ? JSON.stringify(f.catalog)
            : new Uint8Array(f.archive),
        );
      },
    });
    await market.install({
      workId: 'honkai-star-rail',
      characterId: f.entry.id,
      sha256: f.entry.sha256,
    });
    assert.equal(reads, 1);
    assert.ok(hosts.every((host) => host === 'api.gitcode.com'));
  } finally {
    await f.close();
  }
});

test('下载源读取失败时按 GitHub 回退', async () => {
  const f = await fixture();
  try {
    const hosts: string[] = [];
    const market = createCharacterMarketService({
      library: f.library,
      source: async () => {
        throw new Error('settings unavailable');
      },
      fetch: async (url) => {
        const address = new URL(String(url));
        hosts.push(address.hostname);
        if (address.pathname.endsWith('community.json')) return new Response(null, { status: 404 });
        return new Response(
          address.pathname.endsWith('catalog.json')
            ? JSON.stringify(f.catalog)
            : new Uint8Array(f.archive),
        );
      },
    });
    assert.equal((await market.list())[0]!.characters[0]!.id, f.entry.id);
    assert.ok(hosts.every((host) => host === 'raw.githubusercontent.com'));
  } finally {
    await f.close();
  }
});

test('角色商店网络、超时与 HTTP 错误抛出带错误码的 CharacterMarketError', async () => {
  const f = await fixture();
  try {
    const httpError = createCharacterMarketService({
      library: f.library,
      fetch: async () => new Response(null, { status: 503 }),
    });
    await assert.rejects(
      httpError.list(),
      (error: unknown) =>
        error instanceof CharacterMarketError &&
        error.code === 'character-market-http-error' &&
        error.message === '角色商店请求失败 (503)',
    );

    const timeoutError = createCharacterMarketService({
      library: f.library,
      fetch: async () => {
        throw new DOMException('timed out', 'TimeoutError');
      },
    });
    await assert.rejects(
      timeoutError.list(),
      (error: unknown) =>
        error instanceof CharacterMarketError &&
        error.code === 'character-market-timeout' &&
        error.message === '角色商店请求超时',
    );

    const networkError = createCharacterMarketService({
      library: f.library,
      fetch: async () => {
        throw new TypeError('fetch failed', {
          cause: Object.assign(new Error('reset'), { code: 'ECONNRESET' }),
        });
      },
    });
    await assert.rejects(
      networkError.list(),
      (error: unknown) =>
        error instanceof CharacterMarketError &&
        error.code === 'character-market-network-error' &&
        error.message === '角色商店网络请求失败 (ECONNRESET)',
    );
  } finally {
    await f.close();
  }
});

test('清单收到响应头后区分空正文、读取超时、断流与超限', async () => {
  const f = await fixture();
  try {
    const list = (response: Response) =>
      createCharacterMarketService({ library: f.library, fetch: async () => response }).list();
    const interrupted = (error: Error) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"version":'));
          },
          pull(controller) {
            controller.error(error);
          },
        }),
      );
    for (const body of [null, '']) {
      await assert.rejects(list(new Response(body)), {
        code: 'character-market-invalid-data',
        message: '角色商店响应为空',
      });
    }
    for (const name of ['TimeoutError', 'AbortError']) {
      await assert.rejects(list(interrupted(new DOMException('timed out', name))), {
        code: 'character-market-timeout',
        message: '角色商店请求超时',
      });
    }
    const reset = new TypeError('terminated', { cause: { code: 'ECONNRESET' } });
    await assert.rejects(list(interrupted(reset)), {
      code: 'character-market-network-error',
      message: '角色商店网络请求失败 (ECONNRESET)',
    });
    await assert.rejects(list(new Response('x', { headers: { 'content-length': '1048577' } })), {
      code: 'character-market-response-too-large',
    });
  } finally {
    await f.close();
  }
});
