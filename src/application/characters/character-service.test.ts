import assert from 'node:assert/strict';
import test from 'node:test';
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createCharacterService } from './character-service.ts';
import { openDatabase } from '../../infrastructure/database/open-database.ts';
import {
  loadBuiltinCharacterPrompts,
  loadDefaultCharacterPrompts,
} from '../../infrastructure/filesystem/character-prompts.ts';
import { CHARACTER_PROMPT_MAX_CHARS } from '../../shared/contracts/characters.ts';

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'limea-characters-'));
  const entry = join(directory, 'entry');
  const presetDirectory = join(entry, 'character-prompts', 'default');
  await mkdir(presetDirectory, { recursive: true });
  for (const file of ['soul.md', 'voice-examples.md'])
    await copyFile(resolve('prompts/characters/default', file), join(presetDirectory, file));
  const open = () =>
    openDatabase({
      databasePath: join(directory, 'limea.sqlite'),
      migrationsDirectory: resolve('src/infrastructure/database/migrations'),
    });
  let db = await open();
  const service = () =>
    createCharacterService({
      store: {
        getCharacterState: async () => db.store.getCharacterState(),
        saveCharacterState: async (input) => db.store.saveCharacterState(input),
      },
      loadLegacy: () => loadDefaultCharacterPrompts(directory),
      loadBuiltin: () => loadBuiltinCharacterPrompts(entry),
    });
  return {
    directory,
    service,
    async reopen() {
      db.close();
      db = await open();
    },
    async dispose() {
      db.close();
      assert.ok(directory.startsWith(join(tmpdir(), 'limea-characters-')));
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test('缺文件保持中性，单份文件可用，保存默认助手后重启不再激活旧文件', async () => {
  const f = await fixture();
  try {
    const characters = f.service();
    assert.deepEqual(await characters.prompts(), {});
    assert.equal((await characters.settings()).state.mode, 'none');
    const legacy = join(f.directory, 'characters', 'default');
    await mkdir(legacy, { recursive: true });
    await writeFile(join(legacy, 'voice-examples.md'), '  你好呀。  ');
    assert.deepEqual(await characters.prompts(), { voiceExamples: '你好呀。' });
    const { state } = await characters.settings();
    assert.equal(state.mode, 'custom');
    const saved = await characters.save({
      expectedRevision: state.revision,
      mode: 'none',
      soul: state.soul,
      voiceExamples: state.voiceExamples,
    });
    assert.equal(saved.state.revision, 1);
    assert.deepEqual(await characters.prompts(), {});
    assert.equal(await readFile(join(legacy, 'voice-examples.md'), 'utf8'), '  你好呀。  ');
    await f.reopen();
    assert.deepEqual(await f.service().prompts(), {});
    assert.equal((await f.service().settings()).state.voiceExamples, '你好呀。');
  } finally {
    await f.dispose();
  }
});

test('角色选择与两段提示词一起持久化，切换角色保留自定义内容和已获取的快照', async () => {
  const f = await fixture();
  try {
    const characters = f.service();
    const custom = await characters.save({
      expectedRevision: 0,
      mode: 'custom',
      soul: '  你是测试伙伴。  ',
      voiceExamples: '  好呀，我们来看看。  ',
    });
    const snapshot = await characters.prompts();
    assert.deepEqual(snapshot, { soul: '你是测试伙伴。', voiceExamples: '好呀，我们来看看。' });
    const preset = await characters.save({
      expectedRevision: custom.state.revision,
      mode: 'limia',
      soul: custom.state.soul,
      voiceExamples: custom.state.voiceExamples,
    });
    assert.match((await characters.prompts()).soul!, /你是苏小柠/);
    assert.match((await characters.prompts()).voiceExamples!, /我叫苏小柠/);
    assert.equal(snapshot.soul, '你是测试伙伴。');
    await f.reopen();
    const restored = f.service();
    assert.equal((await restored.settings()).state.mode, 'limia');
    const selectedCustom = await restored.save({
      expectedRevision: preset.state.revision,
      mode: 'custom',
      soul: preset.state.soul,
      voiceExamples: preset.state.voiceExamples,
    });
    assert.equal(selectedCustom.state.soul, '  你是测试伙伴。  ');
    assert.deepEqual(await restored.prompts(), snapshot);
    const empty = await restored.save({
      expectedRevision: selectedCustom.state.revision,
      mode: 'custom',
      soul: '',
      voiceExamples: '',
    });
    assert.equal(empty.state.mode, 'custom');
    assert.deepEqual(await restored.prompts(), {});
  } finally {
    await f.dispose();
  }
});

test('并发旧版本保存只能成功一份，内容不会混合，校验失败不改变已保存版本', async () => {
  const f = await fixture();
  try {
    const a = f.service();
    const b = f.service();
    const results = await Promise.allSettled([
      a.save({ expectedRevision: 0, mode: 'custom', soul: '人设 A', voiceExamples: '台词 A' }),
      b.save({ expectedRevision: 0, mode: 'custom', soul: '人设 B', voiceExamples: '台词 B' }),
    ]);
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(results.filter((result) => result.status === 'rejected').length, 1);
    const saved = (await a.settings()).state;
    assert.equal(saved.revision, 1);
    assert.ok(
      (saved.soul === '人设 A' && saved.voiceExamples === '台词 A') ||
        (saved.soul === '人设 B' && saved.voiceExamples === '台词 B'),
    );
    await assert.rejects(
      a.save({
        expectedRevision: 1,
        mode: 'custom',
        soul: 'a'.repeat(CHARACTER_PROMPT_MAX_CHARS + 1),
        voiceExamples: '不应写入',
      }),
    );
    assert.deepEqual((await b.settings()).state, saved);
  } finally {
    await f.dispose();
  }
});
