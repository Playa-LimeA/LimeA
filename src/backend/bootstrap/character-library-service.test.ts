import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import { createCharacterLibraryService } from './character-library-service.ts';
import { BLANK_CHARACTER_ID } from '../../shared/contracts/character-library.ts';
import type { CharacterLibraryStore } from '../../application/ports/character-library-store.ts';
import sharp from 'sharp';
import {
  readCharacterArchive,
  writeCharacterArchive,
} from '../../infrastructure/filesystem/character-card.ts';

test('library initializes once, creates editable cards, exports and reimports immutable revisions', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'limea-character-library-'));
  const database = await openDatabase({
    databasePath: join(dir, 'test.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  t.after(async () => {
    database.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const service = createCharacterLibraryService({
    store: database.store as unknown as CharacterLibraryStore,
    legacy: async () => ({
      state: { revision: 0, mode: 'none', soul: '', voiceExamples: '', avatar: null },
      builtin: { soul: '苏小柠', voiceExamples: '你好' },
    }),
  });
  await service.initialize();
  await service.initialize();
  assert.equal((await service.request({ type: 'list' })).length, 2);
  assert.deepEqual(
    Object.keys((await service.request({ type: 'get', characterId: BLANK_CHARACTER_ID })).texts),
    [],
  );
  const created = await service.request({ type: 'create', name: '测试角色' });
  assert.equal(created.revision, 1);
  const saved = await service.request({
    type: 'save',
    characterId: created.characterId,
    expectedRevision: 1,
    name: '昔涟',
    description: '测试',
    texts: {
      ...created.texts,
      'prompts/soul.md': '我是昔涟',
      'worldbook/world.md': '## 星穹\n- id: star\n- 触发词: 星穹\n- 内容: 条目内容',
    },
  });
  assert.equal(saved.revision, 2);
  assert.equal(saved.entryCount, 1);
  await assert.rejects(
    service.request({
      type: 'save',
      characterId: created.characterId,
      expectedRevision: 1,
      name: '旧版',
      description: '',
      texts: {},
    }),
    /版本已变化/,
  );
  const exportPath = join(dir, 'card.limea');
  await service.exportFile(created.characterId, exportPath);
  const original = await readFile(exportPath);
  assert.equal((await service.importFile(exportPath)).revision, 2);
  const archive = await readCharacterArchive(original);
  assert.equal(archive.get('prompts/soul.md')!.toString(), '我是昔涟');
  const image = await sharp({
    create: { width: 400, height: 800, channels: 3, background: '#ddeeff' },
  })
    .webp()
    .toBuffer();
  const imagePath = join(dir, 'cover.webp');
  await writeFile(imagePath, image);
  const changed = await service.chooseImage(
    { characterId: created.characterId, expectedRevision: 2, role: 'cover' },
    imagePath,
  );
  assert.equal(changed.revision, 3);
  const imageExport = join(dir, 'image.limea');
  await service.exportFile(created.characterId, imageExport);
  const imageArchive = await readCharacterArchive(await readFile(imageExport));
  const asset = changed.manifest.files.find((file) => file.role === 'cover')!;
  assert.ok(asset.path.endsWith('.webp'));
  assert.deepEqual(imageArchive.get(asset.path), image);
  const unchanged = Buffer.from('\uFEFF原始台词\r\n');
  imageArchive.set('prompts/voice-examples.md', unchanged);
  const bomPath = join(dir, 'bom.limea');
  await writeFile(bomPath, await writeCharacterArchive(imageArchive));
  const imported = await service.importFile(bomPath);
  await service.request({
    type: 'save',
    characterId: imported.characterId,
    expectedRevision: imported.revision,
    name: imported.name,
    description: '只修改简介',
    texts: imported.texts,
  });
  const metadataExport = join(dir, 'metadata.limea');
  await service.exportFile(imported.characterId, metadataExport);
  assert.deepEqual(
    (await readCharacterArchive(await readFile(metadataExport))).get('prompts/voice-examples.md'),
    unchanged,
  );
  await writeFile(join(dir, 'invalid.limea'), Buffer.from('invalid'));
  await assert.rejects(service.importFile(join(dir, 'invalid.limea')));
  assert.equal((await service.request({ type: 'list' })).length, 3);
  const previous = database.store.getCharacterRevision({
    characterId: created.characterId,
    revision: 1,
  });
  assert.equal(previous!.runtime.soul, '');
  const copy = await service.request({ type: 'duplicate', characterId: 'builtin:limia' });
  assert.equal(copy.builtin, false);
  assert.equal(copy.texts['prompts/soul.md'], '苏小柠');
  assert.notEqual(copy.characterId, 'builtin:limia');
  const avatars = await service.request({
    type: 'avatars',
    references: [
      { characterId: created.characterId, revision: 1 },
      { characterId: 'builtin:limia', revision: 1 },
    ],
  });
  assert.equal(avatars[0]?.avatar, null);
  assert.equal(avatars[1]?.avatar?.kind, 'builtin');
});

test('legacy custom persona becomes an independent roundtrippable card without settings or images in its runtime', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'limea-character-legacy-'));
  const database = await openDatabase({
    databasePath: join(dir, 'test.sqlite'),
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  t.after(async () => {
    database.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const original = await sharp({
    create: { width: 160, height: 80, channels: 3, background: '#ddeeff' },
  })
    .png()
    .toBuffer();
  const service = createCharacterLibraryService({
    store: database.store as unknown as CharacterLibraryStore,
    legacy: async () => ({
      state: {
        revision: 7,
        mode: 'custom',
        soul: '旧人设',
        voiceExamples: '旧台词',
        avatar: { kind: 'image', dataUrl: `data:image/png;base64,${original.toString('base64')}` },
      },
      builtin: { soul: '苏小柠', voiceExamples: '你好' },
    }),
  });
  await service.initialize();
  const card = (await service.request({ type: 'list' })).find(
    (c) => c.name === '自定义角色（旧版）',
  )!;
  const stored = database.store.getCharacterRevision({ characterId: card.characterId })!;
  assert.deepEqual(Object.keys(stored.runtime).sort(), ['soul', 'voiceExamples', 'worldbook']);
  assert.equal(stored.runtime.soul, '旧人设');
  assert.ok(card.avatar?.kind === 'image');
  const preview = await sharp(Buffer.from(card.avatar.dataUrl.split(',')[1]!, 'base64')).metadata();
  assert.equal(preview.width, preview.height);
  const path = join(dir, 'legacy.limea');
  await service.exportFile(card.characterId, path);
  assert.equal((await service.importFile(path)).characterId, card.characterId);
  assert.equal((await service.importFile(path)).revision, 1);
  assert.deepEqual(
    (await readCharacterArchive(await readFile(path))).get('assets/avatar.png'),
    original,
  );
});
