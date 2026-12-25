import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { loadMigrations, migrateDatabase } from './migrations.ts';
import { openDatabase } from './open-database.ts';
import { createDatabaseClient } from './client.ts';
import { createRepositories } from './repositories.ts';
import { parsePluginManifest } from '../../shared/contracts/plugin-manifest.ts';
import { pluginToolName } from '../../harness/ports/plugin-tool-name.ts';
import { StorageError } from './errors.ts';
import { DEFAULT_SEARCH_STATE } from '../../shared/contracts/web-search.ts';
import type { PluginTeamDirectGrant } from '../../application/ports/plugin-store.ts';
import {
  pluginRecordSchema,
  pluginStateSchema,
  DEFAULT_PLUGIN_STATE,
} from '../../shared/contracts/plugin-management.ts';

const resources = fileURLToPath(new URL('./migrations', import.meta.url));
const migrations = loadMigrations(resources);
const previous = migrations.filter((migration) => migration.id < '0057');
const record = pluginRecordSchema.parse({
  manifest: {
    id: 'fixture.persist',
    name: '持久插件',
    version: '1.0.0',
    apiVersion: 5,
    hostVersion: '>=0.1.0',
    entry: 'backend.mjs',
  },
  directory: 'unchanged/search-plugins/fixture',
  digest: 'a'.repeat(64),
  enabled: true,
  category: 'efficiency',
  pendingUpdate: true,
});
const legacy = {
  revision: 17,
  selectedProviderId: 'fixture.search',
  sources: {
    'fixture.search': {
      config: {
        endpoint: 'https://example.com/',
        credentialConfigured: true,
        options: { nested: [1, '中', null] },
      },
      credential: 'encrypted-reference',
      revision: 9,
    },
  },
  plugins: [record],
};
async function seed(db: DatabaseSync) {
  await migrateDatabase(
    db,
    previous,
    () => {},
    async () => assert.fail('新库无升级备份'),
  );
  db.prepare('INSERT INTO web_search_settings VALUES(1,?)').run(JSON.stringify(legacy));
}

test('旧插件记录缺少 category 与 viewMode 时保持兼容', () => {
  const legacyRecord = { ...record };
  delete legacyRecord.category;
  assert.equal(pluginRecordSchema.parse(legacyRecord).category, undefined);
  assert.equal(
    pluginStateSchema.parse({ revision: 1, plugins: [legacyRecord] }).viewMode,
    undefined,
  );
});

test('0057 拆表保留来源、凭据、启用与待重启状态，升级备份保留原快照', async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-plugin-settings-'));
  const databasePath = join(root, 'limea.sqlite');
  try {
    const old = new DatabaseSync(databasePath);
    try {
      await seed(old);
    } finally {
      old.close();
    }
    const database = await openDatabase({ databasePath, migrationsDirectory: resources });
    const { plugins, ...search } = legacy;
    try {
      assert.deepEqual(database.store.getSearchState(), search);
      assert.deepEqual(database.store.getPluginState(), { revision: 17, plugins });
    } finally {
      database.close();
    }
    const backups = await readdir(join(root, 'backups'));
    assert.equal(backups.length, 1);
    const backup = new DatabaseSync(join(root, 'backups', backups[0]!), { readOnly: true });
    try {
      assert.deepEqual(
        JSON.parse(
          String(backup.prepare('SELECT payload FROM web_search_settings').get()!['payload']),
        ),
        legacy,
      );
      assert.equal(
        backup.prepare("SELECT 1 FROM sqlite_master WHERE name='plugin_settings'").get(),
        undefined,
      );
    } finally {
      backup.close();
    }
    const reopened = await openDatabase({ databasePath, migrationsDirectory: resources });
    try {
      assert.deepEqual(reopened.store.getPluginState(), { revision: 17, plugins });
    } finally {
      reopened.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('备份失败或拆表后的迁移失败均回滚整个升级，旧快照可继续读取', async () => {
  for (const failure of ['backup', 'sql']) {
    const db = new DatabaseSync(':memory:');
    try {
      await seed(db);
      const sql = 'INSERT INTO missing_plugin_settings_table VALUES(1);';
      const upgrade =
        failure === 'sql'
          ? [
              ...migrations,
              {
                id: '0058_fixture_failure',
                sql,
                checksum: createHash('sha256').update(sql).digest('hex'),
              },
            ]
          : migrations;
      await assert.rejects(
        migrateDatabase(
          db,
          upgrade,
          () => {},
          async () => {
            if (failure === 'backup') throw new Error('backup-failed');
          },
        ),
      );
      assert.deepEqual(
        JSON.parse(String(db.prepare('SELECT payload FROM web_search_settings').get()!['payload'])),
        legacy,
      );
      assert.equal(
        db.prepare("SELECT 1 FROM sqlite_master WHERE name='plugin_settings'").get(),
        undefined,
      );
      assert.equal(
        db.prepare("SELECT 1 FROM _limea_migrations WHERE id='0057_plugin_settings'").get(),
        undefined,
      );
    } finally {
      db.close();
    }
  }
});

test('真实数据库线程独立读写插件和搜索修订号，并发更新不互相覆盖', async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-plugin-worker-'));
  const options = {
    workerPath: fileURLToPath(new URL('./worker.ts', import.meta.url)),
    databasePath: join(root, 'state.sqlite'),
    migrationsDirectory: resources,
  };
  let client = createDatabaseClient(options);
  try {
    await client.ready;
    assert.deepEqual(await client.store.getPluginState(), DEFAULT_PLUGIN_STATE);
    assert.deepEqual(await client.store.getSearchState(), DEFAULT_SEARCH_STATE);
    const search = { ...DEFAULT_SEARCH_STATE, revision: 1, selectedProviderId: 'fixture.search' };
    const plugins = { revision: 1, viewMode: 'list' as const, plugins: [record] };
    await Promise.all([
      client.store.saveSearchState({ expectedRevision: 0, state: search }),
      client.store.savePluginState({ expectedRevision: 0, state: plugins }),
    ]);
    await assert.rejects(
      client.store.savePluginState({ expectedRevision: 0, state: { revision: 1, plugins: [] } }),
      (error) => error instanceof StorageError && error.detail.code === 'plugin-settings-conflict',
    );
    await assert.rejects(
      client.store.saveSearchState({ expectedRevision: 0, state: search }),
      (error) => error instanceof StorageError && error.detail.code === 'search-settings-conflict',
    );
    await client.close();
    client = createDatabaseClient(options);
    await client.ready;
    assert.deepEqual(await client.store.getSearchState(), search);
    assert.deepEqual(await client.store.getPluginState(), plugins);
  } finally {
    await client.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('清单解析失败的插件进入隔离区，其余插件与保存不受影响', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    await migrateDatabase(
      db,
      migrations,
      () => {},
      async () => {},
    );
    const store = createRepositories(db);
    store.savePluginState({ expectedRevision: 0, state: { revision: 1, plugins: [record] } });
    // 模拟规则收紧后不再合法的旧记录：接口 12 却缺 access。
    db.prepare('UPDATE plugin_settings SET payload=? WHERE singleton=1').run(
      JSON.stringify({
        revision: 1,
        plugins: [
          record,
          {
            ...record,
            directory: 'broken/search-plugins/fixture',
            manifest: {
              ...record.manifest,
              apiVersion: 12,
              tools: [
                { id: 'run', name: 'Run', description: 'Run', inputSchema: {}, modes: ['work'] },
              ],
            },
          },
        ],
      }),
    );
    const state = store.getPluginState();
    assert.equal(state.plugins.length, 1);
    assert.equal(state.plugins[0]!.directory, record.directory);
    const quarantine = () =>
      JSON.parse(
        String(
          (
            db.prepare('SELECT quarantine FROM plugin_settings WHERE singleton=1').get() as {
              quarantine: string;
            }
          ).quarantine,
        ),
      ) as { directory: string; error: string; record?: unknown }[];
    assert.equal(quarantine().length, 1);
    assert.match(quarantine()[0]!.error, /access/);
    // 原始记录保留在隔离区：payload 会被下一次保存改写成合法集合。
    assert.ok(quarantine()[0]!.record);
    // 保存合法状态不清理隔离区：诊断数据不能因为一次保存丢失。
    store.savePluginState({ expectedRevision: 1, state: { revision: 2, plugins: [record] } });
    assert.equal(store.getPluginState().revision, 2);
    assert.equal(quarantine().length, 1);
  } finally {
    db.close();
  }
});

test('插件存储保留 1 MiB 上限，超限失败不写入或推进修订号', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    await migrateDatabase(
      db,
      migrations,
      () => {},
      async () => {},
    );
    const store = createRepositories(db);
    const oversized = pluginRecordSchema.parse({
      ...record,
      manifest: { ...record.manifest, resources: Array(2048).fill('a'.repeat(512)) },
    });
    assert.throws(
      () =>
        store.savePluginState({
          expectedRevision: 0,
          state: { revision: 1, plugins: [oversized] },
        }),
      (error) => error instanceof StorageError && error.detail.code === 'plugin-settings-invalid',
    );
    assert.deepEqual(store.getPluginState(), DEFAULT_PLUGIN_STATE);
    store.savePluginState({ expectedRevision: 0, state: { revision: 1, plugins: [record] } });
    assert.equal(store.getPluginState().revision, 1);
    assert.deepEqual(store.getSearchState(), DEFAULT_SEARCH_STATE);
  } finally {
    db.close();
  }
});

test('团队私聊连接许可通过数据库线程保存，跨重启保留并可删除', async () => {
  const root = await mkdtemp(join(tmpdir(), 'limea-plugin-team-direct-'));
  const databasePath = join(root, 'limea.sqlite');
  const grant: PluginTeamDirectGrant = {
    pluginId: 'connectors.notion',
    installationId: randomUUID(),
    digest: 'a'.repeat(64),
    connectionId: randomUUID(),
    generation: 2,
    grantVersion: 3,
  };
  const { pluginId, ...identity } = grant;
  try {
    const first = createDatabaseClient({
      workerPath: fileURLToPath(new URL('./worker.ts', import.meta.url)),
      databasePath,
      migrationsDirectory: resources,
    });
    try {
      await first.ready;
      assert.deepEqual(await first.store.listPluginTeamDirectGrants(), []);
      await first.store.setPluginTeamDirectGrant({ pluginId, grant: identity });
      assert.deepEqual(await first.store.listPluginTeamDirectGrants(), [grant]);
    } finally {
      await first.close();
    }
    const reopened = createDatabaseClient({
      workerPath: fileURLToPath(new URL('./worker.ts', import.meta.url)),
      databasePath,
      migrationsDirectory: resources,
    });
    try {
      await reopened.ready;
      assert.deepEqual(await reopened.store.listPluginTeamDirectGrants(), [grant]);
      await reopened.store.setPluginTeamDirectGrant({ pluginId, grant: null });
      assert.deepEqual(await reopened.store.listPluginTeamDirectGrants(), []);
    } finally {
      await reopened.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('团队私聊迁移清除未绑定的旧许可，插件移除与新许可清理同时提交', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    await migrateDatabase(
      db,
      migrations.filter(({ id }) => id < '0124'),
      () => {},
      async () => assert.fail('新库无升级备份'),
    );
    db.prepare('INSERT INTO plugin_team_direct_access VALUES (?, 1, 0)').run('connectors.notion');
    await migrateDatabase(
      db,
      migrations,
      () => {},
      async () => {},
    );
    const store = createRepositories(db);
    assert.deepEqual(store.listPluginTeamDirectGrants(), []);
    const plugin = {
      ...record,
      installationId: randomUUID(),
      manifest: { ...record.manifest, id: 'connectors.notion' },
    };
    const grant = {
      installationId: plugin.installationId,
      digest: plugin.digest,
      connectionId: randomUUID(),
      generation: 1,
      grantVersion: 1,
    };
    store.savePluginState({ expectedRevision: 0, state: { revision: 1, plugins: [plugin] } });
    store.setPluginTeamDirectGrant({ pluginId: plugin.manifest.id, grant });
    db.exec(
      "CREATE TRIGGER reject_grant_delete BEFORE DELETE ON plugin_team_direct_access BEGIN SELECT RAISE(ABORT, 'grant-delete-failed'); END;",
    );
    const remove = { expectedRevision: 1, state: { revision: 2, plugins: [] } };
    assert.throws(() => store.savePluginState(remove), /grant-delete-failed/);
    assert.deepEqual(store.getPluginState(), { revision: 1, plugins: [plugin] });
    assert.deepEqual(store.listPluginTeamDirectGrants(), [
      { ...grant, pluginId: plugin.manifest.id },
    ]);
    db.exec('DROP TRIGGER reject_grant_delete');
    store.savePluginState(remove);
    assert.deepEqual(store.getPluginState(), remove.state);
    assert.deepEqual(store.listPluginTeamDirectGrants(), []);

    const reinstalled = { ...plugin, installationId: randomUUID() };
    store.savePluginState({
      expectedRevision: 2,
      state: { revision: 3, plugins: [reinstalled] },
    });
    assert.deepEqual(store.listPluginTeamDirectGrants(), []);
  } finally {
    db.close();
  }
});

test('插件卸载、停用与更新仅清理该插件的群聊授权，不影响其他插件', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    await migrateDatabase(
      db,
      migrations,
      () => {},
      async () => {},
    );
    const store = createRepositories(db);
    const roomId = 'room:cleanup';
    db.prepare('INSERT INTO team_groups(room_id, name, created_at) VALUES(?,?,?)').run(
      roomId,
      '清理测试群',
      1,
    );
    const todoistInstall = randomUUID();
    const didaInstall = randomUUID();
    const todoistDigest = '1'.repeat(64);
    const didaDigest = '2'.repeat(64);
    const todoistConn = randomUUID();
    const didaConn = randomUUID();
    const localInstall = randomUUID();
    const localDigest = '5'.repeat(64);

    store.savePluginState({
      expectedRevision: 0,
      state: {
        revision: 1,
        plugins: [
          {
            ...record,
            pendingUpdate: false,
            installationId: todoistInstall,
            digest: todoistDigest,
            manifest: parsePluginManifest({
              id: 'connectors.todoist',
              name: 'Todoist',
              version: '1.0.0',
              apiVersion: 19,
              hostVersion: '>=0.1.0',
              entry: 'backend.mjs',
              connections: [{ provider: 'todoist', permissionSet: 'todoist-read-write' }],
              tools: [
                {
                  id: 'list_tasks',
                  name: '查询待办任务',
                  description: 'list',
                  modes: ['chat', 'group'],
                  access: 'read',
                  inputSchema: { type: 'object' },
                },
              ],
            }),
          },
          {
            ...record,
            pendingUpdate: false,
            installationId: didaInstall,
            digest: didaDigest,
            manifest: parsePluginManifest({
              id: 'connectors.dida365',
              name: '滴答清单',
              version: '1.0.0',
              apiVersion: 19,
              hostVersion: '>=0.1.0',
              entry: 'backend.mjs',
              connections: [{ provider: 'dida365', permissionSet: 'dida365-read-write' }],
              tools: [
                {
                  id: 'list_projects',
                  name: '查看清单列表',
                  description: 'list',
                  modes: ['chat', 'group'],
                  access: 'read',
                  inputSchema: { type: 'object' },
                },
              ],
            }),
          },
          {
            ...record,
            pendingUpdate: false,
            installationId: localInstall,
            digest: localDigest,
            manifest: parsePluginManifest({
              id: 'example.group.notes',
              name: '群笔记',
              version: '1.0.0',
              apiVersion: 19,
              hostVersion: '>=0.1.0',
              entry: 'backend.mjs',
              tools: [
                {
                  id: 'read_notes',
                  name: '读取笔记',
                  description: 'read',
                  modes: ['group'],
                  access: 'read',
                  inputSchema: { type: 'object' },
                },
              ],
            }),
          },
        ],
      },
    });
    for (const [reg, inst, dig, conn, pset] of [
      ['todoist', todoistInstall, todoistDigest, todoistConn, 'todoist-read-write'],
      ['dida365', didaInstall, didaDigest, didaConn, 'dida365-read-write'],
    ] as const) {
      store.saveConnectionState({
        registration: reg,
        expectedRevision: 0,
        state: {
          revision: 1,
          current: {
            id: conn,
            generation: 1,
            credentialVersion: 1,
            status: 'connected',
            identity: {},
            credentials: 'cipher',
            expiresAt: null,
            expiryKnowledge: 'unknown',
            remoteRevocation: 'not_requested',
            error: null,
            createdAt: 1,
            updatedAt: 1,
          },
          authorization: null,
          operations: [],
          grants: [
            {
              installationId: inst,
              digest: dig,
              connectionId: conn,
              generation: 1,
              version: 1,
              allowed: true,
              permissionSet: pset,
            },
          ],
        },
      });
    }
    const todoistTool = pluginToolName('connectors.todoist', 'list_tasks');
    const didaTool = pluginToolName('connectors.dida365', 'list_projects');
    const localTool = pluginToolName('example.group.notes', 'read_notes');
    store.setTeamGroupPluginGrant({
      roomId,
      toolName: todoistTool,
      grant: {
        installationId: todoistInstall,
        digest: todoistDigest,
        connectionId: todoistConn,
        generation: 1,
        grantVersion: 1,
      },
    });
    store.setTeamGroupPluginGrant({
      roomId,
      toolName: didaTool,
      grant: {
        installationId: didaInstall,
        digest: didaDigest,
        connectionId: didaConn,
        generation: 1,
        grantVersion: 1,
      },
    });
    store.setTeamGroupPluginGrant({
      roomId,
      toolName: localTool,
      grant: {
        installationId: localInstall,
        digest: localDigest,
        connectionId: null,
        generation: null,
        grantVersion: null,
      },
    });
    assert.equal(store.listTeamGroupPluginGrants(roomId).length, 3);

    // 停用 Todoist 与普通工具插件只清理对应授权，滴答清单保留
    const s1 = store.getPluginState();
    store.savePluginState({
      expectedRevision: s1.revision,
      state: {
        ...s1,
        revision: s1.revision + 1,
        plugins: s1.plugins.map((p) =>
          p.manifest.id === 'connectors.todoist' || p.manifest.id === 'example.group.notes'
            ? { ...p, enabled: false }
            : p,
        ),
      },
    });
    assert.deepEqual(
      store.listTeamGroupPluginGrants(roomId).map((g) => g.toolName),
      [didaTool],
    );
    assert.equal(db.prepare('SELECT count(*) AS n FROM team_group_plugin_grants').get()?.n, 1);
  } finally {
    db.close();
  }
});
