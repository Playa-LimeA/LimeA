import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { openPack, packHeader } from '../shared/games/limea-world/pack-format.ts';
import { worldPack, worldScripts } from '../shared/games/limea-world/pack-lock.ts';
import { createWorldSearch } from './world-search.ts';
import {
  indexedText,
  search,
  type SearchDocument,
} from '../ui/default/features/game-center/games/limea-world/internet/search.ts';
import { SearchClient } from '../ui/default/features/game-center/games/limea-world/internet/search-client.ts';

test('资源包要求精确长度和摘要，拒绝路径穿越、重复目录、越界和多余数据', async () => {
  const fixture = (names: [string, number][]) => {
    const bytes = Buffer.concat([packHeader(names), Buffer.from('hello')]);
    return {
      blob: new Blob([bytes]),
      expected: { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') },
    };
  };
  const { blob, expected } = fixture([['test/page.html', 5]]);
  const { files } = await openPack(blob, expected);
  assert.equal(await files.get('test/page.html')!.text(), 'hello');
  await assert.rejects(openPack(blob.slice(1), expected), /size/);
  await assert.rejects(openPack(new Blob([blob.slice(0, -1), '!']), expected), /hash/);
  for (const entries of [
    [['../x.svg', 5]],
    [
      ['a.svg', 2],
      ['a.svg', 3],
    ],
    [['a.svg', 6]],
    [['a.svg', 4]],
  ] as [string, number][][]) {
    const invalid = fixture(entries);
    await assert.rejects(openPack(invalid.blob, invalid.expected));
  }
});

const packFile = process.env.LIMEA_WORLD_PACK;
test(
  '每个站点都能用名称和域名找到，脚本与精确许可一致',
  { skip: !packFile && '指定 LIMEA_WORLD_PACK 可验证完整资源包' },
  async () => {
    const { files } = await openPack(new Blob([readFileSync(packFile!)]), worldPack);
    const sites: {
      id: string;
      host: string;
      name: string;
      category: string;
      labels: string[];
      description: string;
      title: string;
      body: string;
    }[] = JSON.parse(await files.get('directory.json')!.text());
    assert.equal(sites.length, worldPack.sites);
    const docs = await Promise.all(
      sites.map(async (info): Promise<SearchDocument> => {
        const page = await files.get('sites/' + info.id + '/index.html')!.text();
        const hash = worldScripts.find((hash) => page.includes('script-src ' + hash));
        assert.ok(hash);
        const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)];
        assert.equal(scripts.length, 1);
        assert.equal(
          hash,
          "'sha256-" + createHash('sha256').update(scripts[0]![1]!).digest('base64') + "'",
        );
        assert.ok(page.includes("form-action 'none'; script-src " + hash));
        return {
          title: info.name,
          siteName: info.host,
          aliases: [],
          labels: [info.category, ...info.labels],
          passages: [
            { author: '', body: info.description },
            { author: '', body: info.title + ' ' + info.body },
          ],
        };
      }),
    );
    const data = docs.map(indexedText);
    const run = createWorldSearch();
    const client = new SearchClient();
    const signal = new AbortController().signal;
    for (const doc of docs) {
      for (const q of [doc.title, doc.siteName]) {
        const rows = await client.lookup(data, q, run, signal);
        assert.ok(rows);
        const filtered = search(
          rows.map((id) => docs[id]!),
          q,
          (item) => item,
        );
        assert.deepEqual(
          filtered,
          search(docs, q, (item) => item),
          q,
        );
        assert.ok(
          filtered.some((hit) => hit.item === doc),
          q,
        );
        if (q === doc.title) assert.equal(filtered[0]?.item.title, doc.title);
      }
    }
  },
);

test('相邻双字仅给候选，保留跨字段、多词、单字、中英混输和同编号更新', async () => {
  const run = createWorldSearch();
  const client = new SearchClient();
  const signal = new AbortController().signal;
  const lookup = (docs: string[], q: string) => client.lookup(docs, q, run, signal);
  const first = ['青柠咖啡', 'deepseek 饼干🍪'];
  assert.deepEqual(await lookup(first, '啡'), [0]);
  assert.deepEqual(await lookup(first, 'ＤｅｅｐＳｅｅｋ饼干 🍪'), [1]);
  assert.deepEqual(await lookup([...first, '青柠🍪'], '青柠'), [0, 2]);
  assert.deepEqual(await lookup(['汽水', 'deepseek 饼干🍪'], '青柠'), []);
  assert.deepEqual(await lookup(['汽水', 'deepseek 饼干🍪'], '汽水'), [0]);
  const docs = [
    {
      title: '甲乙 乙丙',
      siteName: '论坛',
      aliases: [],
      labels: [],
      passages: [{ author: '', body: '' }],
    },
  ] satisfies SearchDocument[];
  const rows = await lookup(docs.map(indexedText), '甲乙丙');
  assert.deepEqual(rows, [0]);
  assert.deepEqual(
    search(docs, '甲乙丙', (d) => d),
    [],
  );
});

test('拒绝无效批次、跨窗口版本，失步后自动以新快照恢复，取消的排队查询不执行', async () => {
  const a = createWorldSearch();
  const b = createWorldSearch();
  const init = { ids: [0], texts: ['原存档'], version: '', terms: ['档'] };
  assert.equal(await a({ ...init, ids: [-1] }), null);
  assert.equal(await a({ ...init, texts: [] }), null);
  assert.equal(await a({ ...init, texts: ['x'.repeat(262145)] }), null);
  const ready = await a(init);
  assert.ok(ready);
  assert.equal(await b({ ...init, version: ready.version }), null);
  const client = new SearchClient();
  const signal = new AbortController().signal;
  const data = ['新存档'];
  assert.deepEqual(await client.lookup(data, '档', a, signal), [0]);
  assert.equal(await client.lookup(data, '档', b, signal), null);
  assert.deepEqual(await client.lookup(data, '新', b, signal), [0]);
  assert.deepEqual(await client.lookup(data, '原', b, signal), []);
  assert.equal(
    await client.lookup(data, '档', async () => assert.fail(), AbortSignal.abort()),
    null,
  );
  assert.equal(
    await client.lookup(
      data,
      '档',
      async () => {
        throw new Error('offline');
      },
      signal,
    ),
    null,
  );
  assert.deepEqual(await client.lookup(data, '档', b, signal), [0]);
});
