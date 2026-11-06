import assert from 'node:assert/strict';
import test from 'node:test';
import { requireSharp } from '../../infrastructure/images/dsh/sharp.ts';
import { createPluginImageThumbnail, PLUGIN_IMAGE_MAX_BYTES } from './image-thumbnail.ts';

test('插件缩略图使用有界静态 WebP，保留比例且不放大小图', async () => {
  const sharp = requireSharp();
  for (const [width, height] of [
    [1600, 900],
    [900, 1600],
    [80, 40],
  ]) {
    const source = await sharp({ create: { width, height, channels: 3, background: '#cc5078' } })
      .png()
      .toBuffer();
    const url = await createPluginImageThumbnail(source);
    assert.ok(url?.startsWith('data:image/webp;base64,'));
    const bytes = Buffer.from(url.split(',')[1]!, 'base64');
    const metadata = await sharp(bytes).metadata();
    assert.equal(metadata.format, 'webp');
    assert.ok(metadata.width! <= Math.min(width!, 320));
    assert.ok(metadata.height! <= Math.min(height!, 180));
    assert.ok(bytes.length <= 128 * 1024);
    assert.ok(Math.abs(metadata.width! / metadata.height! - width! / height!) < 0.02);
  }
});
test('插件缩略图拒绝超限、损坏和矢量输入', async () => {
  assert.equal(await createPluginImageThumbnail(Buffer.alloc(0)), null);
  assert.equal(await createPluginImageThumbnail(Buffer.alloc(PLUGIN_IMAGE_MAX_BYTES + 1)), null);
  assert.equal(await createPluginImageThumbnail(Buffer.from('broken image')), null);
  assert.equal(
    await createPluginImageThumbnail(
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="red"/></svg>',
      ),
    ),
    null,
  );
  const tooManyPixels = await requireSharp()({
    create: { width: 8193, height: 8193, channels: 3, background: 'black' },
  })
    .png()
    .toBuffer();
  assert.equal(await createPluginImageThumbnail(tooManyPixels), null);
});
test('动图封面跳过开场黑帧并输出单张静态缩略图', async () => {
  const sharp = requireSharp();
  const frames = Buffer.concat([Buffer.alloc(16 * 16 * 3), Buffer.alloc(16 * 16 * 3, 200)]);
  const gif = await sharp(frames, { raw: { width: 16, height: 32, pageHeight: 16, channels: 3 } })
    .gif({ delay: [100, 100] })
    .toBuffer();
  assert.equal((await sharp(gif).metadata()).pages, 2);
  const result = await createPluginImageThumbnail(gif);
  assert.ok(result);
  const image = sharp(Buffer.from(result.split(',')[1]!, 'base64'));
  assert.ok((await image.stats()).channels.every((channel) => channel.mean > 150));
  assert.equal((await image.metadata()).pages ?? 1, 1);
});
