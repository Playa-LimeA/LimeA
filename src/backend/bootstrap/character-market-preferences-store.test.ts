import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCharacterMarketPreferencesStore } from './character-market-preferences-store.ts';

test('下载源默认 GitHub，保存后新实例恢复，非法值不覆盖旧值', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-market-source-'));
  const filePath = join(directory, 'settings', 'character-market.json');
  const store = createCharacterMarketPreferencesStore(filePath);
  try {
    assert.deepEqual(await store.get(), { source: 'github' });
    await store.save({ source: 'gitcode' });
    await assert.rejects(store.save({ source: 'gitee' }));
    await assert.rejects(store.save({ source: 'gitcode', extra: true }));
    const restored = createCharacterMarketPreferencesStore(filePath);
    assert.deepEqual(await restored.get(), { source: 'gitcode' });
    await restored.dispose();
    assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), { source: 'gitcode' });
  } finally {
    await store.dispose();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('保存串行排空，损坏文件显式报错且关闭后拒绝写入', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-market-source-'));
  const filePath = join(directory, 'character-market.json');
  const store = createCharacterMarketPreferencesStore(filePath);
  try {
    const saves = await Promise.allSettled([
      store.save({ source: 'gitcode' }),
      store.save({ source: 'gitee' }),
      store.save({ source: 'github' }),
    ]);
    assert.deepEqual(
      saves.map((item) => item.status),
      ['fulfilled', 'rejected', 'fulfilled'],
    );
    await store.dispose();
    await assert.rejects(store.save({ source: 'gitcode' }), {
      message: 'character-market-preferences-closed',
    });
    await writeFile(filePath, '{broken');
    const corrupt = createCharacterMarketPreferencesStore(filePath);
    await assert.rejects(corrupt.get());
    await corrupt.dispose();
  } finally {
    await store.dispose();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
