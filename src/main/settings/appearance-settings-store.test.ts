import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAppearanceSettingsStore } from './appearance-settings-store.ts';
import { DEFAULT_APPEARANCE_SETTINGS } from '../../shared/contracts/appearance.ts';

test('appearance settings fall back to defaults and persist atomically', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-appearance-'));
  const filePath = join(directory, 'settings', 'appearance.json');
  const store = createAppearanceSettingsStore({ filePath });
  try {
    assert.deepEqual(await store.get(), DEFAULT_APPEARANCE_SETTINGS);
    const saved = await store.save({ accentColorId: 'indigo' });
    assert.deepEqual(saved, { accentColorId: 'indigo' });
    assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), saved);
    assert.deepEqual(await store.get(), saved);
  } finally {
    await store.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test('appearance settings reject unknown colors and corrupt files', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-appearance-'));
  const filePath = join(directory, 'appearance.json');
  const store = createAppearanceSettingsStore({ filePath });
  try {
    await assert.rejects(store.save({ accentColorId: 'nope' }), {
      code: 'invalid-appearance-settings',
    });
    await assert.rejects(store.save({ accentColorId: 'lime', extra: true }), {
      code: 'invalid-appearance-settings',
    });
    await writeFile(filePath, '{broken', 'utf8');
    await assert.rejects(store.get(), { code: 'appearance-corrupt' });
  } finally {
    await store.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});
