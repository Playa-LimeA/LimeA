import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import yazl from 'yazl';
import type { GameStore, SyncGameStore } from '../../application/ports/game-store.ts';
import { TEST_SCRIPT_RAW } from '../../application/games/mystery-script/test-script.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { createScriptLibrary } from './script-library.ts';

const migrationsDirectory = resolve('src/infrastructure/database/migrations');
const WEBP = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.alloc(4),
  Buffer.from('WEBPVP8 '),
  Buffer.alloc(16),
]);

function zip(files: Record<string, Buffer | string>): Promise<Buffer> {
  return new Promise((resolveZip, reject) => {
    const archive = new yazl.ZipFile();
    for (const [path, content] of Object.entries(files))
      archive.addBuffer(Buffer.isBuffer(content) ? content : Buffer.from(content), path);
    archive.end();
    const chunks: Buffer[] = [];
    archive.outputStream.on('data', (chunk: Buffer) => chunks.push(chunk));
    archive.outputStream.on('end', () => resolveZip(Buffer.concat(chunks)));
    archive.outputStream.on('error', reject);
  });
}

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

async function fixture(t: TestContext, fetcher?: typeof fetch) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-scripts-'));
  const database = await openDatabase({
    databasePath: join(directory, 'data.sqlite'),
    migrationsDirectory,
  });
  t.after(async () => {
    database.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  });
  const sync = database.store as unknown as SyncGameStore;
  const store = Object.fromEntries(
    (Object.keys(sync) as (keyof SyncGameStore)[]).map((key) => [
      key,
      async (...args: unknown[]) => (sync[key] as (...a: unknown[]) => unknown)(...args),
    ]),
  ) as unknown as GameStore;
  const root = join(directory, 'scripts');
  const library = createScriptLibrary({
    root,
    store,
    ...(fetcher ? { fetch: fetcher } : {}),
    source: async () => 'github',
  });
  await library.reconcile();
  return { library, root, directory, sync };
}

const scriptJson = (patch: Record<string, unknown> = {}) =>
  JSON.stringify({ ...structuredClone(TEST_SCRIPT_RAW), cover: 'assets/cover.webp', ...patch });

test('本地导入：校验通过后安装；结构错误、图片头不符、路径越界都拒绝', async (t) => {
  const f = await fixture(t);
  const good = await zip({ 'script.json': scriptJson(), 'assets/cover.webp': WEBP });
  const path = join(f.directory, 'good.limea-script');
  await writeFile(path, good);
  const installed = await f.library.importFile(path);
  assert.equal(installed.digest, sha(good));
  assert.equal(installed.cover, `limea-script://${sha(good)}/assets/cover.webp`);
  assert.equal((await f.library.list()).length, 1);
  assert.ok(await f.library.load(installed.scriptId, installed.digest));

  for (const files of [
    { 'script.json': scriptJson({ roles: [] }), 'assets/cover.webp': WEBP },
    { 'script.json': scriptJson(), 'assets/cover.webp': Buffer.from('not an image') },
    { 'script.json': scriptJson(), 'assets/cover.webp': WEBP, 'run.mjs': 'alert(1)' },
    { 'script.json': scriptJson({ ui: { entry: 'x' } }), 'assets/cover.webp': WEBP },
  ]) {
    const bad = join(f.directory, 'bad.limea-script');
    await writeFile(bad, await zip(files));
    await assert.rejects(f.library.importFile(bad), (error: { code?: string }) =>
      ['game-script-invalid', 'game-script-needs-newer-app'].includes(error.code ?? ''),
    );
  }
  assert.equal((await f.library.list()).length, 1);
  assert.deepEqual(await readdir(join(f.root, '.staging')).catch(() => []), []);
});

test('剧本库下载：摘要和清单不符时拒绝；更新后旧版本在被对局引用期间保留', async (t) => {
  const v1 = await zip({ 'script.json': scriptJson(), 'assets/cover.webp': WEBP });
  const v2 = await zip({
    'script.json': scriptJson({ version: '1.1.0' }),
    'assets/cover.webp': WEBP,
  });
  let current = { bytes: v1, version: '1.0.0', sha: sha(v1) };
  const fetcher = (async (url: string | URL) => {
    const href = String(url);
    if (href.includes('catalog.json'))
      return new Response(
        JSON.stringify({
          version: 1,
          scripts: [
            {
              id: 'org.limea.scripts.test',
              title: '测试本',
              author: 'LimeA',
              summary: '测试',
              version: current.version,
              format: 1,
              players: 4,
              genders: { female: 0, male: 0, any: 4 },
              durationMinutes: [20, 40],
              rating: 'general',
              archive: 'scenarios/test/test.limea-script',
              sha256: current.sha,
            },
          ],
        }),
      );
    return new Response(new Uint8Array(current.bytes));
  }) as typeof fetch;
  const f = await fixture(t, fetcher);
  const items = await f.library.catalog();
  assert.equal(items[0]!.installedVersion, null);
  await assert.rejects(f.library.install('org.limea.scripts.test', 'f'.repeat(64)));
  const first = await f.library.install('org.limea.scripts.test', sha(v1));
  // 一局已结束的对局引用 v1。
  f.sync.createGameMatch({
    matchId: 'm1',
    game: 'mystery-script',
    ruleVersion: 1,
    options: { script: { id: first.scriptId, digest: first.digest } },
    state: {},
    seats: [{ seatId: 'user', position: 0, kind: 'user', displayName: '我' }],
    now: 1,
  });
  current = { bytes: v2, version: '1.1.0', sha: sha(v2) };
  assert.equal((await f.library.catalog())[0]!.updateAvailable, true);
  await f.library.install('org.limea.scripts.test', sha(v2));
  await f.library.reconcile();
  const versions = await readdir(join(f.root, 'org.limea.scripts.test'));
  assert.deepEqual(versions.sort(), [sha(v1), sha(v2)].sort(), '被引用的旧版本保留');
  f.sync.deleteGameMatch('m1');
  // 中断的安装留下的无记录目录也一起清掉。
  await mkdir(join(f.root, 'org.limea.scripts.test', 'a'.repeat(64)), { recursive: true });
  await f.library.reconcile();
  assert.deepEqual(await readdir(join(f.root, 'org.limea.scripts.test')), [sha(v2)]);
  assert.equal((await f.library.list())[0]!.version, '1.1.0');
});
