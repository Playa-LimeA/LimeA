import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './open-database.ts';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const migrationsDirectory = join(project, 'src/infrastructure/database/migrations');

test('skills table persists, updates and removes durable toggles', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-skills-database-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const database = await openDatabase({
    databasePath: join(directory, 'limea.sqlite'),
    migrationsDirectory,
  });
  try {
    assert.deepEqual(database.store.listSkillPreferences(), []);

    const disabled = database.store.setSkillEnabled({ skillId: 'pdf-tools', enabled: false });
    assert.equal(disabled.skillId, 'pdf-tools');
    assert.equal(disabled.enabled, false);
    assert.equal(database.store.listSkillPreferences().length, 1);

    database.store.setSkillEnabled({ skillId: 'pdf-tools', enabled: true });
    assert.equal(database.store.listSkillPreferences()[0]?.enabled, true);

    database.store.setSkillEnabled({ skillId: 'code-review', enabled: false });
    assert.deepEqual(
      database.store.listSkillPreferences().map((item) => item.skillId),
      ['code-review', 'pdf-tools'],
    );

    database.store.removeSkillPreference('pdf-tools');
    assert.deepEqual(
      database.store.listSkillPreferences().map((item) => item.skillId),
      ['code-review'],
    );
  } finally {
    database.close();
  }
});
