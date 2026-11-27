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
  inspectCharacterFiles,
  readCharacterArchive,
  writeCharacterArchive,
} from '../../infrastructure/filesystem/character-card.ts';

test('旧版已导入的角色卡从会话绑定修订恢复参考原图', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'limea-character-reference-upgrade-'));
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
      builtin: { soul: '', voiceExamples: '' },
    }),
  });
  await service.initialize();
  const image = await sharp({
    create: { width: 64, height: 96, channels: 3, background: '#aaccee' },
  })
    .png()
    .toBuffer();
  const manifest = {
    format: 'limea-character',
    formatVersion: 1,
    id: 'test.older-import',
    version: '1.0.0',
    name: '旧版导入',
    files: [{ role: 'gallery', path: 'assets/front.png' }],
    extensions: { 'limea.imageReferences': ['assets/front.png'] },
  };
  const files = new Map([
    ['character.json', Buffer.from(JSON.stringify(manifest))],
    ['assets/front.png', image],
  ]);
  const { summary } = await inspectCharacterFiles(files);
  const archive = await writeCharacterArchive(files);
  database.store.saveCharacterRevision({
    summary,
    archive,
    runtime: { worldbook: [] },
    expectedRevision: 0,
  });
  const { characterId, revision } = summary;
  database.store.createSession({ sessionId: 'legacy-reference-session', title: '旧版导入' });
  database.store.beginRun({
    sessionId: 'legacy-reference-session',
    runId: 'legacy-reference-run',
    requestKey: 'legacy-reference-request',
    inputMessageId: 'legacy-reference-input',
    outputMessageId: 'legacy-reference-output',
    modelRef: 'test',
    content: '画一张你的全身照',
    characterId,
  });
  assert.equal(
    database.store.getRunCharacter('legacy-reference-run').imageReferencePaths,
    undefined,
  );
  assert.equal((await service.request({ type: 'get', characterId })).referenceImages.length, 1);
  const reference = await service.getGenerationReference('legacy-reference-run');
  assert.deepEqual(reference, { characterId, revision });
  assert.deepEqual(await service.loadGenerationReferences(reference!, 1), [image]);
});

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
      builtin: { soul: '', voiceExamples: '' },
    }),
  });
  await service.initialize();
  await service.initialize();
  assert.deepEqual(
    (await service.request({ type: 'list' })).map((card) => card.characterId),
    [BLANK_CHARACTER_ID],
  );
  assert.deepEqual(
    Object.keys((await service.request({ type: 'get', characterId: BLANK_CHARACTER_ID })).texts),
    [],
  );
  const created = await service.request({ type: 'create', name: '测试角色' });
  assert.equal(created.revision, 1);
  assert.deepEqual(created.manifest.prompts, {
    fixed: [],
    worldbooks: [],
  });
  const saved = await service.request({
    type: 'save',
    characterId: created.characterId,
    expectedRevision: 1,
    name: '昔涟',
    description: '测试',
    newFiles: [
      { path: 'prompts/persona.md', kind: 'fixed' },
      { path: 'worldbook/world.md', kind: 'worldbook' },
      { path: 'prompts/voice.md', kind: 'examples' },
    ],
    texts: {
      ...created.texts,
      'prompts/persona.md': '我是昔涟',
      'worldbook/world.md': '## 星穹\n- id: star\n- 触发词: 星穹\n- 内容: 条目内容',
      'prompts/voice.md': '- **审美 / 粉色的爱**\n\n> 「没有人能拒绝粉色！」\n\n',
    },
  });
  assert.equal(saved.revision, 2);
  assert.equal(saved.entryCount, 1);
  assert.deepEqual(saved.manifest.extensions['limea.dialogueExamples'], ['prompts/voice.md']);
  assert.deepEqual(
    database.store.getCharacterRevision({ characterId: saved.characterId })!.runtime.fixedPrompts,
    ['我是昔涟', saved.texts['prompts/voice.md']],
  );
  await assert.rejects(
    service.request({
      type: 'save',
      characterId: saved.characterId,
      expectedRevision: saved.revision,
      name: saved.name,
      description: '',
      texts: { ...saved.texts, 'prompts/PERSONA.md': '重复' },
      newFiles: [{ path: 'prompts/PERSONA.md', kind: 'fixed' }],
    }),
    /已存在/,
  );
  await assert.rejects(
    service.request({
      type: 'save',
      characterId: saved.characterId,
      expectedRevision: saved.revision,
      name: saved.name,
      description: '',
      texts: { ...saved.texts, '../unsafe.md': '无效' },
      newFiles: [{ path: '../unsafe.md', kind: 'fixed' }],
    }),
    /路径无效/,
  );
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
  assert.equal(archive.get('prompts/persona.md')!.toString(), '我是昔涟');
  const image = await sharp({
    create: { width: 400, height: 800, channels: 3, background: '#ddeeff' },
  })
    .webp()
    .toBuffer();
  const imagePath = join(dir, 'cover.webp');
  await writeFile(imagePath, image);
  const changed = await service.chooseImage(
    { characterId: created.characterId, expectedRevision: 2, role: 'cover' },
    [imagePath],
  );
  assert.equal(changed.revision, 3);
  const imageExport = join(dir, 'image.limea');
  await service.exportFile(created.characterId, imageExport);
  const imageArchive = await readCharacterArchive(await readFile(imageExport));
  const asset = changed.manifest.files.find((file) => file.role === 'cover')!;
  assert.ok(asset.path.endsWith('.webp'));
  assert.deepEqual(imageArchive.get(asset.path), image);
  const referencePath = join(dir, 'reference.webp');
  const otherImage = await sharp(image).flip().png().toBuffer();
  const otherPath = join(dir, 'second.png');
  const invalidPath = join(dir, 'invalid.png');
  await writeFile(referencePath, image);
  await writeFile(otherPath, otherImage);
  await writeFile(invalidPath, 'invalid image');
  const upload = {
    characterId: created.characterId,
    expectedRevision: 3,
    role: 'reference',
  } as const;
  await assert.rejects(service.chooseImage(upload, [referencePath, invalidPath]));
  assert.equal(
    (await service.request({ type: 'get', characterId: created.characterId })).revision,
    3,
  );
  await assert.rejects(
    service.chooseImage(upload, Array(5).fill(referencePath)),
    /最多可保存 4 张/,
  );
  const withReferences = await service.chooseImage(upload, [referencePath, otherPath]);
  assert.equal(withReferences.revision, 4);
  assert.deepEqual(
    withReferences.referenceImages.map(({ name }) => name),
    ['reference.webp', 'second.png'],
  );
  assert.deepEqual(await service.loadGenerationReferences(withReferences, 2), [image, otherImage]);
  assert.deepEqual(await service.loadGenerationReferences(withReferences, 1), [image]);
  await service.exportFile(created.characterId, imageExport);
  const referencesExport = await readCharacterArchive(await readFile(imageExport));
  assert.deepEqual(
    withReferences.referenceImages.map(({ path }) => referencesExport.get(path)),
    [image, otherImage],
  );
  assert.equal((await service.importFile(imageExport)).revision, 4);
  await assert.rejects(service.chooseImage(upload, [referencePath]), /版本已变化/);
  const removed = await service.request({
    type: 'remove-reference-image',
    characterId: created.characterId,
    expectedRevision: 4,
    path: withReferences.referenceImages[0]!.path,
  });
  assert.deepEqual(await service.loadGenerationReferences(removed, 2), [otherImage]);
  assert.deepEqual(await service.loadGenerationReferences(withReferences, 2), [image, otherImage]);
  const unchanged = Buffer.from('\uFEFF原始台词\r\n');
  imageArchive.set('prompts/persona.md', unchanged);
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
    (await readCharacterArchive(await readFile(metadataExport))).get('prompts/persona.md'),
    unchanged,
  );
  await writeFile(join(dir, 'invalid.limea'), Buffer.from('invalid'));
  await assert.rejects(service.importFile(join(dir, 'invalid.limea')));
  assert.equal((await service.request({ type: 'list' })).length, 2);
  const previous = database.store.getCharacterRevision({
    characterId: created.characterId,
    revision: 1,
  });
  assert.deepEqual(previous!.runtime.fixedPrompts, []);
  const copy = await service.request({ type: 'duplicate', characterId: BLANK_CHARACTER_ID });
  assert.equal(copy.builtin, false);
  assert.deepEqual(Object.keys(copy.texts), []);
  assert.notEqual(copy.characterId, BLANK_CHARACTER_ID);
  const expandedCopy = await service.request({
    type: 'save',
    characterId: copy.characterId,
    expectedRevision: copy.revision,
    name: copy.name,
    description: copy.description,
    texts: {
      ...copy.texts,
      'prompts/new.md': '新增提示',
      'worldbook/new.md': '## 新条目\n- id: legacy-new\n- 触发词: 新\n- 内容: 新内容',
    },
    newFiles: [
      { path: 'prompts/new.md', kind: 'fixed' },
      { path: 'worldbook/new.md', kind: 'worldbook' },
    ],
  });
  const expandedRuntime = database.store.getCharacterRevision({
    characterId: copy.characterId,
  })!.runtime;
  assert.equal(expandedCopy.entryCount, 1);
  assert.equal(expandedRuntime.soul, undefined);
  assert.deepEqual(expandedRuntime.fixedPrompts, ['新增提示']);
  const avatars = await service.request({
    type: 'avatars',
    references: [
      { characterId: created.characterId, revision: 1 },
      { characterId: BLANK_CHARACTER_ID, revision: 1 },
    ],
  });
  assert.equal(avatars[0]?.avatar, null);
  assert.equal(avatars[1]?.avatar, null);
});

test('多文件新角色卡可以导入、编辑、复制与导出，文件顺序保留', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'limea-character-multifile-'));
  const databasePath = join(dir, 'test.sqlite');
  let database = await openDatabase({
    databasePath,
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
      builtin: { soul: '', voiceExamples: '' },
    }),
  });
  await service.initialize();
  const manifest = {
    format: 'limea-character',
    formatVersion: 1,
    id: 'test.multi',
    version: '1.0.0',
    name: '多文件',
    prompts: {
      fixed: ['prompts/personality.md', 'prompts/identity.md'],
      worldbooks: ['world/a.md', 'world/b.md'],
    },
  };
  const source = new Map([
    ['character.json', Buffer.from(JSON.stringify(manifest))],
    ['prompts/personality.md', Buffer.from('性格')],
    ['prompts/identity.md', Buffer.from('身份')],
    ['world/a.md', Buffer.from('## A\n- id: a\n- 触发词: 星穹\n- 内容: 世界 A')],
    ['world/b.md', Buffer.from('## B\n- id: b\n- 触发词: 记忆\n- 内容: 世界 B')],
  ]);
  const inputPath = join(dir, 'multi.limea');
  await writeFile(inputPath, await writeCharacterArchive(source));
  const imported = await service.importFile(inputPath);
  assert.deepEqual(imported.manifest.prompts, manifest.prompts);
  assert.equal(imported.entryCount, 2);
  const saved = await service.request({
    type: 'save',
    characterId: imported.characterId,
    expectedRevision: imported.revision,
    name: imported.name,
    description: '',
    texts: { ...imported.texts, 'prompts/identity.md': '更新后的身份' },
  });
  const stored = database.store.getCharacterRevision({ characterId: saved.characterId });
  assert.deepEqual(stored!.runtime.fixedPrompts, ['性格', '更新后的身份']);
  const duplicate = await service.request({ type: 'duplicate', characterId: saved.characterId });
  assert.deepEqual(duplicate.manifest.prompts, manifest.prompts);
  const outputPath = join(dir, 'export.limea');
  await service.exportFile(saved.characterId, outputPath);
  const exported = await readCharacterArchive(await readFile(outputPath));
  assert.deepEqual(
    JSON.parse(exported.get('character.json')!.toString()).prompts,
    manifest.prompts,
  );
  assert.equal(exported.get('prompts/identity.md')!.toString(), '更新后的身份');
  assert.equal(exported.get('world/b.md')!.toString(), source.get('world/b.md')!.toString());
  database.store.createSession({ sessionId: 'multi-session', title: '多文件' });
  database.store.beginRun({
    sessionId: 'multi-session',
    runId: 'multi-run',
    requestKey: 'multi-request',
    inputMessageId: 'multi-input',
    outputMessageId: 'multi-output',
    content: '星穹',
    modelRef: 'test',
    characterId: saved.characterId,
  });
  const snapshot = database.store.getRunCharacter('multi-run');
  assert.deepEqual(snapshot.fixedPrompts, ['性格', '更新后的身份']);
  assert.deepEqual(
    snapshot.worldbook.map((entry) => entry.id),
    ['a'],
  );
  database.store.finishRun({ runId: 'multi-run', revision: 1, status: 'completed', content: '' });
  database.close();
  database = await openDatabase({
    databasePath,
    migrationsDirectory: resolve('src/infrastructure/database/migrations'),
  });
  assert.deepEqual(database.store.getRunCharacter('multi-run').fixedPrompts, [
    '性格',
    '更新后的身份',
  ]);
  assert.deepEqual(
    database.store.getRunCharacter('multi-run').worldbook.map((entry) => entry.id),
    ['a'],
  );
  database.store.deleteCharacter(saved.characterId);
  assert.equal(database.store.getRunCharacter('multi-run').fixedPrompts, undefined);
  assert.deepEqual(database.store.getRunCharacter('multi-run').worldbook, []);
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
      builtin: { soul: '', voiceExamples: '' },
    }),
  });
  await service.initialize();
  const card = (await service.request({ type: 'list' })).find(
    (c) => c.name === '自定义角色（旧版）',
  )!;
  const stored = database.store.getCharacterRevision({ characterId: card.characterId })!;
  assert.deepEqual(Object.keys(stored.runtime).sort(), [
    'imageReferencePaths',
    'soul',
    'voiceExamples',
    'worldbook',
  ]);
  assert.deepEqual(stored.runtime.imageReferencePaths, []);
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
