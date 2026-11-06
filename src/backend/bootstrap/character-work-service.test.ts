import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { createCharacterWorkService } from './character-work-service.ts';
import { characterWorksSchema } from '../../shared/contracts/character-work.ts';

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
async function picture(color: string) {
  return sharp({ create: { width: 32, height: 32, channels: 3, background: color } })
    .webp()
    .toBuffer();
}
function registry(bytes: Uint8Array) {
  return {
    version: 1,
    works: [
      {
        id: 'new-work',
        name: '新作品',
        icon: { path: 'icons/new-work.webp', sha256: digest(bytes) },
      },
    ],
  };
}

test('新作品图标按声明读取、合并并发请求，重启断网继续使用持久缓存', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-work-icons-'));
  try {
    const bytes = await picture('#ddccaa');
    let downloads = 0;
    const fetcher: typeof fetch = async (url) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith('works.json')) return Response.json(registry(bytes));
      assert.ok(path.endsWith('icons/new-work.webp'));
      downloads++;
      return new Response(new Uint8Array(bytes));
    };
    const service = createCharacterWorkService({ cacheDirectory: directory, fetch: fetcher });
    const images = await Promise.all(
      Array.from({ length: 4 }, () => service.icon({ workId: 'new-work' })),
    );
    assert.match(images[0]!, /^data:image\/webp;base64,/);
    assert.ok(images.every((image) => image === images[0]));
    assert.equal(downloads, 1);
    const offline = createCharacterWorkService({
      cacheDirectory: directory,
      fetch: async () => {
        throw new Error('offline');
      },
    });
    assert.equal(await offline.icon({ workId: 'new-work' }), images[0]);
    assert.equal(await offline.icon({ workId: 'unknown-work' }), null);
  } finally {
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-work-icons-'))));
    await rm(directory, { recursive: true, force: true });
  }
});

test('作品资料按当前下载源读取', async () => {
  const bytes = await picture('#334455');
  const urls: string[] = [];
  const service = createCharacterWorkService({
    source: async () => 'gitcode',
    fetch: async (url) => {
      const address = new URL(String(url));
      urls.push(`${address.hostname}${address.pathname}`);
      return address.pathname.endsWith('works.json')
        ? Response.json(registry(bytes))
        : new Response(new Uint8Array(bytes));
    },
  });
  assert.match((await service.icon({ workId: 'new-work' }))!, /^data:image\/webp;base64,/);
  assert.ok(
    urls.every((url) =>
      url.startsWith('api.gitcode.com/api/v5/repos/Playa-LimeA/LimeA-Characters/raw/'),
    ),
  );
});

test('索引刷新后图标按新摘要更新，损坏索引不能覆盖已有资料', async () => {
  let bytes = await picture('#aabbcc');
  let invalid = false;
  const service = createCharacterWorkService({
    fetch: async (url) =>
      new URL(String(url)).pathname.endsWith('works.json')
        ? Response.json(
            invalid
              ? {
                  version: 1,
                  works: [
                    {
                      id: 'bad',
                      name: '坏索引',
                      icon: { path: '../secret', sha256: 'a'.repeat(64) },
                    },
                  ],
                }
              : registry(bytes),
          )
        : new Response(new Uint8Array(bytes)),
  });
  const first = await service.icon({ workId: 'new-work' });
  bytes = await picture('#bbccdd');
  await service.registry(true);
  assert.notEqual(await service.icon({ workId: 'new-work' }), first);
  invalid = true;
  assert.equal((await service.registry(true)).works[0]!.id, 'new-work');
});

test('摘要不符、超限图片与未知作品降级为通用图标，拒绝路径和重复标识', async () => {
  const bytes = await picture('#aabbcc');
  for (const response of [
    new Response('tampered'),
    new Response(new Uint8Array(bytes), { headers: { 'content-length': String(256 * 1024 + 1) } }),
  ]) {
    const service = createCharacterWorkService({
      fetch: async (url) =>
        new URL(String(url)).pathname.endsWith('works.json')
          ? Response.json(registry(bytes))
          : response,
    });
    assert.equal(await service.icon({ workId: 'new-work' }), null);
  }
  const index = registry(bytes);
  assert.equal(
    characterWorksSchema.safeParse({ ...index, works: [...index.works, ...index.works] }).success,
    false,
  );
  const service = createCharacterWorkService({
    fetch: async () => Response.json({ version: 1, works: [] }),
  });
  assert.equal(await service.icon({ workId: 'new-work' }), null);
  await assert.rejects(service.icon({ workId: '../escape' }));
});
