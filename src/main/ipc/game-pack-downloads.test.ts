import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile, open, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { gameCenterRequestSchema } from '../../shared/contracts/game-center.ts';
import { PLUGIN_MARKET_ROOTS } from '../../shared/contracts/plugin-market.ts';
import {
  optionalPacks,
  packChunkSize,
  type OptionalPack,
} from '../../shared/games/optional-packs.ts';
import { createGamePackDownloads } from './game-pack-downloads.ts';

const pack = 'compute-journey';
const target = optionalPacks[pack];
const download = (key: OptionalPack = pack) =>
  ({ op: 'game-pack-download', pack: key, requestId: randomUUID() }) as const;
const read = (key: OptionalPack = pack, offset = 0, length = 16) =>
  ({ op: 'game-pack-read', pack: key, offset, length, hash: optionalPacks[key].sha256 }) as const;
const manage = (
  action: 'verify' | 'discard' | 'remove' | 'choose' | 'status',
  key: OptionalPack = pack,
) => ({ op: 'game-pack-manage', action, pack: key }) as const;
const owner = new EventEmitter();
async function tmp(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'limea-resources-'));
  t.after(() => rm(root, { force: true, recursive: true, maxRetries: 4 }));
  const parent = join(root, 'chosen');
  await mkdir(parent);
  return { userData: root, choose: async () => parent };
}
const source = async () => 'github' as const;

test('谁是模王本地演出包不发起网络下载', async (t) => {
  let fetched = false;
  const service = createGamePackDownloads(source, {
    ...(await tmp(t)),
    fetcher: async () => {
      fetched = true;
      throw Error('unexpected network');
    },
  });
  assert.deepEqual(await service.request(owner, download('ai-wars')), {
    op: 'game-pack-download',
    result: 'failed',
  });
  assert.equal(fetched, false);
});

// With a zero high-water mark the second pull only happens after the first write has settled.
function stalledResponse(size: number) {
  const ready = Promise.withResolvers<void>();
  let sent = false;
  const response = new Response(
    new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (sent) {
            ready.resolve();
            return;
          }
          sent = true;
          controller.enqueue(new Uint8Array(size));
        },
      },
      { highWaterMark: 0 },
    ),
  );
  return { response, written: ready.promise };
}

test('资源通道只接受已知包、受限范围和固定操作，拒绝网址及任意目录', () => {
  for (const req of [read(), download(), manage('choose')]) {
    assert.ok(gameCenterRequestSchema.safeParse(req).success);
    for (const extra of [
      { pack: 'other' },
      { source: 'gitcode' },
      { url: 'https://example.org' },
      { path: '../escape' },
    ])
      assert.ok(!gameCenterRequestSchema.safeParse({ ...req, ...extra }).success);
  }
  for (const extra of [
    { offset: -1 },
    { offset: 0.2 },
    { length: packChunkSize + 1 },
    { length: 0 },
    { hash: '../escape' },
  ])
    assert.ok(!gameCenterRequestSchema.safeParse({ ...read(), ...extra }).success);
  assert.ok(!gameCenterRequestSchema.safeParse({ ...download(), requestId: 'xx' }).success);
});

test('暂停只接受当前窗口和请求号，任务释放后才返回，可清掉断点', async (t) => {
  const opts = await tmp(t),
    req = download();
  const { response, written } = stalledResponse(2304);
  const service = createGamePackDownloads(source, {
    ...opts,
    fetcher: async (url, init) => {
      assert.equal(url, PLUGIN_MARKET_ROOTS.github + 'game-packs/' + pack + '/' + target.file);
      assert.equal(init?.credentials, 'omit');
      assert.equal(init?.redirect, 'error');
      return response;
    },
  });
  const transfer = service.request(owner, req);
  const cancel = { op: 'game-pack-cancel', requestId: req.requestId, keep: true } as const;
  await service.request(new EventEmitter(), cancel);
  await service.request(owner, { ...cancel, requestId: randomUUID() });
  await assert.rejects(service.request(owner, download('limea-world')));
  await Promise.race([written, transfer]);
  await service.request(owner, cancel);
  assert.deepEqual(await transfer, { op: req.op, result: 'paused' });
  assert.equal(owner.listenerCount('destroyed'), 0);
  const reply = await service.request(owner, manage('status'));
  assert.ok(reply.op === 'game-pack-manage' && reply.status.partial === 2304);
  await assert.rejects(service.request(owner, manage('choose')));
  await assert.rejects(service.request(owner, read()));
  const clear = await service.request(owner, manage('discard'));
  assert.ok(clear.op === 'game-pack-manage' && clear.status.partial === 0);
});
test('导航、退出、明确取消和停流超时都有收尾，只有取消删除已下载数据', async (t) => {
  const opts = await tmp(t);
  for (const reason of ['destroyed', 'did-start-loading', 'dispose', 'timeout', 'cancel']) {
    const request = download();
    const { response, written } = stalledResponse(5000);
    const service = createGamePackDownloads(source, {
      ...opts,
      idleMs: reason === 'timeout' ? 60 : 3000,
      fetcher: async () => response,
    });
    const result = service.request(owner, request);
    await Promise.race([written, result]);
    if (reason === 'dispose') await service.dispose();
    else if (reason === 'cancel')
      await service.request(owner, {
        op: 'game-pack-cancel',
        requestId: request.requestId,
        keep: false,
      });
    else if (reason !== 'timeout') owner.emit(reason);
    assert.deepEqual(await result, {
      op: request.op,
      result: reason === 'cancel' ? 'cancelled' : reason === 'timeout' ? 'failed' : 'paused',
    });
    const status = await service.request(owner, manage('status'));
    assert.ok(status.op === 'game-pack-manage');
    assert.equal(status.status.partial, reason === 'cancel' ? 0 : 5000);
    assert.equal(owner.listenerCount('did-start-loading'), 0);
  }
});
test('截断可恢复，错误续传范围、超长响应和摘要不符不能安装', async (t) => {
  const opts = await tmp(t);
  const responses = [
    new Response(new Uint8Array(51)),
    new Response(new Uint8Array(40), {
      status: 206,
      headers: { 'Content-Range': 'bytes 0-39/40' },
    }),
    new Response(new Uint8Array(20), { headers: { 'content-length': '22' } }),
    new Response(new Uint8Array(target.bytes + 1)),
    new Response(new Uint8Array(target.bytes)),
  ];
  const service = createGamePackDownloads(source, {
    ...opts,
    fetcher: async () => responses.shift()!,
  });
  for (const partial of [51, 51, 51, 0, 0]) {
    const result = await service.request(owner, download());
    assert.deepEqual(result, { op: 'game-pack-download', result: 'failed' });
    const reply = await service.request(owner, manage('status'));
    assert.ok(reply.op === 'game-pack-manage');
    assert.equal(reply.status.partial, partial);
    assert.equal(reply.status.installed.length, 0);
  }
});
test('拒绝资源目录链接，卸载不影响相邻文件', async (t) => {
  const opts = await tmp(t);
  const service = createGamePackDownloads(source, opts);
  const status = await service.request(owner, manage('choose'));
  assert.ok(status.op === 'game-pack-manage');
  const dir = status.status.directory;
  const outside = join(opts.userData, 'untouched');
  await mkdir(outside);
  await writeFile(join(outside, target.sha256 + '.part'), 'safe');
  await rm(dir, { recursive: true });
  await symlink(outside, dir, 'junction');
  await assert.rejects(service.request(owner, manage('remove')));
  assert.equal(await readFile(join(outside, target.sha256 + '.part'), 'utf8'), 'safe');
});
for (const [key, env] of [
  ['compute-journey', process.env.LIMEA_JOURNEY_PACK],
  ['limea-world', process.env.LIMEA_WORLD_PACK],
] as const) {
  const spec = optionalPacks[key];
  const file = env ?? join('LimeA-Plugins', 'marketplace', 'game-packs', key, spec.file);
  test(
    key + ' 实包续传、换源、重启、分段读取、修复、导入和卸载',
    { skip: !existsSync(file) },
    async (t) => {
      const opts = await tmp(t),
        raw = await readFile(file);
      if (raw.length !== spec.bytes) {
        t.skip('只验证当前发布版');
        return;
      }
      const half = 1234567;
      const first = createGamePackDownloads(source, {
        ...opts,
        fetcher: async () => new Response(raw.subarray(0, half)),
      });
      const location = await first.request(owner, manage('choose', key));
      assert.ok(location.op === 'game-pack-manage');
      const dir = location.status.directory;
      assert.ok(dir.startsWith(await opts.choose()));
      await writeFile(join(dir, 'unrelated'), 'user data');
      assert.deepEqual(await first.request(owner, download(key)), {
        op: 'game-pack-download',
        result: 'failed',
      });
      await first.dispose();
      let attempts = 0;
      const service = createGamePackDownloads(async () => 'gitcode', {
        ...opts,
        fetcher: async (url, init) => {
          assert.equal(url, PLUGIN_MARKET_ROOTS.gitcode + 'game-packs/' + key + '/' + spec.file);
          const range = new Headers(init?.headers).get('Range');
          if (!attempts++) {
            assert.equal(range, 'bytes=' + half + '-');
            return new Response(raw.subarray(half), {
              status: 206,
              headers: { 'Content-Range': `bytes ${half}-${spec.bytes - 1}/${spec.bytes}` },
            });
          }
          if (attempts === 2) return new Response(new Uint8Array(raw.length));
          return new Response(raw);
        },
      });
      const req = download(key),
        progress: number[] = [];
      assert.deepEqual(await service.request(owner, req, (e) => progress.push(e.received)), {
        op: req.op,
        result: 'installed',
      });
      assert.equal(progress[0], half);
      assert.equal(progress.at(-1), spec.bytes);
      const get = async () => {
        const reply = await service.request(owner, read(key, half - 3, 250));
        assert.ok(reply.op === 'game-pack-read');
        assert.ok(raw.subarray(half - 3, half + 247).equals(Buffer.from(reply.bytes)));
      };
      await get();
      await assert.rejects(service.request(owner, read(key, spec.bytes - 1, 2)));
      const old = await service.request(owner, download(key));
      assert.deepEqual(old, { op: req.op, result: 'failed' });
      await get();
      const disk = join(dir, spec.sha256 + '.pack');
      const damaged = await open(disk, 'r+');
      try {
        await damaged.write(Uint8Array.of(raw[5]! ^ 255), 0, 1, 5);
      } finally {
        await damaged.close();
      }
      const integrity = await service.request(owner, manage('verify', key));
      assert.ok(integrity.op === 'game-pack-manage' && integrity.valid === false);
      await assert.rejects(get());
      await writeFile(join(dir, spec.sha256 + '.part'), raw.subarray(0, 800));
      assert.deepEqual(await service.request(owner, download(key)), {
        op: req.op,
        result: 'installed',
      });
      await get();
      await service.request(owner, manage('remove', key));
      const local = { op: 'game-pack-import', pack: key, hash: spec.sha256 } as const;
      for (let offset = 0; offset < spec.bytes; offset += packChunkSize) {
        const bytes = Uint8Array.from(raw.subarray(offset, offset + packChunkSize)).buffer;
        const reply = await service.request(owner, { ...local, offset, bytes });
        assert.ok(
          reply.op === 'game-pack-import' &&
            reply.done === (offset + bytes.byteLength === spec.bytes),
        );
      }
      await get();
      await service.request(owner, manage('remove', key));
      await assert.rejects(get());
      assert.equal(await readFile(join(dir, 'unrelated'), 'utf8'), 'user data');
    },
  );
}
