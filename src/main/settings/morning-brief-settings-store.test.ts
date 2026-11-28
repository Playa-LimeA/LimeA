import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createMorningBriefSettingsStore } from './morning-brief-settings-store.ts';

test('晨报天气授权默认关闭，保存后在新实例恢复，非法字段不覆盖旧值', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-morning-brief-settings-'));
  const filePath = join(directory, 'settings', 'morning-brief.json');
  const store = createMorningBriefSettingsStore({ filePath });
  try {
    assert.deepEqual(await store.get(), { weatherSearchAuthorized: false });
    await store.save({ weatherSearchAuthorized: true });
    await assert.rejects(store.save({ weatherSearchAuthorized: 'yes' }));
    await assert.rejects(store.save({ weatherSearchAuthorized: true, extra: 1 }));
    const restored = createMorningBriefSettingsStore({ filePath });
    assert.deepEqual(await restored.get(), { weatherSearchAuthorized: true });
    await restored.dispose();
    assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), {
      weatherSearchAuthorized: true,
    });
  } finally {
    await store.dispose();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('损坏设置文件不会静默放行，关闭后拒绝写入', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-morning-brief-settings-'));
  const filePath = join(directory, 'morning-brief.json');
  const store = createMorningBriefSettingsStore({ filePath });
  try {
    await store.save({ weatherSearchAuthorized: false });
    await store.dispose();
    await assert.rejects(store.save({ weatherSearchAuthorized: true }), {
      code: 'morning-brief-store-closed',
    });
    await writeFile(filePath, '{corrupt');
    const corrupt = createMorningBriefSettingsStore({ filePath });
    await assert.rejects(corrupt.get(), { code: 'morning-brief-corrupt' });
    await corrupt.dispose();
  } finally {
    await store.dispose();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
