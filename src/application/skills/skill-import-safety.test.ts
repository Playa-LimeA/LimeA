import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SkillStore } from '../ports/skill-store.ts';
import { createSkillService } from './skill-service.ts';
import { SkillError } from '../../shared/contracts/skills.ts';

test('refuses to import a directory below itself and leaves no nested copy', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-skill-import-safety-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const user = join(root, 'user');
  const official = join(root, 'official');
  await mkdir(user, { recursive: true });
  await writeFile(
    join(user, 'SKILL.md'),
    `---
name: root-skill
description: Root skill fixture.
---

Root body.
`,
  );

  const service = createSkillService({
    store: fakeStore(),
    officialDirectory: official,
    userDirectory: user,
  });
  await service.initialize();

  await assert.rejects(
    () => service.import(user),
    (error: unknown) => error instanceof SkillError && error.code === 'skill-invalid',
  );
  assert.deepEqual(await readdir(user), ['SKILL.md']);
});

function fakeStore(): SkillStore {
  return {
    async listSkillPreferences() {
      return [];
    },
    async setSkillEnabled(input) {
      return { ...input, updatedAt: Date.now() };
    },
    async removeSkillPreference() {},
  };
}

test('concurrent imports keep one complete target and clean temporary directories', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-skill-import-race-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const user = join(root, 'user');
  const official = join(root, 'official');
  const source = join(root, 'incoming', 'race-skill');
  await mkdir(source, { recursive: true });
  await writeFile(
    join(source, 'SKILL.md'),
    `---
name: race-skill
description: Race fixture.
---

Race body.
`,
  );

  const service = createSkillService({
    store: fakeStore(),
    officialDirectory: official,
    userDirectory: user,
  });
  await service.initialize();
  const results = await Promise.allSettled([service.import(source), service.import(source)]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  const rejected = results.find((result) => result.status === 'rejected');
  assert.ok(rejected?.status === 'rejected');
  assert.ok(rejected.reason instanceof SkillError);
  assert.equal(rejected.reason.code, 'skill-exists');
  assert.equal(
    await readFile(join(user, 'race-skill', 'SKILL.md'), 'utf8'),
    `---
name: race-skill
description: Race fixture.
---

Race body.
`,
  );
  assert.deepEqual(await readdir(user), ['race-skill']);
});

test('startup clears stale import temporary directories only', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-skill-import-clean-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const user = join(root, 'user');
  await mkdir(user, { recursive: true });
  const stale = join(user, '.stale.tmp-123e4567-e89b-12d3-a456-426614174000');
  await mkdir(stale);
  await writeFile(join(stale, 'SKILL.md'), 'stale');
  await mkdir(join(user, '.stale.tmp-not-a-uuid'));
  await mkdir(join(user, '.hidden-skill'));

  const service = createSkillService({
    store: fakeStore(),
    officialDirectory: join(root, 'official'),
    userDirectory: user,
  });
  await service.initialize();
  assert.deepEqual((await readdir(user)).sort(), ['.hidden-skill', '.stale.tmp-not-a-uuid']);
});
