import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtemp, writeFile, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { createImageFiles } from '../filesystem/image-files.ts';
import {
  DEFAULT_IMAGE_REQUEST_POLICY,
  DEEPSEEK_IMAGE_REQUEST_POLICY,
} from '../../shared/contracts/image-policy.ts';

async function temporary(action: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'limea-raster-'));
  try {
    await action(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
const signal = () => new AbortController().signal;

test('复用 dsh 规范化：校正方向、移除元数据、缩放大图并保留透明度', async () =>
  temporary(async (root) => {
    const files = createImageFiles(join(root, 'saved'));
    const source = await sharp({
      create: {
        width: 3000,
        height: 2000,
        channels: 4,
        background: { r: 120, g: 80, b: 30, alpha: 0.4 },
      },
    })
      .png()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    await writeFile(join(root, 'source.png'), source);
    const saved = await files.capture('source.png', randomUUID(), {
      workspaceRoot: root,
      signal: signal(),
    });
    const duplicate = await files.capture('source.png', randomUUID(), {
      workspaceRoot: root,
      signal: signal(),
    });
    assert.equal(duplicate.sha256, saved.sha256);
    assert.notEqual(duplicate.imageRefId, saved.imageRefId);
    assert.deepEqual(await readdir(join(root, 'saved', 'objects', saved.sha256.slice(0, 2))), [
      `${saved.sha256}.bin`,
    ]);
    assert.deepEqual(saved.originalDimensions, { width: 2000, height: 3000 });
    assert.ok(saved.width! * saved.height! <= 2048 * 2048);
    assert.ok(saved.width! < saved.height!);
    const bytes = await files.load(saved, signal());
    const metadata = await sharp(bytes).metadata();
    assert.equal(metadata.hasAlpha, true);
    assert.equal(metadata.space, 'srgb');
    assert.equal(metadata.depth, 'uchar');
    assert.equal(metadata.orientation, undefined);
    assert.equal(metadata.icc, undefined);
    assert.equal(metadata.exif, undefined);
    assert.equal(metadata.pages ?? 1, 1);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), saved.sha256);
  }));

test('16 位 PNG 变成 8 位请求图片，畸形图片与尺寸炸弹在保存前拒绝', async () =>
  temporary(async (root) => {
    const files = createImageFiles(join(root, 'saved'));
    const source = await sharp({
      create: { width: 8, height: 5, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 0.5 } },
    })
      .toColourspace('rgb16')
      .png()
      .toBuffer();
    assert.equal((await sharp(source).metadata()).depth, 'ushort');
    await writeFile(join(root, 'sixteen.png'), source);
    const saved = await files.capture('sixteen.png', randomUUID(), {
      workspaceRoot: root,
      signal: signal(),
    });
    const result = await files.prepare(saved, DEFAULT_IMAGE_REQUEST_POLICY, signal());
    const metadata = await sharp(result.data).metadata();
    assert.equal(metadata.depth, 'uchar');
    assert.equal(metadata.hasAlpha, true);
    await writeFile(
      join(root, 'broken.png'),
      Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'),
    );
    await assert.rejects(
      files.capture('broken.png', randomUUID(), { workspaceRoot: root, signal: signal() }),
      { code: 'image-type-unsupported' },
    );
    await writeFile(
      join(root, 'wide.png'),
      await sharp({ create: { width: 8193, height: 1, channels: 3, background: 'white' } })
        .png()
        .toBuffer(),
    );
    await assert.rejects(
      files.capture('wide.png', randomUUID(), { workspaceRoot: root, signal: signal() }),
      { code: 'image-dimensions-exceeded' },
    );
  }));

test('请求版本按策略缓存，缓存损坏可重建，DeepSeek 使用独立尺寸目标', async () =>
  temporary(async (root) => {
    const directory = join(root, 'saved');
    const files = createImageFiles(directory);
    await writeFile(
      join(root, 'source.png'),
      await sharp({ create: { width: 2200, height: 1300, channels: 3, background: 'red' } })
        .png()
        .toBuffer(),
    );
    const saved = await files.capture('source.png', randomUUID(), {
      workspaceRoot: root,
      signal: signal(),
    });
    const target = { ...DEFAULT_IMAGE_REQUEST_POLICY, maxPixels: 100 * 100 };
    const first = await files.prepare(saved, target, signal());
    assert.ok(first.width * first.height <= 100 * 100);
    const hash = first.variantId.slice(7);
    const path = join(directory, 'request-images', hash.slice(0, 2), hash);
    assert.deepEqual(Buffer.from(await readFile(path)), Buffer.from(first.data));
    const reopened = createImageFiles(directory);
    const again = await reopened.prepare(saved, target, signal());
    assert.equal(again.variantId, first.variantId);
    assert.deepEqual(again.data, first.data);
    const damaged = Buffer.from(first.data);
    damaged[damaged.length - 1] ^= 1;
    await writeFile(path, damaged);
    const repaired = await reopened.prepare(saved, target, signal());
    assert.deepEqual(repaired.data, first.data);
    assert.deepEqual(Buffer.from(await readFile(path)), Buffer.from(first.data));
    const deepseek = await reopened.prepare(saved, DEEPSEEK_IMAGE_REQUEST_POLICY, signal());
    assert.notEqual(deepseek.variantId, first.variantId);
    assert.ok(Math.max(deepseek.width, deepseek.height) <= 4096);
    assert.deepEqual(
      await readdir(join(directory, 'request-images', hash.slice(0, 2))).then((items) =>
        items.filter((item) => item.endsWith('.tmp')),
      ),
      [],
    );
  }));
