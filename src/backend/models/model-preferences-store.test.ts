import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createModelPreferencesStore } from './model-preferences-store.ts';

test('模型偏好设置原子保存、重新读取并拒绝无效值', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-model-preferences-'));
  const file = join(directory, 'settings.json');
  const store = createModelPreferencesStore(file);
  try {
    assert.deepEqual(await store.get(), {
      timeoutMs: 300_000,
      retryCount: 2,
      contextCompactThresholdPercent: 80,
      contextCompactionMode: 'standard',
      contextCompactionKeepTurns: 3,
      maxOutputTokens: null,
    });
    const expected = { timeoutMs: 600_000, retryCount: 5, contextCompactThresholdPercent: 73 };
    assert.deepEqual(await store.save(expected), expected);
    await assert.rejects(store.save({ timeoutMs: 1, retryCount: 6 }));
    await assert.rejects(store.save({ ...expected, contextCompactThresholdPercent: 101 }));
    assert.deepEqual(await createModelPreferencesStore(file).get(), expected);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), expected);
    for (const contextCompactionKeepTurns of [0, -1, 2.5, 11])
      await assert.rejects(store.save({ ...expected, contextCompactionKeepTurns }));
    await assert.rejects(store.save({ ...expected, contextCompactionMode: 'unknown' }));
    for (const maxOutputTokens of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])
      await assert.rejects(store.save({ ...expected, maxOutputTokens }));
    for (const maxOutputTokens of [16384, null]) {
      await store.save({ ...expected, maxOutputTokens });
      assert.equal(
        (await createModelPreferencesStore(file).get()).maxOutputTokens,
        maxOutputTokens,
      );
    }
  } finally {
    await store.dispose();
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-model-preferences-'))));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
