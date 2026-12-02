import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { marked } from 'marked';
import type { SkillStore } from '../ports/skill-store.ts';
import { buildSkillCatalog } from './skill-catalog.ts';
import { createSkillService } from './skill-service.ts';
import { parseSkillDocument, scanSkillRoot } from './skill-scanner.ts';
import {
  inspectCharacterFiles,
  readCharacterArchive,
  writeCharacterArchive,
} from '../../infrastructure/filesystem/character-card.ts';
import { readExamples } from '../../shared/character-entry-format.ts';
import { OUTPUT_VIEW_TYPES, parseOutputView } from '../../shared/contracts/output-view.ts';
import { outputViewCode } from '../../shared/output-view-markdown.ts';

const skills = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills');

test('browser workflow is discoverable and loadable through the official skill service', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-browser-skill-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const service = createSkillService({
    store: fakeStore(),
    officialDirectory: skills,
    userDirectory: join(root, 'user'),
  });
  await service.initialize();
  const loaded = await service.load({ name: 'limea-browser' });
  assert.equal(loaded.truncated, false);
  assert.deepEqual(loaded.references, []);
  assert.equal(
    loaded.content,
    parseSkillDocument(await readFile(join(skills, 'limea-browser', 'SKILL.md'), 'utf8')).body,
  );
});

test('正文卡片技能只在按需读取参考资料时提供协议及可渲染示例', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-view-skill-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const service = createSkillService({
    store: fakeStore(),
    officialDirectory: skills,
    userDirectory: join(root, 'user'),
  });
  await service.initialize();
  const name = 'limea-view';
  const runId = 'view-skill-run';
  const snapshot = await service.snapshot(runId);
  assert.equal(snapshot.find((skill) => skill.name === name)?.source, 'official');
  const catalog = buildSkillCatalog(snapshot, 'zh-CN');
  assert.ok(catalog?.includes('- `limea-view`: '));
  assert.doesNotMatch(catalog, /(?:image-list|timeline|distribution)\.md|```limea-view/);

  const index = await service.load({ name, runId });
  assert.equal(index.truncated, false);
  assert.deepEqual(index.references, OUTPUT_VIEW_TYPES.map((type) => `${type}.md`).sort());
  assert.doesNotMatch(index.content, /```limea-view|\bv: 1\b/);
  for (const type of OUTPUT_VIEW_TYPES) {
    const reference = `${type}.md`;
    assert.ok(index.content.includes(`\`${reference}\``));
    const loaded = await service.load({ name, runId, reference });
    assert.equal(loaded.reference, reference);
    assert.equal(loaded.truncated, false);
    const blocks = marked.lexer(loaded.content).map(outputViewCode).filter(Boolean);
    assert.equal(blocks.length, 1, reference);
    const example = blocks[0];
    assert.ok(example?.closed, reference);
    assert.equal(parseOutputView(example.code)?.type, type, reference);
  }
});

test('official limea-guide parses and ships its references', async () => {
  const result = await scanSkillRoot(skills, 'official');
  const guide = result.skills.find((skill) => skill.name === 'limea-guide');
  assert.ok(guide, 'limea-guide should be discovered');
  assert.match(guide.description, /LimeA/);
  assert.deepEqual(guide.references, [
    'bug-reporting.md',
    'limea-basics.md',
    'market-repositories.md',
    'minimax-error-codes.md',
    'minimax-voice-cloning.md',
  ]);
  assert.ok(result.warnings.every((warning) => !warning.message.includes('limea-guide')));

  const body = await readFile(join(skills, 'limea-guide', 'SKILL.md'), 'utf8');
  const parsed = parseSkillDocument(body);
  assert.ok(parsed.body.includes('references/minimax-voice-cloning.md'));
  assert.ok(parsed.body.includes('references/minimax-error-codes.md'));
});

test('limea-guide body and MiniMax reference load through SkillService', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-official-skill-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const service = createSkillService({
    store: fakeStore(),
    officialDirectory: skills,
    userDirectory: join(root, 'user'),
  });
  await service.initialize();
  const body = await service.load({ name: 'limea-guide' });
  assert.match(body.content, /LimeA 使用指南/);
  assert.ok(body.references.includes('minimax-voice-cloning.md'));
  const reference = await service.load({
    name: 'limea-guide',
    reference: 'minimax-voice-cloning.md',
  });
  assert.match(reference.content, /10 秒至 5 分钟/);
  assert.match(reference.content, /platform\.minimax\.cn/);
  const errors = await service.load({
    name: 'limea-guide',
    reference: 'minimax-error-codes.md',
  });
  assert.match(errors.content, /20132/);
  assert.match(errors.content, /1044/);
  assert.match(errors.content, /2056.*M Plan/);
});

test('角色制作技能可按需加载参考，示例角色卡通过真实导入检查', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-character-skill-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const service = createSkillService({
    store: fakeStore(),
    officialDirectory: skills,
    userDirectory: join(root, 'user'),
  });
  await service.initialize();
  const body = await service.load({ name: 'limea-character-creator' });
  assert.deepEqual(body.references, [
    'character-files.md',
    'publishing.md',
    'voice-and-research.md',
  ]);
  const files = await service.load({
    name: 'limea-character-creator',
    reference: 'character-files.md',
  });
  const voice = await service.load({
    name: 'limea-character-creator',
    reference: 'voice-and-research.md',
  });
  const publishing = await service.load({
    name: 'limea-character-creator',
    reference: 'publishing.md',
  });
  assert.equal(files.truncated, false);
  assert.equal(voice.truncated, false);
  assert.equal(publishing.truncated, false);
  assert.match(body.content, /reference: publishing\.md/);
  assert.match(publishing.content, /# 发布角色卡到角色仓库/);
  assert.match(publishing.content, /catalog\.json/);
  assert.match(voice.content, /不随.*导出/);
  const section = (heading: string, language: string) => {
    const start = files.content.indexOf(`### ${heading}`);
    assert.ok(start >= 0, `缺少示例 ${heading}`);
    const match = new RegExp(`\\x60\\x60\\x60${language}\\n([\\s\\S]*?)\\n\\x60\\x60\\x60`).exec(
      files.content.slice(start),
    );
    assert.ok(match, `缺少示例内容 ${heading}`);
    return match[1]!;
  };
  const archive = await writeCharacterArchive(
    new Map([
      ['character.json', Buffer.from(section('character.json', 'json'))],
      ['prompts/soul.md', Buffer.from(section('prompts/soul.md', 'markdown'))],
      ['prompts/dialogue.md', Buffer.from(section('prompts/dialogue.md', 'markdown'))],
      ['worldbook/world.md', Buffer.from(section('worldbook/world.md', 'markdown'))],
    ]),
  );
  const result = await inspectCharacterFiles(await readCharacterArchive(archive));
  assert.equal(result.summary.name, '示例角色');
  assert.equal(result.runtime.fixedPrompts?.length, 2);
  assert.deepEqual(
    result.runtime.worldbook.map((entry) => entry.id),
    ['example-star-port', 'example-travel-promise'],
  );
  assert.equal(readExamples(result.texts['prompts/dialogue.md']!)?.entries.length, 2);
});

function fakeStore(): SkillStore {
  return {
    async listSkillPreferences() {
      return [];
    },
    async setSkillEnabled(input) {
      return { ...input, updatedAt: 1 };
    },
    async removeSkillPreference() {},
  };
}
