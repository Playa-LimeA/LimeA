import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import sharp from 'sharp';
import { createImageOutputFiles } from './image-output-files.ts';
import { canonicalWorkspace } from './workspace-path.ts';

async function fixture(t: TestContext) {
  const location = await mkdtemp(join(tmpdir(), 'limea-image-output-'));
  t.after(() => rm(location, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }));
  const root = join(location, 'workspace');
  const staging = join(location, 'staging');
  await mkdir(root);
  return {
    root: await canonicalWorkspace(root),
    staging,
    files: createImageOutputFiles(staging),
    signal: new AbortController().signal,
  };
}

test('默认 images 按需创建，原始分辨率保留，指定后缀与实际编码一致', async (t) => {
  const { root, files, signal } = await fixture(t);
  const execution = randomUUID();
  const source = await sharp({
    create: { width: 2400, height: 1800, channels: 3, background: '#123456' },
  })
    .png()
    .toBuffer();
  const target = await files.plan(root, execution);
  assert.equal(target.path, 'images/image-' + execution + '.png');
  const rawDigest = createHash('sha256').update(source).digest('hex');
  await files.stage(execution, source, signal);
  const prepared = await files.prepare(execution, rawDigest, target, signal);
  await files.write(target, prepared.bytes, signal);
  assert.deepEqual(await readFile(join(root, target.path)), source);
  assert.equal(await files.matches(target, prepared.digest, signal), true);
  assert.equal(await files.matches(target, '0'.repeat(64), signal), false);

  const custom = await files.plan(root, execution, 'images/海报.webp');
  const webp = await files.prepare(execution, rawDigest, custom, signal);
  await files.write(custom, webp.bytes, signal);
  const info = await sharp(await readFile(join(root, custom.path))).metadata();
  assert.equal(info.format, 'webp');
  assert.equal(info.width, 2400);
  assert.equal(info.height, 1800);
  await files.discard(execution);
  await assert.rejects(files.prepare(execution, rawDigest, custom, signal));
});

test('工作区可写入有效的长文件名', async (t) => {
  const { root, files, signal } = await fixture(t);
  const target = await files.plan(root, randomUUID(), 'a'.repeat(225) + '.png');
  const bytes = Buffer.from('fixture');
  await files.write(target, bytes, signal);
  assert.deepEqual(await readFile(join(root, target.path)), bytes);
  assert.deepEqual(await readdir(root), [target.path]);
});

test('转换带方向标记的照片时保留视觉朝向，同格式保存原始字节', async (t) => {
  const { root, files, signal } = await fixture(t);
  const id = randomUUID();
  const source = await sharp({
    create: { width: 80, height: 40, channels: 3, background: '#123456' },
  })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
  const digest = createHash('sha256').update(source).digest('hex');
  await files.stage(id, source, signal);
  const jpeg = await files.plan(root, id, 'photo.jpg');
  const png = await files.plan(root, id, 'photo.png');
  assert.deepEqual((await files.prepare(id, digest, jpeg, signal)).bytes, source);
  const output = await files.prepare(id, digest, png, signal);
  const { width, height, orientation } = await sharp(output.bytes).metadata();
  assert.deepEqual(
    { width, height, orientation },
    { width: 40, height: 80, orientation: undefined },
  );
});

test('启动时只清理私有暂存目录中识别出的临时文件和无主原图', async (t) => {
  const { staging, files, signal } = await fixture(t);
  const retained = randomUUID();
  const orphan = randomUUID();
  await files.stage(retained, Buffer.from('fixture'), signal);
  await files.stage(orphan, Buffer.from('fixture'), signal);
  const current = `.limea-${randomUUID()}.tmp`;
  const legacy = `.${retained}.bin.limea-${randomUUID()}.tmp`;
  const other = `.other.bin.limea-${randomUUID()}.tmp`;
  const directory = `.limea-${randomUUID()}.tmp`;
  await Promise.all([
    writeFile(join(staging, current), 'partial'),
    writeFile(join(staging, legacy), 'partial'),
    writeFile(join(staging, other), 'unrecognized'),
    mkdir(join(staging, directory)),
  ]);
  await files.prune(async (id) => id === retained);
  assert.deepEqual((await readdir(staging)).sort(), [retained + '.bin', other, directory].sort());
  assert.equal(await files.hasSource(retained), true);
  assert.equal(await files.hasSource(orphan), false);
});

test('不接受越界、现有文件和内部目录链接，提交前重验目录', async (t) => {
  const { root, files, signal } = await fixture(t);
  const id = randomUUID();
  for (const path of ['../outside.png', 'C:\\elsewhere.png', '/outside.png', 'bad:stream.png'])
    await assert.rejects(files.plan(root, id, path), { code: 'file-write-path-denied' });
  await assert.rejects(files.plan(root, id, 'missing/image.png'), { code: 'file-parent-missing' });
  await writeFile(join(root, 'occupied.png'), 'existing');
  await assert.rejects(files.plan(root, id, 'occupied.png'), { code: 'file-write-conflict' });
  await mkdir(join(root, 'regular'));
  await symlink(
    join(root, 'regular'),
    join(root, 'linked'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  await assert.rejects(files.plan(root, id, 'linked/image.png'), {
    code: 'file-write-path-denied',
  });

  const stale = await files.plan(root, id, 'regular/target.png');
  await rename(join(root, 'regular'), join(root, 'original'));
  await mkdir(join(root, 'regular'));
  await assert.rejects(files.write(stale, Buffer.from('image'), signal), {
    code: 'file-write-path-changed',
  });

  const target = await files.plan(root, id, 'exclusive.png');
  const writes = await Promise.allSettled([
    files.write(target, Buffer.from('first'), signal),
    files.write(target, Buffer.from('second'), signal),
  ]);
  assert.equal(writes.filter((result) => result.status === 'fulfilled').length, 1);
  const rejected = writes.find((result) => result.status === 'rejected');
  assert.equal(rejected?.reason.code, 'file-write-conflict');
  assert.match(await readFile(join(root, target.path), 'utf8'), /^(first|second)$/);
});
