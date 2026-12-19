import assert from 'node:assert/strict';
import {
  mkdir,
  mkdtemp,
  opendir,
  realpath,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createNameIndex, directoryBatches, matchNames } from '../../native/workspace-search.ts';
import { readBrowserDirectory } from './file-browser-io.ts';
import { createFileNameSearch } from './file-name-search.ts';
import { createFileSearch } from './file-search.ts';
import { searchGlob } from './glob-search.ts';
import { displaySearchPath, inspectSearchEntry } from './search-path.ts';

async function fixture() {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'limea-native-search-'));
  return { root, cleanup: () => rm(root, { recursive: true, force: true, maxRetries: 3 }) };
}

test('工作区遍历与原目录源的匹配、计数、排序、恰好达到上限和超限一致', async (t) => {
  const { root, cleanup } = await fixture();
  t.after(cleanup);
  const signal = new AbortController().signal;
  await mkdir(join(root, 'src'));
  await mkdir(join(root, '.git'));
  const files = ['src/文件😀.ts', 'src/文件1.tsx', 'src/.env', '.git/secret.ts', 'a.ts', 'z.md'];
  for (const file of files) {
    const path = join(root, file);
    await writeFile(path, '');
    await utimes(path, 1700000000, 1700000000);
  }
  await symlink(
    join(root, 'src'),
    join(root, 'linked'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  for (const pattern of ['**/*', '**/*.{ts,tsx}', 'src\\文件[1].*', '.*', '*.absent']) {
    for (const maximum of [7, 8]) {
      const expected = await searchGlob(
        { pattern },
        { signal },
        {
          root: async () => root,
          async *entries(_root, dir) {
            yield* await opendir(dir);
          },
          inspect: inspectSearchEntry,
          display: (path) => displaySearchPath(root, path),
        },
        { maxVisitedEntries: maximum },
      );
      const result = await createFileSearch({ maxVisitedEntries: maximum }).glob(
        { pattern },
        { signal, workspaceRoot: root },
      );
      assert.deepEqual(result, expected);
      assert.equal(result.scanComplete, maximum === 8);
      assert.equal(result.visitedEntries, maximum);
    }
  }
  const snapshot = await readBrowserDirectory(root, '.', signal);
  assert.equal(snapshot.kind, 'complete');
  assert.equal(snapshot.entries.find((entry) => entry.name === 'linked')?.kind, 'symlink');
  assert.equal(snapshot.entries.length, 5);
});

test('分批读取后取消会释放目录，扫描根改指链接时拒绝继续', async (t) => {
  const { root, cleanup } = await fixture();
  t.after(cleanup);
  const dir = join(root, 'dir');
  await mkdir(dir);
  for (let start = 0; start < 540; start += 30) {
    await Promise.all(
      Array.from({ length: 30 }, (_, i) => writeFile(join(dir, String(start + i)), '')),
    );
  }
  const controller = new AbortController();
  const batches = directoryBatches(dir, controller.signal);
  const first = await batches.next();
  if (!first.value) throw new Error('Missing directory batch');
  assert.equal(first.value.status, 'more');
  controller.abort();
  await assert.rejects(batches.next(), { name: 'AbortError' });
  await rename(dir, join(root, 'moved'));
  await symlink(join(root, 'moved'), dir, process.platform === 'win32' ? 'junction' : 'dir');
  const changed = directoryBatches(dir, new AbortController().signal);
  await assert.rejects(changed.next(), { code: 'path-changed' });
});

test('文件名排名保留 Unicode 大小写、UTF-16 顺序、路径匹配、范围和 200 项上限', async () => {
  const paths = [
    'x/x',
    'x/xFile',
    'x/fileX',
    'x/a',
    'X/other',
    '😀x',
    '\ue001\ue000x',
    'A/İX',
    'X/ΟΣ',
    'X/A💬.txt',
    'x/😀file',
    '资料/文档.TS',
    '资料/文档/test',
    ...Array.from({ length: 1024 }, (_, i) => 'nested/filEx' + (1024 - i)),
  ];
  const index = createNameIndex();
  const joined = paths.join('\0');
  index.append(joined, joined.toLowerCase());
  const signal = new AbortController().signal;
  for (const query of ['x', 'X', 'X/F', '文档', 'i\u0307x', 'ΟΣ', '😀', 'NESTED', 'missing']) {
    for (const scope of [undefined, '.', 'x', 'X']) {
      const lower = query.toLowerCase();
      const expected = paths
        .filter(
          (path) =>
            (!scope || scope === '.' || path.startsWith(scope + '/')) &&
            path.toLowerCase().includes(lower),
        )
        .map((path) => {
          const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
          const tier =
            name === lower ? 0 : name.startsWith(lower) ? 1 : name.includes(lower) ? 2 : 3;
          return { path, tier, pos: (tier === 3 ? path.toLowerCase() : name).indexOf(lower) };
        })
        .sort(
          (a, b) =>
            a.tier - b.tier ||
            a.pos - b.pos ||
            a.path.length - b.path.length ||
            (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
        )
        .slice(0, 200)
        .map(({ path }) => path);
      assert.deepEqual(await matchNames(index, query, scope, signal), expected);
    }
  }
  const controller = new AbortController();
  const cancelled = matchNames(index, 'file', '.', controller.signal);
  const other = matchNames(index, '文档', '.', signal);
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  assert.deepEqual(await other, ['资料/文档.TS', '资料/文档/test']);
});

test('缓存查询期间删除目录会标记过期并剔除已删路径，后续查询重新扫描', async (t) => {
  const { root, cleanup } = await fixture();
  const search = createFileNameSearch();
  t.after(async () => {
    await search.dispose();
    await cleanup();
  });
  const signal = new AbortController().signal;
  await mkdir(join(root, 'src'));
  await writeFile(join(root, 'src', 'foo.ts'), '');
  await writeFile(join(root, 'foo.ts'), '');
  const query = () => search.search('test', root, 'foo', undefined, signal);
  assert.deepEqual((await query()).results, ['foo.ts', 'src/foo.ts']);
  await rename(join(root, 'src'), join(root, 'renamed'));
  const pending = query();
  search.invalidate('test', 'src');
  const stale = await pending;
  assert.equal(stale.freshness, 'stale');
  assert.deepEqual(stale.results, ['foo.ts']);
  assert.deepEqual((await query()).results, ['foo.ts', 'renamed/foo.ts']);
  const pendingDispose = assert.rejects(query(), { code: 'cancelled' });
  await search.dispose();
  await pendingDispose;
  assert.equal(search.diagnostics().candidateBytes, 0);
});
