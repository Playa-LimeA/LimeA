import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { gameCenterRequestSchema } from '../../shared/contracts/game-center.ts';
import { optionalPacks } from '../../shared/games/optional-packs.ts';
import { createGamePackDownloads } from './game-pack-downloads.ts';

const read = (offset = 0, requestId: string = randomUUID()) =>
  ({
    op: 'game-pack-read',
    requestId,
    offset,
    pack: 'compute-journey',
  }) as const;

test('资源下载只接受已知游戏，拒绝路径、地址、指定源和非法偏移', () => {
  const req = read();
  assert.ok(gameCenterRequestSchema.safeParse(req).success);
  for (const item of [
    { pack: 'other' },
    { path: 'a' },
    { url: 'https://example.org' },
    { source: 'github' },
    { offset: -1 },
    { offset: 0.5 },
    { requestId: 'a' },
  ])
    assert.equal(gameCenterRequestSchema.safeParse({ ...req, ...item }).success, false);
});

test('单个任务固定下载源，限制调用窗口、请求编号和下一块偏移，关闭后可切换源', async () => {
  const owner = new EventEmitter();
  let source: 'github' | 'gitcode' = 'github';
  const calls: string[] = [];
  const service = createGamePackDownloads(
    async () => source,
    async (url, init) => {
      calls.push(String(url));
      assert.equal(init?.redirect, 'error');
      assert.equal(init?.credentials, 'omit');
      return new Response(new Uint8Array(1200000));
    },
  );
  try {
    const req = read();
    const first = await service.request(owner, req);
    assert.ok(first.op === 'game-pack-read' && !first.done && first.source === 'github');
    const offset = first.bytes.byteLength;
    assert.equal(offset, 524288);
    const next = read(offset, req.requestId);
    await assert.rejects(service.request(new EventEmitter(), next));
    await assert.rejects(service.request(owner, read()));
    await assert.rejects(service.request(owner, req));
    await assert.rejects(service.request(owner, { ...next, pack: 'limea-world' }));
    source = 'gitcode';
    const second = await service.request(owner, next);
    assert.ok(second.op === 'game-pack-read' && second.source === 'github');
    owner.emit('destroyed');
    assert.equal(owner.listenerCount('render-process-gone'), 0);
    await assert.rejects(service.request(owner, next));
    const world = await service.request(new EventEmitter(), { ...read(), pack: 'limea-world' });
    assert.ok(world.op === 'game-pack-read' && world.source === 'gitcode');
    assert.deepEqual(calls, [
      'https://raw.githubusercontent.com/Playa-LimeA/LimeA-Plugins/main/game-packs/compute-journey/' +
        optionalPacks['compute-journey'].file,
      'https://api.gitcode.com/api/v5/repos/Playa-LimeA/LimeA-Plugins/raw/game-packs/limea-world/' +
        optionalPacks['limea-world'].file,
    ]);
  } finally {
    service.dispose();
  }
});

test('读取偏好期间可取消，迟到请求不会启动网络或覆盖下一次任务', async () => {
  const owner = new EventEmitter();
  const delayed = Promise.withResolvers<'github'>();
  let waits = true,
    calls = 0;
  const service = createGamePackDownloads(
    async () => (waits ? delayed.promise : 'github'),
    async () => {
      calls++;
      return new Response(new Uint8Array(700000));
    },
  );
  try {
    const req = read();
    const current = service.request(owner, req);
    await assert.rejects(service.request(owner, req));
    await service.request(owner, { op: 'game-pack-cancel', requestId: req.requestId });
    waits = false;
    const later = read();
    await service.request(owner, later);
    delayed.resolve('github');
    await assert.rejects(current);
    assert.equal(calls, 1);
    owner.emit('render-process-gone');
    assert.equal(owner.listenerCount('destroyed'), 0);
  } finally {
    service.dispose();
  }
});

test('拒绝重定向、错误长度、短包、同长度坏包和超量流，每次失败都可重试', async () => {
  const owner = new EventEmitter();
  const size = optionalPacks['compute-journey'].bytes;
  const responses = [
    () => new Response(null, { status: 302 }),
    () => new Response('x', { headers: { 'content-length': String(size + 1) } }),
    () => new Response(new Uint8Array(1)),
    () => new Response(new Uint8Array(size)),
    () => new Response(new Uint8Array(size + 1)),
  ];
  const service = createGamePackDownloads(
    async () => 'github',
    async () => responses.shift()!(),
  );
  try {
    for (const cause of [/response/, /response/, /content/, /content/, /Oversized/]) {
      const id = randomUUID();
      await assert.rejects(async () => {
        let offset = 0;
        for (;;) {
          const reply = await service.request(owner, read(offset, id));
          assert.ok(reply.op === 'game-pack-read' && !reply.done);
          offset += reply.bytes.byteLength;
        }
      }, cause);
      assert.equal(owner.listenerCount('destroyed'), 0);
    }
  } finally {
    service.dispose();
  }
});

for (const [pack, file] of [
  ['compute-journey', process.env.LIMEA_JOURNEY_PACK],
  ['limea-world', process.env.LIMEA_WORLD_PACK],
] as const) {
  test(pack + ' 实包最后一块通过校验才完成', { skip: !file }, async (t) => {
    const src = await readFile(file!);
    if (src.byteLength !== optionalPacks[pack].bytes) {
      t.skip('兼容旧包不作为当前下载目标');
      return;
    }
    const service = createGamePackDownloads(
      async () => 'github',
      async () => new Response(src),
    );
    const owner = new EventEmitter(),
      id = randomUUID();
    try {
      let offset = 0;
      while (offset < src.length) {
        const reply = await service.request(owner, { ...read(offset, id), pack });
        assert.ok(reply.op === 'game-pack-read');
        const part = Buffer.from(reply.bytes);
        assert.ok(part.length > 0 && part.length <= 524288);
        assert.ok(src.subarray(offset, offset + part.length).equals(part));
        offset += part.length;
        assert.equal(reply.done, offset === src.length);
      }
      assert.equal(owner.listenerCount('destroyed'), 0);
    } finally {
      service.dispose();
    }
  });
}
