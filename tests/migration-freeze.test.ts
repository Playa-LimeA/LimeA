import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkDatabaseMigrations } from '../scripts/check-database-migrations.mjs';
import { loadMigrations, migrateDatabase } from '../src/infrastructure/database/migrations.ts';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const relative = 'src/infrastructure/database/migrations';
const helpers = 'src/infrastructure/database/migration-functions';
const normalize = (source: string) => source.replace(/\r\n/g, '\n');
const digest = (source: string) => createHash('sha256').update(normalize(source)).digest('hex');
type Manifest = Array<{ id: string; file: string; sha256: string }>;

function git(directory: string, ...args: string[]) {
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=Migration Test',
      '-c',
      'user.email=migration-test@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      `core.hooksPath=${join(directory, 'empty-hooks')}`,
      ...args,
    ],
    { cwd: directory, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();
}

async function fixture(t: TestContext, withGit = true) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-migration-freeze-'));
  await cp(join(project, relative), join(directory, relative), { recursive: true });
  await cp(join(project, helpers), join(directory, helpers), { recursive: true });
  await mkdir(join(directory, 'empty-hooks'));
  if (withGit) {
    git(directory, 'init', '--initial-branch=master');
    git(directory, 'add', 'src');
    git(directory, 'commit', '-m', 'initial migrations');
  }
  t.after(async () => {
    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep));
    assert.ok(directory.includes('limea-migration-freeze-'));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return directory;
}

async function manifest(directory: string): Promise<Manifest> {
  return JSON.parse(await readFile(join(directory, relative, 'manifest.json'), 'utf8'));
}

async function append(directory: string) {
  const entries = await manifest(directory);
  const ordinal = String(Number(entries.at(-1)!.id.slice(0, 4)) + 1).padStart(4, '0');
  const id = `${ordinal}_freeze_probe`;
  const sql = 'CREATE TABLE freeze_probe(value TEXT NOT NULL) STRICT;\n';
  entries.push({ id, file: `${id}.sql`, sha256: digest(sql) });
  await writeFile(join(directory, relative, `${id}.sql`), sql);
  await writeFile(join(directory, relative, 'manifest.json'), JSON.stringify(entries, null, 2));
  return id;
}

async function rewrite(directory: string, id: string) {
  const entries = await manifest(directory);
  const entry = entries.find((item) => item.id === id)!;
  const path = join(directory, relative, entry.file);
  const sql = (await readFile(path, 'utf8')) + '\n-- 修改已经执行过的迁移\n';
  await writeFile(path, sql);
  entry.sha256 = digest(sql);
  await writeFile(join(directory, relative, 'manifest.json'), JSON.stringify(entries, null, 2));
}

async function database(directory: string, file: string, wal = false) {
  await mkdir(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  if (wal) db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;');
  try {
    await migrateDatabase(
      db,
      loadMigrations(join(directory, relative)),
      () => {},
      async () => {},
    );
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

test('已执行但未提交的新迁移，即使同步改写清单摘要也必须拒绝', async (t) => {
  const directory = await fixture(t);
  const id = await append(directory);
  const path = join(directory, 'profile/storage/limea.sqlite');
  const db = await database(directory, path);
  db.close();
  const before = await readFile(path);
  const result = checkDatabaseMigrations({ project: directory, databasePaths: [path] });
  assert.equal(result.databases, 1);
  await rewrite(directory, id);
  assert.throws(() => checkDatabaseMigrations({ project: directory, databasePaths: [path] }));
  assert.deepEqual(await readFile(path), before, '预检不能写入或修复真实账本');
});

test('改写后先提交不能掩盖祖先版本，且指定发布基线仍有效', async (t) => {
  const directory = await fixture(t);
  const before = git(directory, 'rev-parse', 'HEAD');
  const id = (await manifest(directory))[0].id;
  await rewrite(directory, id);
  git(directory, 'add', 'src');
  git(directory, 'commit', '-m', 'rewrite old migration');
  assert.throws(() => checkDatabaseMigrations({ project: directory, databasePaths: [] }));
  assert.throws(() =>
    checkDatabaseMigrations({ project: directory, base: before, databasePaths: [] }),
  );
});

test('只追加新迁移可通过，返回用于打包的同一份已验证原文', async (t) => {
  const directory = await fixture(t);
  const id = await append(directory);
  const result = checkDatabaseMigrations({ project: directory, databasePaths: [] });
  assert.equal(result.history, 'complete');
  assert.ok(result.historicalRevisions >= 1);
  const file = result.files.find((item: { file: string }) => item.file === `${id}.sql`);
  assert.equal(
    file.source,
    normalize(await readFile(join(directory, relative, `${id}.sql`), 'utf8')),
  );
  assert.ok(result.watchFiles.includes(join(directory, relative, `${id}.sql`)));
  assert.ok(result.watchFiles.includes(join(directory, relative, 'manifest.json')));
});

test('仅自动备份保留旧执行记录时仍拦截，不扫描任意外部数据库', async (t) => {
  const directory = await fixture(t);
  const path = join(directory, 'profile/storage/limea.sqlite');
  const current = await database(directory, path);
  current.close();
  const id = await append(directory);
  const backupPath = join(
    directory,
    'profile/storage/backups',
    `before-${id}-to-${id}-${randomUUID()}.sqlite`,
  );
  const old = await database(directory, backupPath);
  old.close();
  await writeFile(join(dirname(backupPath), 'unrelated.sqlite'), 'not a database');
  assert.equal(checkDatabaseMigrations({ project: directory, databasePaths: [path] }).databases, 2);
  await rewrite(directory, id);
  assert.throws(() => checkDatabaseMigrations({ project: directory, databasePaths: [path] }));
});

test('正在运行数据库的WAL已提交账本可见，不被尚未更新的主文件视图掩盖', async (t) => {
  const directory = await fixture(t);
  const id = await append(directory);
  const path = join(directory, 'profile/storage/limea.sqlite');
  const db = await database(directory, path, true);
  try {
    assert.ok((await readFile(path + '-wal')).length > 0);
    assert.equal(
      checkDatabaseMigrations({ project: directory, databasePaths: [path] }).databases,
      1,
    );
    await rewrite(directory, id);
    assert.throws(() => checkDatabaseMigrations({ project: directory, databasePaths: [path] }));
    assert.equal(
      db.prepare('SELECT count(*) n FROM _limea_migrations').get()?.n,
      (await manifest(directory)).length,
    );
  } finally {
    db.close();
  }
});

test('显式数据库缺失、损坏和非LimeA文件均拒绝，默认首启不存在明确报告', async (t) => {
  const directory = await fixture(t);
  assert.throws(() =>
    checkDatabaseMigrations({
      project: directory,
      databasePaths: [join(directory, 'missing.sqlite')],
    }),
  );
  const corrupt = join(directory, 'corrupt.sqlite');
  await writeFile(corrupt, 'invalid sqlite bytes');
  assert.throws(() => checkDatabaseMigrations({ project: directory, databasePaths: [corrupt] }));
  const foreignPath = join(directory, 'foreign.sqlite');
  const foreign = new DatabaseSync(foreignPath);
  foreign.exec('CREATE TABLE unrelated(value TEXT)');
  foreign.close();
  assert.throws(() =>
    checkDatabaseMigrations({ project: directory, databasePaths: [foreignPath] }),
  );
  const result = checkDatabaseMigrations({
    project: directory,
    env: {},
    home: directory,
    platform: 'linux',
  });
  assert.equal(result.databases, 0);
  assert.equal(result.missingDatabases.length, 1);
});

test('LIMEA_USER_DATA_DIR与显式目录使用隔离账本，非法相对目录不回退', async (t) => {
  const directory = await fixture(t);
  const userDataDirectory = join(directory, 'custom-user-data');
  const path = join(userDataDirectory, 'storage/limea.sqlite');
  const db = await database(directory, path);
  db.close();
  assert.equal(
    checkDatabaseMigrations({ project: directory, env: { LIMEA_USER_DATA_DIR: userDataDirectory } })
      .databases,
    1,
  );
  assert.equal(
    checkDatabaseMigrations({ project: directory, userDataDirectory, env: {} }).databases,
    1,
  );
  assert.throws(() =>
    checkDatabaseMigrations({
      project: directory,
      env: { LIMEA_USER_DATA_DIR: 'relative-profile' },
    }),
  );
});

test('源码包不伪称已核对Git发布历史，但仍核对实际执行账本', async (t) => {
  const directory = await fixture(t, false);
  assert.equal(checkDatabaseMigrations({ project: directory, databasePaths: [] }).history, 'none');
  const id = await append(directory);
  const path = join(directory, 'storage/limea.sqlite');
  const db = await database(directory, path);
  db.close();
  await rewrite(directory, id);
  assert.throws(() => checkDatabaseMigrations({ project: directory, databasePaths: [path] }));
});

test('浅克隆明确报告历史覆盖不足，不伪称完整发布历史已验证', async (t) => {
  const directory = await fixture(t);
  const clone = join(directory, 'shallow-clone');
  git(directory, 'clone', '--depth=1', pathToFileURL(directory).href, clone);
  const result = checkDatabaseMigrations({ project: clone, databasePaths: [] });
  assert.equal(result.history, 'shallow');
});

test('源码包放在其他仓库内时，不把父仓库历史当成本项目发布历史', async (t) => {
  const directory = await fixture(t);
  const nested = join(directory, 'unpacked-source');
  await cp(join(directory, relative), join(nested, relative), { recursive: true });
  await cp(join(directory, helpers), join(nested, helpers), { recursive: true });
  assert.equal(checkDatabaseMigrations({ project: nested, databasePaths: [] }).history, 'none');
});

test('未知已执行摘要不能通过预检，也不能被自动改写成当前摘要', async (t) => {
  const directory = await fixture(t);
  const path = join(directory, 'profile/storage/limea.sqlite');
  const db = await database(directory, path);
  db.exec("UPDATE _limea_migrations SET checksum=printf('%064d',0) WHERE id='0001_initial'");
  db.close();
  const before = await readFile(path);
  assert.throws(() => checkDatabaseMigrations({ project: directory, databasePaths: [path] }));
  assert.deepEqual(await readFile(path), before);
});

test('冻结迁移函数改写或删除必须拒绝', async (t) => {
  const directory = await fixture(t);
  const path = join(directory, helpers, '0055-utf16-length.ts');
  const original = await readFile(path, 'utf8');
  await writeFile(path, original.replace('value.length', '0'));
  assert.throws(() => checkDatabaseMigrations({ project: directory, databasePaths: [] }));
  await rm(path);
  git(directory, 'add', 'src');
  git(directory, 'commit', '-m', 'remove frozen helper');
  assert.throws(() => checkDatabaseMigrations({ project: directory, databasePaths: [] }));
});

test('同一库只读预检不改账本、业务表或备份内容', async (t) => {
  const directory = await fixture(t);
  const path = join(directory, 'profile/storage/limea.sqlite');
  const db = await database(directory, path);
  db.exec(
    "INSERT INTO sessions(session_id,title,preview,created_at,updated_at) VALUES ('keep','原内容','',1,1)",
  );
  const snapshot = join(directory, 'copy.sqlite');
  await backup(db, snapshot);
  db.close();
  const before = await readFile(path);
  const copy = await readFile(snapshot);
  checkDatabaseMigrations({ project: directory, databasePaths: [path] });
  assert.deepEqual(await readFile(path), before);
  assert.deepEqual(await readFile(snapshot), copy);
});
