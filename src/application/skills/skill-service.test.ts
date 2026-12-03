import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import type { SkillStore } from '../ports/skill-store.ts';
import { createSkillService } from './skill-service.ts';
import { buildSkillCatalog } from './skill-catalog.ts';
import { SkillError } from '../../shared/contracts/skills.ts';
import { createSkillResources } from './skill-resources.ts';
import { prepareExplicitSkills, type PreparedSkillPreload } from './skill-preload.ts';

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

test('explicit selection admits a manual-only skill but model loads cannot bypass the invocation rules', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'limea-manual-skill-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const user = join(root, 'user');
  const workspace = join(root, 'workspace');
  await mkdir(workspace);
  await writeSkill(
    user,
    'user-skill',
    userSkill.replace('version: 1.0.0', 'disable-model-invocation: true'),
  );
  await writeSkill(user, 'limea-view', userSkill.replaceAll('user-skill', 'limea-view'));
  const resources = createSkillResources({
    directory: join(root, 'staging'),
    hasUnsettledCommands: async () => false,
  });
  const service = createSkillService({
    store: fakeStore(),
    officialDirectory: join(root, 'official'),
    userDirectory: user,
    resources,
    resourceWorkspaceRoots: (id) => (id === 'main' ? [workspace] : undefined),
  });
  assert.equal(
    (await service.view()).skills.find((skill) => skill.name === 'user-skill')?.userInvocable,
    true,
  );
  assert.deepEqual(
    (await service.snapshot('main')).map((item) => item.name),
    ['limea-view'],
  );
  assert.deepEqual(await service.snapshot('child', { excludeUiOnly: true }), []);
  await assert.rejects(service.load({ runId: 'child', name: 'limea-view' }), {
    code: 'skill-unknown',
  });
  await assert.rejects(service.load({ runId: 'main', name: 'user-skill' }), {
    code: 'skill-disabled',
  });
  const signal = new AbortController().signal;
  const pending = await service.prepareUserSelected({ runId: 'main', name: 'user-skill', signal });
  assert.equal(pending.result.directory, undefined);
  const result = await pending.prepareResources(signal);
  assert.ok(result.directory);
  assert.equal(result.content, pending.result.content);
  assert.equal(await resources.activate('main', result.directory, signal), true);
  const prepared = new Map<string, PreparedSkillPreload>();
  const selection = { texts: ['[$user-skill](skill://user-skill)'], signal };
  const firstPlan = await prepareExplicitSkills(service, resources, 'main', prepared, selection);
  assert.deepEqual(
    firstPlan?.candidates.map(({ name }) => name),
    ['user-skill'],
  );
  await service.setEnabled({ name: 'user-skill', enabled: false });
  await assert.rejects(pending.revalidate(signal), { code: 'skill-disabled' });
  assert.equal(await resources.readableRoot('main', result.directory, signal), undefined);
  const nextPlan = await prepareExplicitSkills(service, resources, 'main', prepared, selection);
  assert.deepEqual(nextPlan?.candidates, []);
  const notice = nextPlan?.notices[0]?.content;
  assert.ok(typeof notice === 'string');
  assert.match(notice, /user-skill.*disabled/);
});

test('a main run reads the activated body, reference, and resource list from one fixed version', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'limea-skill-pinned-version-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const user = join(root, 'user');
  const source = join(user, 'user-skill');
  const workspace = join(root, 'workspace');
  const reference = 'references/guide.md';
  await mkdir(workspace);
  await writeSkill(user, 'user-skill', userSkill);
  await mkdir(join(source, 'references'));
  await writeFile(join(source, reference), 'first reference');
  const resources = createSkillResources({
    directory: join(root, 'staging'),
    hasUnsettledCommands: async () => false,
  });
  const service = createSkillService({
    store: fakeStore(),
    officialDirectory: join(root, 'official'),
    userDirectory: user,
    resources,
    resourceWorkspaceRoots: () => [workspace],
  });
  const previous = { runId: 'main', name: 'user-skill' };
  await service.snapshot(previous.runId);
  const signal = new AbortController().signal;
  const prepared = await service.prepareUserSelected({ ...previous, signal });
  await writeFile(join(source, 'references', 'new.md'), 'included during preparation');
  const loaded = await prepared.prepareResources(signal);
  assert.ok(loaded.directory);
  assert.deepEqual(loaded.references, ['guide.md', 'new.md']);
  assert.equal(await resources.activate(previous.runId, loaded.directory, signal), true);

  await writeFile(join(source, 'SKILL.md'), userSkill.replace('# User skill', '# Updated skill'));
  await writeFile(join(source, reference), 'new reference');
  await writeFile(join(source, 'references', 'later.md'), 'created after activation');
  const again = await service.load(previous);
  assert.deepEqual(again, loaded);
  const pinned = await service.load({ ...previous, reference });
  assert.equal(pinned.content, 'first reference');
  assert.deepEqual(pinned.references, ['guide.md', 'new.md']);
  assert.equal(pinned.directory, undefined);
  await assert.rejects(service.load({ ...previous, reference: 'references/later.md' }), {
    code: 'skill-reference-invalid',
  });

  await service.snapshot('next');
  const next = await service.load({ ...previous, runId: 'next' });
  assert.match(next.content, /# Updated skill/);
  assert.deepEqual(next.references, ['guide.md', 'later.md', 'new.md']);
  assert.equal(await resources.activate('next', next.directory!, signal), true);
  assert.equal(
    (await service.load({ ...previous, runId: 'next', reference })).content,
    'new reference',
  );
});

test('main Skill calls recheck current eligibility and reject an invalidated activated copy', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'limea-skill-current-eligibility-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const user = join(root, 'user');
  const source = join(user, 'user-skill');
  const workspace = join(root, 'workspace');
  const reference = 'references/guide.md';
  await mkdir(workspace);
  await writeSkill(user, 'user-skill', userSkill);
  await mkdir(join(source, 'references'));
  await writeFile(join(source, reference), 'sample reference');
  const resources = createSkillResources({
    directory: join(root, 'staging'),
    hasUnsettledCommands: async () => false,
  });
  const service = createSkillService({
    store: fakeStore(),
    officialDirectory: join(root, 'official'),
    userDirectory: user,
    resources,
    resourceWorkspaceRoots: (runId) => (runId === 'main' ? [workspace] : undefined),
  });
  await service.snapshot('main');
  await service.snapshot('legacy');
  const input = { runId: 'main', name: 'user-skill' };
  const signal = new AbortController().signal;
  const loaded = await service.load(input);
  assert.ok(loaded.directory);
  assert.equal(await resources.activate(input.runId, loaded.directory, signal), true);

  await writeFile(
    join(source, 'SKILL.md'),
    userSkill.replace('version: 1.0.0', 'disable-model-invocation: true'),
  );
  await assert.rejects(service.load(input), { code: 'skill-disabled' });
  await assert.rejects(service.load({ ...input, reference }), { code: 'skill-disabled' });
  assert.equal(await resources.readableRoot(input.runId, loaded.directory, signal), undefined);
  await writeFile(join(source, 'SKILL.md'), userSkill);

  await service.setEnabled({ name: input.name, enabled: false });
  await assert.rejects(service.load(input), { code: 'skill-disabled' });
  await assert.rejects(service.load({ ...input, reference }), { code: 'skill-disabled' });
  assert.equal(
    (await service.load({ ...input, runId: 'legacy', reference })).content,
    'sample reference',
  );
  await service.setEnabled({ name: input.name, enabled: true });

  await writeFile(join(loaded.directory, reference), 'changed copy');
  await assert.rejects(service.load(input), { code: 'skill-stale' });
  await assert.rejects(service.load({ ...input, reference }), { code: 'skill-stale' });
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
