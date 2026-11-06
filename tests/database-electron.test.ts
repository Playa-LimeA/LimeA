import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  rmdir,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createPackage } from '@electron/asar';
import { createDatabaseClient } from '../src/infrastructure/database/client.ts';
import { loadMigrations, migrateDatabase } from '../src/infrastructure/database/migrations.ts';
import { createRepositories } from '../src/infrastructure/database/repositories.ts';
import { createPluginSearchFixture } from './fixtures/plugin-search.ts';

const electronPath: string = createRequire(import.meta.url)('electron');

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const migrations = JSON.parse(
  await readFile(join(project, 'src/infrastructure/database/migrations/manifest.json'), 'utf8'),
) as Array<{ id: string; file: string; sha256: string }>;

// tests/fixtures/database-electron.cjs 写回 electron-report.json 的结构。
interface DatabaseReport {
  progress: Array<{ phase: string; committed: number; executed: number }>;
  fatal?: unknown;
  acknowledged: boolean;
  stopped: boolean;
  ready: boolean;
  code: number;
}

test(
  '生产后台和数据库线程在 ASAR 中建库、再次启动、启动期间退出及资源缺失',
  { timeout: 90_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-database-electron-'));
    const dependencies = join(directory, 'node_modules');
    let dependenciesLinked = false;
    try {
      const staging = join(directory, 'archive-source');
      await mkdir(staging);
      await cp(join(project, 'out/main'), join(staging, 'main'), { recursive: true });
      await cp(join(project, 'tests/fixtures/database-electron.cjs'), join(staging, 'index.cjs'));
      await writeFile(
        join(staging, 'package.json'),
        JSON.stringify({ name: 'limea-database-test', main: 'index.cjs' }),
      );
      const archive = join(directory, 'application.asar');
      await createPackage(staging, archive);
      const missingArchive = join(directory, 'missing.asar');
      await unlink(join(staging, 'main/database-migrations/manifest.json'));
      await createPackage(staging, missingArchive);
      // 依赖在归档同级解析；归档创建完成后再联接，避免打包器遍历真实依赖目录。
      await symlink(
        join(project, 'node_modules'),
        dependencies,
        process.platform === 'win32' ? 'junction' : 'dir',
      );
      dependenciesLinked = true;
      assert.ok(
        resolve(staging).startsWith(resolve(directory) + '\\') ||
          resolve(staging).startsWith(resolve(directory) + '/'),
      );
      await rm(staging, { recursive: true, force: true });

      async function run(
        entry: string,
        dataDirectory: string,
        scenario: string,
      ): Promise<DatabaseReport> {
        await mkdir(dataDirectory, { recursive: true });
        const env: NodeJS.ProcessEnv = {
          ...process.env,
          LIMEA_DATABASE_TEST_DIR: dataDirectory,
          LIMEA_DATABASE_TEST_SCENARIO: scenario,
        };
        delete env.ELECTRON_RUN_AS_NODE;
        const child = spawn(electronPath, [entry], { env, stdio: ['ignore', 'pipe', 'pipe'] });
        let diagnostics = '';
        child.stderr.on('data', (chunk) => {
          diagnostics = (diagnostics + chunk).slice(-8192);
        });
        child.stdout.on('data', (chunk) => {
          diagnostics = (diagnostics + chunk).slice(-8192);
        });
        const watchdog = setTimeout(() => child.kill(), 25_000);
        try {
          const [code] = await once(child, 'exit');
          assert.equal(code, 0, diagnostics);
          return JSON.parse(
            await readFile(join(dataDirectory, 'electron-report.json'), 'utf8'),
          ) as DatabaseReport;
        } finally {
          clearTimeout(watchdog);
          if (child.exitCode === null) child.kill();
        }
      }

      const data = join(directory, 'user-data');
      const initial = await run(archive, data, 'normal');
      assert.equal(initial.ready, true);
      assert.equal(initial.acknowledged, true);
      assert.equal(initial.code, 0);
      const initialProgress = initial.progress.at(-1);
      assert.ok(initialProgress);
      assert.equal(initialProgress.phase, 'ready');
      assert.equal(initialProgress.committed, migrations.length);
      const repeated = await run(archive, data, 'normal');
      const repeatedProgress = repeated.progress.at(-1);
      assert.ok(repeatedProgress);
      assert.equal(repeatedProgress.executed, 0);
      const database = new DatabaseSync(join(data, 'limea.sqlite'));
      try {
        const row = database.prepare('SELECT count(*) AS n FROM _limea_migrations').get();
        assert.ok(row);
        assert.equal(row.n, migrations.length);
      } finally {
        database.close();
      }
      // 安装并启用真实托管存储插件，再由 ASAR 内后台启动它的数据库线程。
      const plugin = join(directory, 'plugin');
      await mkdir(plugin);
      await writeFile(
        join(plugin, 'limea.plugin.json'),
        JSON.stringify({
          id: 'fixture.packaged-db',
          name: '打包存储',
          version: '1.0.0',
          apiVersion: 5,
          hostVersion: '>=0.1.0 <1',
          entry: 'backend.mjs',
        }),
      );
      await writeFile(
        join(plugin, 'backend.mjs'),
        `export async function apply(ctx) {
          const db = await ctx.storage.openDatabase({name:'state',migrations:[{id:'1000_initial',sql:'CREATE TABLE launches(value INTEGER); INSERT INTO launches VALUES(0);'}]});
          await db.run('UPDATE launches SET value=value+1');
        }`,
      );
      const seed = createDatabaseClient({
        workerPath: join(project, 'src/infrastructure/database/worker.ts'),
        databasePath: join(data, 'limea.sqlite'),
        migrationsDirectory: join(project, 'src/infrastructure/database/migrations'),
      });
      const plugins = createPluginSearchFixture({
        dataDirectory: data,
        store: seed.store,
        resolveCredential: async () => null,
      });
      try {
        await seed.ready;
        await plugins.initialize();
        await plugins.plugins.import(plugin);
        await plugins.plugins.enable('fixture.packaged-db', true);
        assert.equal(plugins.plugins.settings().plugins[0]?.status, 'active');
      } finally {
        await plugins.dispose();
        await seed.close();
      }
      for (const expected of [2, 3]) {
        const launched = await run(archive, data, 'normal');
        assert.equal(launched.acknowledged, true);
        const saved = new DatabaseSync(
          join(data, 'plugin-data/fixture.packaged-db/databases/state.sqlite'),
          { readOnly: true },
        );
        try {
          assert.equal(saved.prepare('SELECT value FROM launches').get()?.['value'], expected);
        } finally {
          saved.close();
        }
      }
      // 真实辅助进程从首次提交前已落库的 0050 升级，不能只验证全新数据库。
      const legacyData = join(directory, 'initial-command-data');
      await mkdir(legacyData);
      const legacy = new DatabaseSync(join(legacyData, 'limea.sqlite'));
      const originalChecksum = '701285c87533f0d85342ecc2f56bfb2363869f51fdadc700ea873958c296acaa';
      try {
        const initialSql = (
          await readFile(join(project, 'tests/fixtures/0050_command_lifecycle.initial.sql'), 'utf8')
        ).replace(/\r\n/g, '\n');
        const versions = loadMigrations(join(project, 'src/infrastructure/database/migrations'))
          .filter((entry) => entry.id <= '0050_command_lifecycle')
          .map((entry) =>
            entry.id === '0050_command_lifecycle'
              ? { ...entry, sql: initialSql, checksum: originalChecksum }
              : entry,
          );
        await migrateDatabase(
          legacy,
          versions,
          () => {},
          async () => {},
        );
        createRepositories(legacy).createSession({
          sessionId: 'legacy-session',
          title: '保留旧会话',
        });
      } finally {
        legacy.close();
      }
      for (let attempt = 0; attempt < 2; attempt++) {
        const upgraded = await run(archive, legacyData, 'normal');
        assert.equal(upgraded.fatal, undefined);
        assert.equal(upgraded.ready, true);
        assert.equal(upgraded.acknowledged, true);
        assert.equal(upgraded.code, 0);
        const pending = migrations.filter((entry) => entry.id > '0050_command_lifecycle').length;
        assert.equal(upgraded.progress.at(-1)?.executed, attempt === 0 ? pending : 0);
      }
      const legacySaved = new DatabaseSync(join(legacyData, 'limea.sqlite'), { readOnly: true });
      try {
        assert.equal(
          legacySaved.prepare("SELECT title FROM sessions WHERE session_id='legacy-session'").get()
            ?.title,
          '保留旧会话',
        );
        assert.equal(
          legacySaved
            .prepare("SELECT checksum FROM _limea_migrations WHERE id='0050_command_lifecycle'")
            .get()?.checksum,
          originalChecksum,
        );
        assert.ok(
          legacySaved.prepare("SELECT 1 FROM sqlite_schema WHERE name='command_followups'").get(),
        );
        assert.equal(
          legacySaved
            .prepare("SELECT 1 FROM sqlite_schema WHERE name='command_single_lease'")
            .get(),
          undefined,
        );
      } finally {
        legacySaved.close();
      }
      const early = await run(archive, join(directory, 'early-data'), 'early-stop');
      assert.equal(early.acknowledged, true);
      assert.equal(early.code, 0);
      const missing = await run(missingArchive, join(directory, 'missing-data'), 'normal');
      assert.ok(missing.fatal);
      assert.equal(missing.ready, false);
      assert.equal(missing.stopped, true);
      assert.equal(missing.acknowledged, false);
      assert.equal(missing.code, 1);
    } finally {
      assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-database-electron-'))));
      // 联接移除失败时立即退出清理，保留临时目录以便核对。
      if (dependenciesLinked) {
        if (process.platform === 'win32') await rmdir(dependencies);
        else await unlink(dependencies);
      }
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
);
