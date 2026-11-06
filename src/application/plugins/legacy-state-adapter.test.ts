import assert from 'node:assert/strict';
import test from 'node:test';
import { createLegacyPluginSearchStores } from './legacy-state-adapter.ts';
import { DEFAULT_SEARCH_STATE } from '../../shared/contracts/web-search.ts';
import { pluginRecordSchema } from '../../shared/contracts/plugin-management.ts';

test('拆表前搜索和插件并发写入合并最新快照，失败写入不推进任一修订号', async () => {
  let saved = structuredClone(DEFAULT_SEARCH_STATE);
  let fail = false;
  const stores = createLegacyPluginSearchStores({
    getSearchState: async () => structuredClone(saved),
    async saveSearchState(input) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(input.expectedRevision, saved.revision);
      if (fail) throw new Error('disk-full');
      saved = structuredClone(input.state);
      return structuredClone(saved);
    },
  });
  const record = pluginRecordSchema.parse({
    manifest: {
      id: 'fixture.state',
      name: 'State',
      version: '1.0.0',
      apiVersion: 5,
      hostVersion: '>=0.1.0',
      entry: 'backend.mjs',
    },
    directory: 'fixture',
    digest: 'a'.repeat(64),
    enabled: false,
  });
  await Promise.all([
    stores.search.saveSearchState({
      expectedRevision: 0,
      state: { ...DEFAULT_SEARCH_STATE, revision: 1, selectedProviderId: 'fixture.search' },
    }),
    stores.plugins.savePluginState({
      expectedRevision: 0,
      state: { revision: 1, plugins: [record] },
    }),
  ]);
  assert.equal(saved.revision, 2);
  assert.equal(saved.selectedProviderId, 'fixture.search');
  assert.deepEqual(saved.plugins, [record]);
  assert.equal((await stores.search.getSearchState()).revision, 1);
  assert.equal((await stores.plugins.getPluginState()).revision, 1);
  fail = true;
  await assert.rejects(
    stores.plugins.savePluginState({ expectedRevision: 1, state: { revision: 2, plugins: [] } }),
    /disk-full/,
  );
  assert.equal((await stores.plugins.getPluginState()).revision, 1);
  fail = false;
  await stores.search.saveSearchState({
    expectedRevision: 1,
    state: { ...DEFAULT_SEARCH_STATE, revision: 2, selectedProviderId: null },
  });
  assert.deepEqual(saved.plugins, [record]);
  await assert.rejects(
    stores.plugins.savePluginState({ expectedRevision: 0, state: { revision: 1, plugins: [] } }),
  );
});
