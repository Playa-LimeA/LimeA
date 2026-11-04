import assert from 'node:assert/strict';
import test from 'node:test';
import { formatBrowserReading, type ReadingNode, type ReadingSnapshot } from './browser-reading.ts';
import { browserToolSchemas } from '../../shared/contracts/browser.ts';
import { parseToolResult } from '../../shared/contracts/tools/tool.ts';
import { BrowserReadingCache, READING_CACHE_LIMITS } from './browser-reading-cache.ts';

const node = (
  id: string,
  role: string,
  parentId?: string,
  extra: Partial<ReadingNode> = {},
): ReadingNode => ({ id, role, parentId, ref: id, frameId: 'main', ...extra });
const snapshot: ReadingSnapshot = {
  nodes: [
    node('doc', 'document'),
    node('main', 'main', 'doc'),
    node('section', 'region', 'main', { name: 'Article' }),
    node('heading', 'heading', 'section', { name: 'News', states: { level: 2 } }),
    node('paragraph', 'paragraph', 'section', { text: 'DETAILED BODY' }),
    node('list', 'list', 'section'),
    node('item', 'listitem', 'list'),
    node('link', 'link', 'item', { name: 'More', url: 'https://example.test/' }),
    node('other', 'complementary', 'doc', { name: 'Unrelated' }),
  ],
  frames: [{ frameId: 'main', url: 'https://example.test/', authorized: true }],
  limitations: [],
};
type Tree = ReadingNode & {
  children?: Tree[];
  context?: boolean;
  part?: { index: number; total: number };
};
const flatten = (tree: Tree[]): Tree[] =>
  tree.flatMap((entry) => [entry, ...flatten(entry.children ?? [])]);
const output = (query = {}, source = snapshot) =>
  JSON.parse(formatBrowserReading(source, query).content);

test('overview preserves meaningful hierarchy and control states without dumping body text', () => {
  const result = output();
  assert.equal(result.mode, 'overview');
  assert.equal(result.tree[0].children[0].children[0].role, 'region');
  const region = result.tree[0].children[0].children[0];
  assert.equal(region.children[0].states.level, 2);
  assert.equal(region.children[1].role, 'list');
  assert.equal(region.children[1].context, true);
  assert.equal(region.children[1].children[0].children[0].ref, 'link');
  assert.ok(result.omittedNodes > 0);
  assert.ok(!JSON.stringify(result).includes('DETAILED BODY'));
  assert.ok(formatBrowserReading(snapshot).refs.has('section'));
});

test('text and region expand omitted content with an exact subtree boundary', () => {
  assert.ok(JSON.stringify(output({ mode: 'text' })).includes('DETAILED BODY'));
  const result = output({ mode: 'region', ref: 'section' });
  assert.equal(result.tree.length, 1);
  assert.equal(result.tree[0].id, 'section');
  assert.ok(JSON.stringify(result).includes('DETAILED BODY'));
  assert.ok(!JSON.stringify(result.tree).includes('Unrelated'));
  assert.throws(() => output({ mode: 'region', ref: 'missing' }), /element-missing/);
  assert.throws(
    () => output({ mode: 'region', ref: 'section', frameId: 'other' }),
    /frame-mismatch/,
  );
});

test('pagination reconstructs complete multilingual escaped text, repeating ancestors only as context', () => {
  const text = '正文\\"\n🪷'.repeat(2600);
  const source: ReadingSnapshot = {
    ...snapshot,
    nodes: [
      node('doc', 'document'),
      node('body', 'main', 'doc'),
      node('p', 'paragraph', 'body', { text }),
    ],
  };
  let offset = 0;
  const parts: Tree[] = [];
  for (let count = 0; count < 100; count++) {
    const formatted = formatBrowserReading(source, { mode: 'text', offset, limit: 3 });
    const result = JSON.parse(formatted.content);
    const parsed = parseToolResult('BrowserRead', {
      type: 'browser',
      action: 'read',
      outcome: 'completed',
      observationId: 'observation',
      content: formatted.content,
    });
    assert.ok(new TextEncoder().encode(JSON.stringify(parsed)).byteLength < 30000);
    assert.ok(!/[\uD800-\uDBFF]$/.test(flatten(result.tree).at(-1)?.text ?? ''));
    parts.push(...flatten(result.tree).filter((entry) => entry.id === 'p' && !entry.context));
    if (result.page.nextOffset === null) break;
    assert.ok(result.page.nextOffset > offset);
    offset = result.page.nextOffset;
  }
  assert.equal(parts.map((part) => part.text).join(''), text);
  assert.deepEqual(
    parts.map((part) => part.part?.index),
    parts.map((_, i) => i),
  );
});

test('overview continues late controls and reports hidden text instead of silently losing it', () => {
  const source: ReadingSnapshot = {
    ...snapshot,
    nodes: [
      node('doc', 'document'),
      ...Array.from({ length: 400 }, (_, i) =>
        node(`b${i}`, 'button', 'doc', { name: `Button ${i}` }),
      ),
      node('long', 'heading', 'doc', { name: '长标题'.repeat(300) }),
    ],
  };
  const collected: Tree[] = [];
  let offset = 0;
  while (true) {
    const result = output({ offset }, source);
    collected.push(...flatten(result.tree).filter((entry) => !entry.context));
    if (result.page.nextOffset === null) break;
    assert.ok(result.page.nextOffset > offset);
    offset = result.page.nextOffset;
  }
  assert.equal(collected.length, 402);
  assert.ok(collected.some((entry) => entry.ref === 'b399'));
  const details = output({ mode: 'region', ref: 'long' }, source);
  assert.equal(details.tree[0].name, source.nodes.at(-1)!.name);
});

test('frame filtering cannot reintroduce ancestors or content from another frame', () => {
  const source: ReadingSnapshot = {
    ...snapshot,
    nodes: [
      ...snapshot.nodes,
      node('childdoc', 'document', undefined, { frameId: 'child' }),
      node('child', 'button', 'childdoc', { frameId: 'child', name: 'Child control' }),
    ],
    limitations: ['snapshot-depth-limit:40'],
  };
  const result = output({ frameId: 'child' }, source);
  assert.deepEqual(
    flatten(result.tree).map((entry) => entry.id),
    ['childdoc', 'child'],
  );
  assert.deepEqual(result.limitations, source.limitations);
});

test('deep context and a large single field still make bounded paging progress', () => {
  const nodes = [node('doc', 'document')];
  for (let i = 0; i < 39; i++)
    nodes.push(
      node(`n${i}`, 'generic', nodes.at(-1)!.id, {
        name: '复杂区域'.repeat(150),
        url: 'https://example.test/' + '多'.repeat(1000),
      }),
    );
  nodes.push(
    node('last', 'heading', nodes.at(-1)!.id, {
      name: '終'.repeat(30000),
      text: '文'.repeat(1000),
      url: 'https://example.test/' + '长'.repeat(1000),
    }),
  );
  const source = {
    ...snapshot,
    nodes: nodes.map((entry) => ({
      ...entry,
      frameId: '00000000-0000-0000-0000-000000000000',
      ref: `f1000e1000${entry.id}`,
    })),
  };
  const result = output({ mode: 'overview', offset: 1 }, source);
  assert.ok(result.page.returned > 0);
  assert.ok(new TextEncoder().encode(JSON.stringify(result)).byteLength < 12000);
});

test('read schema preserves old calls and rejects invalid continuation or unbound regions', () => {
  const schema = browserToolSchemas.BrowserRead;
  assert.deepEqual(schema.parse({ pageId: 'page' }), { pageId: 'page' });
  for (const input of [
    { mode: 'region' },
    { ref: 'e1' },
    { offset: 1 },
    { offset: -1 },
    { limit: 101 },
    { mode: 'css' },
  ])
    assert.equal(schema.safeParse({ pageId: 'page', ...input }).success, false);
  assert.equal(
    schema.safeParse({ pageId: 'page', observationId: 'o', mode: 'region', ref: 'e1', offset: 2 })
      .success,
    true,
  );
});

test('role/name filters search all captured nodes, combine literally and retain only contextual ancestors', () => {
  const source = {
    ...snapshot,
    nodes: [
      ...snapshot.nodes,
      node('button', 'button', 'main', { name: 'API console' }),
      node('api', 'link', 'section', { name: 'api documentation' }),
      node('literal', 'button', 'main', { name: 'API.* literal' }),
    ],
  };
  const result = output({ roles: ['LINK', 'button'], nameContains: 'aPi', limit: 1 }, source);
  assert.equal(result.matchedNodes, 3);
  assert.equal(result.page.total, 3);
  assert.deepEqual(
    flatten(result.tree)
      .filter((n) => !n.context)
      .map((n) => n.id),
    ['button'],
  );
  assert.ok(flatten(result.tree).some((n) => n.role === 'main' && n.context));
  const next = output(
    { roles: ['link', 'button'], nameContains: 'API', offset: result.page.nextOffset },
    source,
  );
  assert.deepEqual(
    flatten(next.tree)
      .filter((n) => !n.context)
      .map((n) => n.id),
    ['api', 'literal'],
  );
  assert.equal(output({ roles: ['paragraph'] }, source).matchedNodes, 1);
  assert.equal(output({ nameContains: 'API.*' }, source).matchedNodes, 1);
  assert.equal(output({ nameContains: 'DETAILED BODY' }, source).matchedNodes, 0);
  assert.equal(
    output({ mode: 'region', ref: 'section', roles: ['button'] }, source).matchedNodes,
    0,
  );
  for (const input of [
    { roles: [] },
    { roles: [''] },
    { roles: Array(17).fill('link') },
    { nameContains: '' },
  ])
    assert.equal(
      browserToolSchemas.BrowserRead.safeParse({ pageId: 'page', ...input }).success,
      false,
    );
});

test('retained readings have independent references, bounded FIFO capacity, and non-renewing expiry', () => {
  let time = 1000;
  const cache = new BrowserReadingCache(() => time);
  const old = cache.put('old', snapshot)!;
  old.refs.add('section');
  time++;
  const current = cache.put('current', snapshot)!;
  assert.equal(current.refs.has('section'), false);
  cache.put('third', snapshot);
  assert.equal(cache.get('old'), old);
  cache.put('fourth', snapshot);
  assert.equal(cache.get('old'), undefined);
  assert.equal(cache.values().length, 3);
  time = current.expiresAt - 1;
  assert.equal(cache.get('current'), current);
  time++;
  assert.equal(cache.get('current'), undefined);
  cache.put('last', snapshot);
  cache.clear();
  assert.equal(cache.get('last'), undefined);
});

test('retained readings enforce the encoded byte budget and refuse an oversized single snapshot', () => {
  const cache = new BrowserReadingCache();
  const large = {
    ...snapshot,
    nodes: [node('text', 'paragraph', undefined, { text: '中'.repeat(550000) })],
  };
  cache.put('a', large);
  cache.put('b', large);
  assert.equal(cache.get('a'), undefined);
  assert.ok(
    cache.values().reduce((sum, value) => sum + value.bytes, 0) <= READING_CACHE_LIMITS.bytes,
  );
  assert.equal(
    cache.put('huge', {
      ...large,
      nodes: [node('t', 'text', undefined, { text: '中'.repeat(READING_CACHE_LIMITS.bytes) })],
    }),
    undefined,
  );
  assert.ok(cache.get('b'));
});
