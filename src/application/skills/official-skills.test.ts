import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SkillStore } from '../ports/skill-store.ts';
import { createSkillService } from './skill-service.ts';
import { parseSkillDocument, scanSkillRoot } from './skill-scanner.ts';

const skills = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills');

test('official limea-guide parses and ships its references', async () => {
  const result = await scanSkillRoot(skills, 'official');
  const guide = result.skills.find((skill) => skill.name === 'limea-guide');
  assert.ok(guide, 'limea-guide should be discovered');
  assert.match(guide.description, /LimeA/);
  assert.deepEqual(guide.references, [
    'limea-basics.md',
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
