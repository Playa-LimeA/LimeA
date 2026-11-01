import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { ZipFile } from 'yazl';
import {
  readCharacterArchive,
  writeCharacterArchive,
  inspectCharacterFiles,
  safeCharacterPath,
} from './character-card.ts';

test('作品扩展随角色卡导入导出，旧卡继续可用且作品资料不注入模型', async () => {
  const manifest = {
    format: 'limea-character',
    formatVersion: 1,
    id: 'test.work',
    version: '1.0.0',
    name: '角色',
    extensions: { 'limea.work': { id: 'new-work', name: '新作品' } },
  };
  const files = new Map([['character.json', Buffer.from(JSON.stringify(manifest))]]);
  const result = await inspectCharacterFiles(
    await readCharacterArchive(await writeCharacterArchive(files)),
  );
  assert.deepEqual(result.summary.work, { id: 'new-work', name: '新作品' });
  assert.equal(JSON.stringify(result.runtime).includes('新作品'), false);
  files.set('character.json', Buffer.from(JSON.stringify({ ...manifest, extensions: {} })));
  assert.equal((await inspectCharacterFiles(files)).summary.work, undefined);
  files.set(
    'character.json',
    Buffer.from(
      JSON.stringify({
        ...manifest,
        extensions: { 'limea.work': { id: '../escape', name: '无效' } },
      }),
    ),
  );
  await assert.rejects(inspectCharacterFiles(files), /作品声明无效/);
});

test('character card roundtrip preserves originals and derives square avatar and 3:4 cover', async () => {
  const image = await sharp({
    create: { width: 600, height: 900, channels: 3, background: '#ddeeff' },
  })
    .jpeg()
    .toBuffer();
  const manifest = {
    format: 'limea-character',
    formatVersion: 1,
    id: 'test.cyrene',
    version: '1.0.0',
    name: '昔涟',
    files: [
      { path: 'soul.md', role: 'soul' },
      { path: 'world.md', role: 'worldbook' },
      { path: 'avatar.jpg', role: 'avatar' },
      { path: 'cover.jpg', role: 'cover' },
    ],
  };
  const files = new Map([
    ['character.json', Buffer.from(JSON.stringify(manifest))],
    ['soul.md', Buffer.from('人设')],
    ['world.md', Buffer.from('## A\n- id: a\n- 触发词: 星穹\n- 内容: 正文')],
    ['avatar.jpg', image],
    ['cover.jpg', image],
  ]);
  const unpacked = await readCharacterArchive(await writeCharacterArchive(files));
  for (const [path, bytes] of files) assert.deepEqual(unpacked.get(path), bytes);
  const card = await inspectCharacterFiles(unpacked);
  assert.equal(card.runtime.soul, '人设');
  assert.equal(card.runtime.worldbook[0]!.id, 'a');
  assert.equal(card.summary.avatar?.kind, 'image');
  const avatar = card.summary.avatar;
  assert.ok(avatar?.kind === 'image');
  const avatarMetadata = await sharp(
    Buffer.from(avatar.dataUrl.split(',')[1]!, 'base64'),
  ).metadata();
  assert.equal(avatarMetadata.width, avatarMetadata.height);
  const coverMetadata = await sharp(
    Buffer.from(card.summary.cover!.split(',')[1]!, 'base64'),
  ).metadata();
  assert.equal(coverMetadata.width! / coverMetadata.height!, 3 / 4);
  const broken = new Map(unpacked);
  broken.delete('soul.md');
  await assert.rejects(inspectCharacterFiles(broken), /缺少声明/);
});

test('新清单按声明顺序加载多个固定提示词与世界书，并拒绝歧义声明', async () => {
  const manifest = {
    format: 'limea-character',
    formatVersion: 1,
    id: 'test.multi',
    version: '1.0.0',
    name: '多文件',
    prompts: {
      fixed: ['prompts/b.md', 'prompts/a.md'],
      worldbooks: ['world/one.md', 'world/two.md'],
    },
  };
  const original = new Map([
    ['character.json', Buffer.from(JSON.stringify(manifest))],
    ['prompts/a.md', Buffer.from('身份')],
    ['world/two.md', Buffer.from('## B\n- id: b\n- 触发词: 记忆\n- 内容: 记忆正文')],
    ['prompts/b.md', Buffer.from('性格')],
    ['world/one.md', Buffer.from('## A\n- id: a\n- 触发词: 星穹\n- 内容: 世界正文')],
  ]);
  const roundtrip = await readCharacterArchive(await writeCharacterArchive(original));
  const card = await inspectCharacterFiles(roundtrip);
  assert.deepEqual(card.runtime.fixedPrompts, ['性格', '身份']);
  assert.deepEqual(
    card.runtime.worldbook.map((entry) => entry.id),
    ['a', 'b'],
  );
  assert.equal(card.texts['prompts/a.md'], '身份');
  assert.equal(card.manifest.files.length, 0);
  const changeManifest = (value: unknown) =>
    new Map([...original, ['character.json', Buffer.from(JSON.stringify(value))]]);
  await assert.rejects(
    inspectCharacterFiles(
      changeManifest({
        ...manifest,
        prompts: { ...manifest.prompts, fixed: ['prompts/a.md', 'prompts/A.md'] },
      }),
    ),
    /声明重复/,
  );
  await assert.rejects(
    inspectCharacterFiles(
      changeManifest({ ...manifest, prompts: { ...manifest.prompts, fixed: ['../bad.md'] } }),
    ),
    /路径无效/,
  );
  await assert.rejects(
    inspectCharacterFiles(
      changeManifest({
        ...manifest,
        prompts: { ...manifest.prompts, fixed: ['prompts/missing.md'] },
      }),
    ),
    /缺少声明/,
  );
  await assert.rejects(
    inspectCharacterFiles(
      changeManifest({ ...manifest, files: [{ path: 'prompts/a.md', role: 'soul' }] }),
    ),
    /不能同时使用新旧提示词声明/,
  );
  await assert.rejects(
    inspectCharacterFiles(new Map([...original, ['extra.md', Buffer.from('extra')]])),
    /未在 character.json 声明/,
  );
  await assert.rejects(
    inspectCharacterFiles(
      changeManifest({
        ...manifest,
        prompts: { ...manifest.prompts, worldbooks: ['prompts/a.md'] },
      }),
    ),
    /声明重复/,
  );
});
test('character archive rejects unsafe names, case collisions, symlinks and oversized payloads', async () => {
  for (const path of [
    '../a',
    '/a',
    'C:/a',
    'a\\b',
    'a//b',
    'a/./b',
    'a/../b',
    'NUL.md',
    'assets/x.',
    'e\u0301.md',
  ])
    assert.throws(() => safeCharacterPath(path), /路径无效/);
  const zip = async (entries: [string, Buffer, number?][]) => {
    const file = new ZipFile();
    const done = new Promise<Buffer>((res, rej) => {
      const chunks: Buffer[] = [];
      file.outputStream.on('data', (v) => chunks.push(v));
      file.outputStream.on('end', () => res(Buffer.concat(chunks)));
      file.outputStream.on('error', rej);
    });
    for (const [name, bytes, mode] of entries) file.addBuffer(bytes, name, mode ? { mode } : {});
    file.end();
    return done;
  };
  await assert.rejects(
    readCharacterArchive(
      await zip([
        ['Soul.md', Buffer.from('a')],
        ['soul.md', Buffer.from('b')],
      ]),
    ),
    /路径重复/,
  );
  await assert.rejects(
    readCharacterArchive(await zip([['link', Buffer.from('target'), 0o120777]])),
    /不支持/,
  );
  await assert.rejects(
    readCharacterArchive(await zip([['large', Buffer.alloc(17 * 1024 * 1024)]])),
    /解压大小/,
  );
  await assert.rejects(readCharacterArchive(Buffer.from('not a card')));
});

test('manifest rejects duplicate keys and invalid versions while preserving explicit extension data', async () => {
  const valid = {
    format: 'limea-character',
    formatVersion: 1,
    id: 'test.empty',
    version: '1.0.0',
    name: '空白',
    files: [],
    extensions: { 'example.author': { note: 'keep me' } },
  };
  const inspect = (text: string) =>
    inspectCharacterFiles(new Map([['character.json', Buffer.from(text)]]));
  assert.equal(
    (await inspect(JSON.stringify(valid))).manifest.extensions['example.author'] instanceof Object,
    true,
  );
  await assert.rejects(
    inspect(JSON.stringify(valid).replace('"name":"空白"', '"name":"空白","na\\u006de":"重复"')),
    /重复/,
  );
  await assert.rejects(inspect(JSON.stringify({ ...valid, version: 'latest' })), /版本号/);
});
