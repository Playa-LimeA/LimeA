import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createAskSettingsStore } from './ask-settings-store.ts';

test('询问时限默认关闭，已保存档位在新实例恢复，非法设置不覆盖旧值', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-ask-settings-'));
  const filePath = join(directory, 'settings', 'ask.json');
  const store = createAskSettingsStore({ filePath });
  try {
    assert.deepEqual(await store.get(), { askAnswerTimeoutMs: null });
    await store.save({ askAnswerTimeoutMs: 60000 });
    await assert.rejects(store.save({ askAnswerTimeoutMs: 60001 }));
    await assert.rejects(store.save({ askAnswerTimeoutMs: 60000, extra: true }));
    const restored = createAskSettingsStore({ filePath });
    assert.deepEqual(await restored.get(), { askAnswerTimeoutMs: 60000 });
    await restored.dispose();
    assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), { askAnswerTimeoutMs: 60000 });
  } finally {
    await store.dispose();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('设置保存串行排空，损坏文件不会静默回退为无限等待', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-ask-settings-'));
  const filePath = join(directory, 'ask.json');
  const store = createAskSettingsStore({ filePath });
  try {
    const saves = await Promise.allSettled([
      store.save({ askAnswerTimeoutMs: 30000 }),
      store.save({ askAnswerTimeoutMs: -1 }),
      store.save({ askAnswerTimeoutMs: 120000 }),
    ]);
    assert.deepEqual(
      saves.map((item) => item.status),
      ['fulfilled', 'rejected', 'fulfilled'],
    );
    await store.dispose();
    assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), { askAnswerTimeoutMs: 120000 });
    await assert.rejects(store.save({ askAnswerTimeoutMs: null }), { code: 'ask-store-closed' });
    await writeFile(filePath, '{broken');
    const corrupt = createAskSettingsStore({ filePath });
    await assert.rejects(corrupt.get(), { code: 'ask-corrupt' });
    await corrupt.dispose();
  } finally {
    await store.dispose();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
