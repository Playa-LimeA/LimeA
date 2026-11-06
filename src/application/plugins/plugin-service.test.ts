import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createPluginService } from './plugin-service.ts';
import { createSearchService } from '../search/search-service.ts';
import { createAbilityPluginHost, importPlugin } from '../../plugins/backend/plugin-host.ts';
import { DEFAULT_SEARCH_STATE } from '../../shared/contracts/web-search.ts';
import type { PluginState } from '../../shared/contracts/plugin-management.ts';

test('启动恢复隔离失败插件，搜索停止不关闭共享宿主，保存失败不撤销已启用能力', async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-plugin-service-'));
  const host = createAbilityPluginHost(undefined, undefined, { dataRoot: root });
  let state: PluginState = { revision: 7, plugins: [] };
  let rejectSave = false;
  const service = createPluginService({
    host,
    dataDirectory: root,
    store: {
      getPluginState: async () => structuredClone(state),
      async savePluginState(input) {
        assert.equal(input.expectedRevision, state.revision);
        if (rejectSave) throw new Error('disk-full');
        state = structuredClone(input.state);
        return structuredClone(state);
      },
    },
  });
  const search = createSearchService({
    host,
    store: {
      getSearchState: async () => structuredClone(DEFAULT_SEARCH_STATE),
      saveSearchState: async () => assert.fail('插件操作不写搜索配置'),
    },
    resolveCredential: async () => null,
  });
  try {
    for (const id of ['fixture.bad', 'fixture.good']) {
      const source = join(root, id);
      await mkdir(source);
      await writeFile(
        join(source, 'limea.plugin.json'),
        JSON.stringify({
          id,
          name: id,
          version: '1.0.0',
          apiVersion: 5,
          hostVersion: '>=0.1.0',
          entry: 'backend.mjs',
        }),
      );
      await writeFile(
        join(source, 'backend.mjs'),
        id.endsWith('bad')
          ? 'export function apply() { throw new Error("fixture-load-failed"); }'
          : 'export function apply(ctx) { ctx.commands.register("ping", () => "pong"); }',
      );
      state.plugins.push({
        ...(await importPlugin(source, join(root, 'managed'))),
        enabled: true,
        pendingUpdate: true,
      });
    }
    await service.initialize();
    await search.initialize();
    assert.equal(state.revision, 8);
    assert.ok(state.plugins.every((record) => !record.pendingUpdate));
    assert.deepEqual(
      service.settings().plugins.map((plugin) => plugin.status),
      ['failed', 'active'],
    );
    assert.ok(service.settings().plugins[0]?.reason);
    assert.ok(host.providers.has('limea.anysearch'));
    assert.equal('plugins' in search.settings(), false);
    assert.equal(search.settings().revision, 0);
    await search.dispose();
    assert.deepEqual(await service.command({ pluginId: 'fixture.good', method: 'ping' }), {
      result: 'pong',
    });
    rejectSave = true;
    await assert.rejects(service.enable('fixture.good', false), /disk-full/);
    assert.equal(service.settings().plugins[1]?.status, 'active');
    assert.deepEqual(await service.command({ pluginId: 'fixture.good', method: 'ping' }), {
      result: 'pong',
    });
    rejectSave = false;
    await service.enable('fixture.good', false);
    await assert.rejects(service.command({ pluginId: 'fixture.good', method: 'ping' }));
    assert.equal(service.resources().length, 0);
  } finally {
    await search.dispose();
    await service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('插件状态读取失败阻断初始化，不以空插件列表掩盖数据库错误', async () => {
  const host = createAbilityPluginHost();
  const service = createPluginService({
    host,
    dataDirectory: tmpdir(),
    store: {
      getPluginState: async () => {
        throw new Error('database-unavailable');
      },
      savePluginState: async () => assert.fail('未读取成功不能保存'),
    },
  });
  try {
    await assert.rejects(service.initialize(), /database-unavailable/);
    assert.equal(host.records.size, 0);
  } finally {
    await service.dispose();
  }
});
