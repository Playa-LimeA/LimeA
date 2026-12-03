import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import type { SkillStore } from '../ports/skill-store.ts';
import { createSkillService } from './skill-service.ts';
import { buildSkillCatalog } from './skill-catalog.ts';
import { SkillError } from '../../shared/contracts/skills.ts';

const userSkill = `---
name: user-skill
description: A user skill. Use it for user tasks.
version: 1.0.0
---

# User skill

Read references/guide.md before acting.
`;

const officialSkill = `---
name: official-skill
description: A official skill.
---

# Official skill

Official body.
`;

test('scans official and user skills, applies toggles and builds a catalog', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-skill-service-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const official = join(root, 'official');
  const user = join(root, 'user');
  await writeSkill(official, 'official-skill', officialSkill);
  await writeSkill(user, 'user-skill', userSkill);
  await mkdir(join(user, 'user-skill', 'references'), { recursive: true });
  await mkdir(join(user, 'user-skill', 'scripts'), { recursive: true });
  await writeFile(join(user, 'user-skill', 'references', 'guide.md'), '# Guide\n');
  await writeFile(join(user, 'user-skill', 'scripts', 'run.py'), 'print(1)\n');

  const store = fakeStore();
  const service = createSkillService({ store, officialDirectory: official, userDirectory: user });
  await service.initialize();

  const view = await service.view();
  assert.deepEqual(
    view.skills.map((skill) => `${skill.name}:${skill.source}:${skill.enabled}`),
    ['official-skill:official:true', 'user-skill:user:true'],
  );
  assert.equal(view.skills[1]!.referenceCount, 1);
  assert.equal(view.skills[1]!.scriptCount, 1);

  const catalog = buildSkillCatalog(await service.snapshot(), 'zh-CN');
  assert.ok(catalog);
  assert.match(catalog, /- `official-skill`: A official skill\./);
  assert.match(catalog, /- `user-skill`: A user skill\./);
  assert.doesNotMatch(catalog, /SKILL\.md|guide\.md|run\.py/);

  const loaded = await service.load({ name: 'user-skill' });
  assert.equal(loaded.content, '# User skill\n\nRead references/guide.md before acting.');
  assert.deepEqual(loaded.references, ['guide.md']);
  assert.equal(loaded.truncated, false);

  const reference = await service.load({ name: 'user-skill', reference: 'guide.md' });
  assert.equal(reference.content, '# Guide');
  assert.equal(reference.reference, 'guide.md');

  await writeFile(join(user, 'user-skill', 'references', 'late.md'), '# Late\n');
  const late = await service.load({ name: 'user-skill', reference: 'late.md' });
  assert.equal(late.content, '# Late');
  assert.deepEqual(late.references, ['guide.md', 'late.md']);

  await assert.rejects(
    () => service.load({ name: 'user-skill', reference: '../secret.md' }),
    (error: unknown) => error instanceof SkillError && error.code === 'skill-reference-invalid',
  );
  await assert.rejects(
    () => service.load({ name: 'missing' }),
    (error: unknown) => error instanceof SkillError && error.code === 'skill-unknown',
  );
});

test('resource prefixes select a single directory while bare names keep their lookup order', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-skill-references-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const user = join(root, 'user');
  const name = 'user-skill';
  const fileName = 'guide..md';
  await writeSkill(user, name, userSkill);
  await mkdir(join(user, name, 'references'));
  await mkdir(join(user, name, 'scripts'));
  await writeFile(join(user, name, 'references', fileName), 'Reference text');
  await writeFile(join(user, name, 'scripts', fileName), 'Script text');
  await writeFile(join(user, name, 'scripts', 'only-script.py'), 'Script only');

  const service = createSkillService({
    store: fakeStore(),
    officialDirectory: join(root, 'official'),
    userDirectory: user,
  });
  for (const [reference, text] of [
    [fileName, 'Reference text'],
    [`references/${fileName}`, 'Reference text'],
    [`scripts/${fileName}`, 'Script text'],
  ] as const) {
    const loaded = await service.load({ name, reference });
    assert.equal(loaded.content, text);
    assert.equal(loaded.reference, fileName);
  }
  assert.equal((await service.load({ name, reference: 'only-script.py' })).content, 'Script only');
  for (const reference of [
    'references/only-script.py',
    'scripts/',
    'scripts/..',
    'assets/guide..md',
  ])
    await assert.rejects(service.load({ name, reference }), { code: 'skill-reference-invalid' });
});

test('persists a disabled toggle and hides it from snapshot and load', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-skill-service-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const official = join(root, 'official');
  const user = join(root, 'user');
  await writeSkill(official, 'official-skill', officialSkill);
  await writeSkill(user, 'user-skill', userSkill);

  const store = fakeStore();
  const service = createSkillService({ store, officialDirectory: official, userDirectory: user });
  await service.initialize();
  const view = await service.setEnabled({ name: 'user-skill', enabled: false });
  assert.equal(view.skills.find((skill) => skill.name === 'user-skill')?.enabled, false);
  assert.deepEqual(
    (await service.snapshot()).map((skill) => skill.name),
    ['official-skill'],
  );
  await assert.rejects(
    () => service.load({ name: 'user-skill' }),
    (error: unknown) => error instanceof SkillError && error.code === 'skill-disabled',
  );

  const restarted = createSkillService({ store, officialDirectory: official, userDirectory: user });
  await restarted.initialize();
  assert.equal(
    (await restarted.view()).skills.find((skill) => skill.name === 'user-skill')?.enabled,
    false,
  );
  await assert.rejects(
    () => restarted.setEnabled({ name: 'missing', enabled: true }),
    (error: unknown) => error instanceof SkillError && error.code === 'skill-unknown',
  );
});

test('imports, rejects duplicates and removes a user skill without touching official skills', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-skill-service-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const official = join(root, 'official');
  const user = join(root, 'user');
  const source = join(root, 'incoming');
  await writeSkill(official, 'official-skill', officialSkill);
  await writeSkill(
    source,
    'incoming-skill',
    `---
name: imported-skill
description: Imported skill.
---

Imported body.
`,
  );

  const service = createSkillService({
    store: fakeStore(),
    officialDirectory: official,
    userDirectory: user,
  });
  await service.initialize();
  const imported = await service.import(join(source, 'incoming-skill'));
  assert.ok(imported.skills.some((skill) => skill.name === 'imported-skill'));
  assert.equal((await service.load({ name: 'imported-skill' })).content, 'Imported body.');

  await assert.rejects(
    () => service.remove('official-skill'),
    (error: unknown) => error instanceof SkillError && error.code === 'skill-official',
  );

  const override = join(root, 'override');
  await writeSkill(
    override,
    'other-dir',
    `---
name: official-skill
description: A user override of the official skill.
---

User override body.
`,
  );
  const overridden = await service.import(join(override, 'other-dir'));
  assert.equal(overridden.skills.find((skill) => skill.name === 'official-skill')?.source, 'user');
  assert.equal(
    (await service.remove('official-skill')).skills.find((skill) => skill.name === 'official-skill')
      ?.source,
    'official',
  );

  await assert.rejects(
    () => service.import(join(source, 'incoming-skill')),
    (error: unknown) => error instanceof SkillError && error.code === 'skill-exists',
  );
  const removed = await service.remove('imported-skill');
  assert.equal(
    removed.skills.some((skill) => skill.name === 'imported-skill'),
    false,
  );
});

test('truncates an oversized body and reports a parse failure as a warning', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-skill-service-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const official = join(root, 'official');
  const user = join(root, 'user');
  await writeSkill(
    user,
    'large-skill',
    `---\nname: large-skill\ndescription: Large body.\n---\n${'x'.repeat(25_000)}`,
  );
  await writeSkill(user, 'bad-skill', '---\nname: bad-skill\n---\nBody');

  const service = createSkillService({
    store: fakeStore(),
    officialDirectory: official,
    userDirectory: user,
  });
  await service.initialize();
  const view = await service.view();
  assert.ok(view.warnings.some((warning) => warning.code === 'skill-description-missing'));
  const loaded = await service.load({ name: 'large-skill' });
  assert.equal(loaded.truncated, true);
  assert.ok(loaded.content.endsWith('[...truncated...]'));
});

test('keeps last good skills and reports a warning when scanning fails', async (t) => {
  const originalError = console.error;
  console.error = () => {};
  t.after(() => {
    console.error = originalError;
  });
  const root = await mkdtemp(join(tmpdir(), 'limea-skill-service-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const official = join(root, 'official');
  const user = join(root, 'user');
  await writeSkill(user, 'user-skill', userSkill);

  const store = fakeStore();
  const service = createSkillService({ store, officialDirectory: official, userDirectory: user });
  await service.initialize();
  const before = await service.view();
  assert.deepEqual(
    before.skills.map((skill) => skill.name),
    ['user-skill'],
  );

  store.fail = true;
  const after = await service.view();
  assert.deepEqual(
    after.skills.map((skill) => skill.name),
    ['user-skill'],
  );
  assert.ok(after.warnings.some((warning) => warning.code === 'skill-scan-incomplete'));
});

function fakeStore(): SkillStore & { preferences: Map<string, boolean>; fail: boolean } {
  const preferences = new Map<string, boolean>();
  return {
    preferences,
    fail: false,
    async listSkillPreferences() {
      if (this.fail) throw new Error('preference read failed');
      return [...preferences].map(([skillId, enabled]) => ({
        skillId,
        enabled,
        updatedAt: 1,
      }));
    },
    async setSkillEnabled(input) {
      preferences.set(input.skillId, input.enabled);
      return { ...input, updatedAt: Date.now() };
    },
    async removeSkillPreference(skillId) {
      preferences.delete(skillId);
    },
  };
}

async function writeSkill(root: string, directory: string, content: string): Promise<void> {
  await mkdir(join(root, directory), { recursive: true });
  await writeFile(join(root, directory, 'SKILL.md'), content);
}

test('snapshot is frozen for a run after a later disable', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-skill-snapshot-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const service = createSkillService({
    store: fakeStore(),
    officialDirectory: join(root, 'official'),
    userDirectory: join(root, 'user'),
  });
  await service.initialize();
  await writeSkill(
    join(root, 'user'),
    'frozen-skill',
    userSkill.replace(/user-skill/g, 'frozen-skill'),
  );
  await service.refresh();
  const snapshot = await service.snapshot();
  assert.deepEqual(
    snapshot.map((skill) => skill.name),
    ['frozen-skill'],
  );
  await service.setEnabled({ name: 'frozen-skill', enabled: false });
  assert.deepEqual(
    snapshot.map((skill) => skill.name),
    ['frozen-skill'],
  );
  assert.deepEqual(
    (await service.snapshot()).map((skill) => skill.name),
    [],
  );
});

test('Team rejects a disabled skill while a shared Work scan holds older preferences', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-team-skill-preferences-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const officialDirectory = join(root, 'official');
  await writeSkill(officialDirectory, 'official-skill', officialSkill);
  const store = fakeStore();
  const service = createSkillService({
    store,
    officialDirectory,
    userDirectory: join(root, 'user'),
  });
  await service.initialize();
  const captured = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const getPreferences = store.listSkillPreferences.bind(store);
  let first = true;
  store.listSkillPreferences = async () => {
    const preferences = await getPreferences();
    if (first) {
      first = false;
      captured.resolve();
      await release.promise;
    }
    return preferences;
  };
  const sharedScan = service.refresh();
  await captured.promise;
  try {
    await service.setEnabled({ name: 'official-skill', enabled: false });
    const team = service.teamCandidates();
    await setImmediate();
    release.resolve();
    assert.deepEqual(await team, []);
  } finally {
    release.resolve();
    await sharedScan;
  }
});
