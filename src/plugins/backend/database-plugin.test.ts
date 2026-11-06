import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createPluginService } from '../../application/plugins/plugin-service.ts';
import { createAbilityPluginHost } from './plugin-host.ts';
import { DEFAULT_PLUGIN_STATE } from '../../shared/contracts/plugin-management.ts';

test('插件注册数据库、重复标识拒绝、明确升级、失败隔离和重新启用贯穿宿主生命周期', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-db-plugin-'));
  let state = structuredClone(DEFAULT_PLUGIN_STATE);
  const options = {
    dataDirectory: directory,
    resolveCredential: async () => null,
    store: {
      async getPluginState() {
        return structuredClone(state);
      },
      async savePluginState(input: { state: typeof state; expectedRevision: number }) {
        assert.equal(input.expectedRevision, state.revision);
        state = structuredClone(input.state);
        return state;
      },
    },
  };
  let service = createPluginService({
    ...options,
    host: createAbilityPluginHost(undefined, undefined, { dataRoot: directory }),
  });
  const source = join(directory, 'source');
  const write = async (id: string, version: string, extra: { id: string; sql: string }[] = []) => {
    await mkdir(source, { recursive: true });
    await writeFile(
      join(source, 'limea.plugin.json'),
      JSON.stringify({
        id,
        name: id,
        version,
        apiVersion: 5,
        hostVersion: '>=0.1.0 <1',
        entry: 'backend.mjs',
      }),
    );
    const migrations = [
      {
        id: '1000_initial',
        sql: 'CREATE TABLE scores(id INTEGER PRIMARY KEY, value INTEGER); INSERT INTO scores VALUES(1,0);',
      },
      ...extra,
    ];
    await writeFile(
      join(source, 'backend.mjs'),
      `export async function apply(ctx) {
      const db = await ctx.storage.openDatabase({name:'game', migrations:${JSON.stringify(migrations)}});
      ctx.commands.register('read', () => db.get('SELECT * FROM scores'));
      ctx.commands.register('increment', async () => { await db.run('UPDATE scores SET value=value+1'); return db.get('SELECT * FROM scores'); });
    }`,
    );
  };
  const read = (pluginId = 'test.game') => service.command({ pluginId, method: 'read' });
  try {
    await service.initialize();
    await write('test.game', '1.0.0');
    await service.import(source);
    await service.enable('test.game', true);
    assert.equal(service.settings().plugins[0]?.status, 'active');
    await service.command({ pluginId: 'test.game', method: 'increment' });
    await assert.rejects(service.import(source), { code: 'search-plugin-duplicate-id' });
    await write('test.other', '1.0.0');
    await assert.rejects(service.import(source, 'test.game'), {
      code: 'search-plugin-update-target',
    });
    await service.import(source);
    await service.enable('test.other', true);
    assert.deepEqual((await read('test.other')).result, { id: 1, value: 0 });
    const upgrade = {
      id: '1001_label',
      sql: "ALTER TABLE scores ADD COLUMN label TEXT NOT NULL DEFAULT 'kept';",
    };
    await write('test.game', '1.1.0', [upgrade]);
    await assert.rejects(service.import(source), { code: 'search-plugin-duplicate-id' });
    await service.import(source, 'test.game');
    assert.equal(
      service.settings().plugins.find((p) => p.id === 'test.game')?.status,
      'pending-restart',
    );
    await assert.rejects(read());
    await service.dispose();
    service = createPluginService({
      ...options,
      host: createAbilityPluginHost(undefined, undefined, { dataRoot: directory }),
    });
    await service.initialize();
    assert.deepEqual((await read()).result, { id: 1, value: 1, label: 'kept' });
    await service.enable('test.game', false);
    await assert.rejects(read());
    await service.enable('test.game', true);
    assert.deepEqual((await read()).result, { id: 1, value: 1, label: 'kept' });
    await write('test.game', '1.2.0', [
      upgrade,
      { id: '1002_fail', sql: 'UPDATE scores SET value=99; INSERT INTO missing VALUES(1);' },
    ]);
    await service.import(source, 'test.game');
    await service.dispose();
    service = createPluginService({
      ...options,
      host: createAbilityPluginHost(undefined, undefined, { dataRoot: directory }),
    });
    await service.initialize();
    assert.equal(service.settings().plugins.find((p) => p.id === 'test.game')?.status, 'failed');
    assert.deepEqual((await read('test.other')).result, { id: 1, value: 0 });
    await write('test.game', '1.3.0', [
      upgrade,
      { id: '1002_fixed', sql: 'CREATE INDEX scores_value ON scores(value);' },
    ]);
    await service.import(source, 'test.game');
    await service.dispose();
    service = createPluginService({
      ...options,
      host: createAbilityPluginHost(undefined, undefined, { dataRoot: directory }),
    });
    await service.initialize();
    assert.deepEqual((await read()).result, { id: 1, value: 1, label: 'kept' });
    await service.remove('test.game');
    await service.import(source);
    await service.enable('test.game', true);
    assert.deepEqual((await read()).result, { id: 1, value: 1, label: 'kept' });
  } finally {
    await service.dispose();
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-db-plugin-'))));
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  }
});
