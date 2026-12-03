import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSkillCatalog, catalogDescription } from './skill-catalog.ts';
import { mergeSkillRecords, parseSkillDocument, scanSkillRoot } from './skill-scanner.ts';
import {
  MAX_CATALOG_DESCRIPTION_LENGTH,
  MAX_CATALOG_TOTAL_LENGTH,
  MAX_SKILL_FILE_BYTES,
  MIN_CATALOG_DESCRIPTION_LENGTH,
} from './limits.ts';
import { SkillParseError, type SkillEntry } from './types.ts';

const validSkill = `---
name: pdf-tools
description: "Create PDFs: edit, merge and split."
version: 1.2.0
---

# PDF tools

Read references/guide.md before editing.
`;

test('parses name, description, version and body from Anthropic-style frontmatter', () => {
  const parsed = parseSkillDocument(validSkill);
  assert.equal(parsed.name, 'pdf-tools');
  assert.equal(parsed.description, 'Create PDFs: edit, merge and split.');
  assert.equal(parsed.version, '1.2.0');
  assert.equal(parsed.body, '# PDF tools\n\nRead references/guide.md before editing.');
  assert.equal(parsed.modelInvocable, true);
  assert.equal(parsed.userInvocable, true);
});

test('accepts BOM, CRLF and delimiter-looking lines inside a YAML block scalar', () => {
  const parsed = parseSkillDocument(
    '\uFEFF---\r\nname: demo\r\ndescription: |\r\n  first line\r\n  ---\r\n  second line\r\n---\r\n\r\nBody\r\n',
  );
  assert.equal(parsed.name, 'demo');
  assert.equal(parsed.description, 'first line\n---\nsecond line');
  assert.equal(parsed.body, 'Body');
});

test('honours invocation spellings and tolerates unknown frontmatter fields', () => {
  const parsed = parseSkillDocument(`---
name: internal-helper
description: Internal helper.
license: MIT
allowed-tools: Read, Grep
metadata:
  owner: limea
disable-model-invocation: yes
user-invocable: "off"
unknown-field: ignored
---

Body.
`);
  assert.equal(parsed.modelInvocable, false);
  assert.equal(parsed.userInvocable, false);
});

test('rejects malformed core frontmatter and empty bodies', () => {
  assert.equal(errorCode('no frontmatter'), 'skill-frontmatter-missing');
  assert.equal(errorCode('---\nname: demo\n---\nBody'), 'skill-description-missing');
  assert.equal(
    errorCode('---\nname: Demo Skill\ndescription: Demo\n---\nBody'),
    'skill-name-invalid',
  );
  assert.equal(
    errorCode(`---\nname: demo\ndescription: ${'x'.repeat(1025)}\n---\nBody`),
    'skill-description-too-long',
  );
  assert.equal(errorCode('---\nname: demo\ndescription: Demo\n---\n\n'), 'skill-body-missing');
  assert.equal(
    errorCode('---\nname: demo\ndescription: Demo\ndisable-model-invocation: sometimes\n---\nBody'),
    'skill-frontmatter-invalid',
  );
  assert.equal(
    errorCode('---\nname: [unterminated\ndescription: Demo\n---\nBody'),
    'skill-frontmatter-invalid',
  );
});

test('scans one level, lists resources, and reports invalid siblings without hiding valid ones', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-skills-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeSkill(root, 'pdf-tools', validSkill);
  await mkdir(join(root, 'pdf-tools', 'references'), { recursive: true });
  await mkdir(join(root, 'pdf-tools', 'scripts'), { recursive: true });
  await mkdir(join(root, 'pdf-tools', 'assets'), { recursive: true });
  await writeFile(join(root, 'pdf-tools', 'references', 'guide.md'), '# Guide\n');
  await writeFile(join(root, 'pdf-tools', 'scripts', 'make.py'), 'print("x")\n');
  await writeFile(join(root, 'pdf-tools', 'assets', 'logo.png'), 'png');
  await mkdir(join(root, 'missing'));
  await writeSkill(root, 'bad', '---\nname: bad\n---\nBody');
  await mkdir(join(root, '.hidden'));

  const result = await scanSkillRoot(root, 'user');
  assert.deepEqual(
    result.skills.map((skill) => skill.name),
    ['pdf-tools'],
  );
  const skill = result.skills[0]!;
  assert.deepEqual(skill.references, ['guide.md']);
  assert.deepEqual(skill.scripts, ['make.py']);
  assert.deepEqual(skill.assets, ['logo.png']);
  assert.equal(skill.source, 'user');
  assert.ok(result.warnings.some((warning) => warning.code === 'skill-file-missing'));
  assert.ok(result.warnings.some((warning) => warning.code === 'skill-description-missing'));
});

test('keeps the first directory when two skills share a name', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-skills-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeSkill(root, 'a-first', '---\nname: shared\ndescription: First\n---\nFirst body');
  await writeSkill(root, 'b-second', '---\nname: shared\ndescription: Second\n---\nSecond body');

  const result = await scanSkillRoot(root, 'user');
  assert.equal(result.skills.length, 1);
  assert.equal(result.skills[0]!.description, 'First');
  assert.ok(result.warnings.some((warning) => warning.code === 'skill-name-duplicate'));
});

test('skips oversized SKILL.md and symlinked skill directories when supported', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-skills-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'large'));
  await writeFile(
    join(root, 'large', 'SKILL.md'),
    `---\nname: large\ndescription: Large\n---\n${'x'.repeat(MAX_SKILL_FILE_BYTES)}`,
  );
  await writeSkill(root, 'real-skill', validSkill);
  try {
    await symlink(join(root, 'real-skill'), join(root, 'linked-skill'), 'dir');
  } catch {
    // Windows can require privileges for symlinks; the oversized case still runs.
  }

  const result = await scanSkillRoot(root, 'official');
  assert.deepEqual(
    result.skills.map((skill) => skill.name),
    ['pdf-tools'],
  );
  assert.ok(result.warnings.some((warning) => warning.code === 'skill-file-too-large'));
});

test('merges sources in precedence order with later sources winning', () => {
  const official = [record('alpha', 'official alpha'), record('shared', 'official shared')];
  const user = [record('shared', 'user shared'), record('zulu', 'user zulu')];
  const merged = mergeSkillRecords([official, user]);
  assert.deepEqual(
    merged.map((skill) => `${skill.name}:${skill.description}`),
    ['alpha:official alpha', 'shared:user shared', 'zulu:user zulu'],
  );
});

test('builds a name-and-description catalog that excludes disabled and non-model skills', () => {
  const skills = [
    record('visible', 'A visible skill.'),
    { ...record('hidden', 'Hidden skill.'), modelInvocable: false },
    { ...record('inactive', 'Inactive skill.'), enabled: false },
  ];
  const zh = buildSkillCatalog(skills, 'zh-CN');
  assert.ok(zh);
  assert.match(zh, /## 可用技能/);
  assert.match(zh, /- `visible`: A visible skill\./);
  assert.doesNotMatch(zh, /hidden|inactive|\/skills\/visible|SKILL\.md/);
  assert.match(zh, /skill:\/\/完整标识/);
  assert.match(zh, /assets.*只列文件名/);

  const en = buildSkillCatalog(skills, 'en-US');
  assert.ok(en);
  assert.match(en, /## Available skills/);
  assert.match(en, /Skills:/);
  assert.match(en, /complete identifier after `skill:\/\/`/);
  assert.match(en, /Do not use `Read`/);
});

test('uses a localized text-only catalog for installed Team role skills', () => {
  const skills = [record('installed', 'An installed skill.')];
  const zh = buildSkillCatalog(skills, 'zh-CN', 'team');
  const en = buildSkillCatalog(skills, 'en-US', 'team');
  assert.ok(zh && en);
  assert.match(zh, /## 角色的可用技能/);
  assert.match(en, /## Available role skills/);
  for (const catalog of [zh, en]) {
    assert.match(catalog, /- `installed`: An installed skill\./);
    assert.match(catalog, /`reference`/);
    assert.doesNotMatch(catalog, /skill:\/\/|插件|plugin|`Read`|`assets\/`/);
  }
});

test('lists local skills before plugins and sorts each group by exact name', () => {
  const skills: SkillEntry[] = [
    { ...record('zeta:local-name', 'Plugin.'), source: 'plugin' },
    { ...record('zulu', 'User.'), source: 'user' },
    { ...record('alpha:local-name', 'Plugin.'), source: 'plugin' },
    record('base', 'Official.'),
  ];
  const catalog = buildSkillCatalog(skills, 'en-US');
  assert.ok(catalog);
  assert.deepEqual(
    [...catalog.matchAll(/^- `([^`]+)`/gm)].map((match) => match[1]),
    ['base', 'zulu', 'alpha:local-name', 'zeta:local-name'],
  );
});

test('compresses long descriptions to fit every skill while preserving a short description', () => {
  const longDescription = '🧩'.repeat(500);
  const skills = [
    ...Array.from({ length: 20 }, (_, index) => record(`long-${index}`, longDescription)),
    record('short', 'A short description.'),
  ];
  const catalog = buildSkillCatalog(skills, 'en-US');
  assert.ok(catalog);
  assert.ok([...catalog].length <= MAX_CATALOG_TOTAL_LENGTH);
  assert.match(catalog, /^- `short`: A short description\.$/m);
  assert.doesNotMatch(catalog, /Skills omitted/);
  const descriptions = [...catalog.matchAll(/^- `long-\d+`: (.*)$/gm)].map((match) => match[1]!);
  assert.equal(descriptions.length, 20);
  for (const description of descriptions) {
    assert.ok([...description].length >= MIN_CATALOG_DESCRIPTION_LENGTH);
    assert.ok([...description].length < MAX_CATALOG_DESCRIPTION_LENGTH);
    assert.match(description, /^🧩+\.\.\.$/u);
  }
});

test('counts the omission notice in the total budget and drops plugin entries from the tail', () => {
  const longDescription = '🧩'.repeat(500);
  const skills = [
    ...Array.from({ length: 150 }, (_, index): SkillEntry => ({
      ...record(`plugin:skill-${String(index).padStart(3, '0')}`, longDescription),
      source: 'plugin',
    })),
    record('zulu', 'Local skill.'),
  ];
  const catalog = buildSkillCatalog(skills, 'zh-CN');
  assert.ok(catalog);
  assert.ok([...catalog].length <= MAX_CATALOG_TOTAL_LENGTH);
  const names = [...catalog.matchAll(/^- `([^`]+)`/gm)].map((match) => match[1]);
  assert.deepEqual(names, [
    'zulu',
    ...skills.slice(0, names.length - 1).map((skill) => skill.name),
  ]);
  assert.ok(names.length > 1 && names.length < skills.length);
  assert.ok(catalog.endsWith(`目录已省略 ${skills.length - names.length} 项技能。`));
});

test('returns no catalog when every skill is hidden and caps long descriptions', () => {
  assert.equal(buildSkillCatalog([], 'zh-CN'), undefined);
  assert.equal(
    buildSkillCatalog([{ ...record('hidden', 'x'), modelInvocable: false }], 'zh-CN'),
    undefined,
  );
  const long = `${'a'.repeat(MAX_CATALOG_DESCRIPTION_LENGTH + 50)}`;
  const description = catalogDescription(`  ${long}  `);
  assert.equal(description.length, MAX_CATALOG_DESCRIPTION_LENGTH);
  assert.ok(description.endsWith('...'));
});

test('truncates near English word and Chinese sentence boundaries and counts Unicode code points', () => {
  const englishWord = 'a'.repeat(475);
  const chineseSentence = `${'字'.repeat(475)}。`;
  const emojiDescription = '🧩'.repeat(350);
  assert.equal(catalogDescription(`${englishWord} ${'b'.repeat(40)}`), `${englishWord}...`);
  assert.equal(catalogDescription(`${chineseSentence}${'字'.repeat(40)}`), `${chineseSentence}...`);
  assert.equal(catalogDescription(emojiDescription), emojiDescription);
});

function errorCode(raw: string): string {
  try {
    parseSkillDocument(raw);
  } catch (error) {
    assert.ok(error instanceof SkillParseError);
    return error.code;
  }
  assert.fail('expected a SkillParseError');
}

function record(name: string, description: string): SkillEntry {
  return {
    name,
    description,
    source: 'official',
    directory: `/skills/${name}`,
    skillFilePath: `/skills/${name}/SKILL.md`,
    references: [],
    scripts: [],
    assets: [],
    enabled: true,
    modelInvocable: true,
    userInvocable: true,
  };
}

async function writeSkill(root: string, directory: string, content: string): Promise<void> {
  await mkdir(join(root, directory), { recursive: true });
  await writeFile(join(root, directory, 'SKILL.md'), content);
}
