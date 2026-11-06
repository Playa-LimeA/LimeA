import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build, type InlineConfig, type Plugin } from 'vite';
import { migrationBuildGuard } from '../scripts/migration-build-guard.ts';
import { loadMigrations, migrateDatabase } from '../src/infrastructure/database/migrations.ts';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const relative = 'src/infrastructure/database/migrations';
const helpers = 'src/infrastructure/database/migration-functions';
type Manifest = Array<{ id: string; file: string; sha256: string }>;
const digest = (text: string) =>
  createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'limea-migration-build-'));
  await cp(join(project, relative), join(directory, relative), { recursive: true });
  await cp(join(project, helpers), join(directory, helpers), { recursive: true });
  await mkdir(join(directory, 'empty-hooks'));
  const git = (...args: string[]) =>
    execFileSync(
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
      { cwd: directory, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );
  git('init', '--initial-branch=master');
  git('add', 'src');
  git('commit', '-m', 'initial migrations');
  const entry = join(directory, 'entry.js');
  await writeFile(entry, 'globalThis.__migrationFixture = 1;\n');
  const previousData = process.env.LIMEA_USER_DATA_DIR;
  process.env.LIMEA_USER_DATA_DIR = join(directory, 'profile');
  t.after(async () => {
    if (previousData === undefined) delete process.env.LIMEA_USER_DATA_DIR;
    else process.env.LIMEA_USER_DATA_DIR = previousData;
    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep));
    assert.ok(directory.includes('limea-migration-build-'));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const config = (plugins: Plugin[] = []): InlineConfig => ({
    configFile: false,
    root: directory,
    logLevel: 'silent',
    plugins: [
      migrationBuildGuard({
        project: directory,
        checkerPath: join(project, 'scripts/check-database-migrations.mjs'),
      }),
      ...plugins,
    ],
    build: {
      outDir: join(directory, 'dist'),
      emptyOutDir: true,
      minify: false,
      rolldownOptions: { input: entry, output: { entryFileNames: 'entry.js' } },
    },
  });
  return { directory, entry, config };
}

async function entries(directory: string): Promise<Manifest> {
  return JSON.parse(await readFile(join(directory, relative, 'manifest.json'), 'utf8'));
}

async function append(directory: string) {
  const manifest = await entries(directory);
  const id = `${String(Number(manifest.at(-1)!.id.slice(0, 4)) + 1).padStart(4, '0')}_build_probe`;
  const sql = 'CREATE TABLE build_probe(value TEXT NOT NULL) STRICT;\n';
  manifest.push({ id, file: `${id}.sql`, sha256: digest(sql) });
  await writeFile(join(directory, relative, `${id}.sql`), sql);
  await writeFile(join(directory, relative, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return id;
}

async function rewrite(directory: string, id: string) {
  const manifest = await entries(directory);
  const entry = manifest.find((item) => item.id === id)!;
  const path = join(directory, relative, entry.file);
  const sql = (await readFile(path, 'utf8')) + '-- 构建期间改写\n';
  entry.sha256 = digest(sql);
  await writeFile(path, sql);
  await writeFile(join(directory, relative, 'manifest.json'), JSON.stringify(manifest, null, 2));
}

async function outputSnapshot(directory: string) {
  const result: Record<string, string> = {};
  const visit = async (path: string, prefix = '') => {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const relativePath = prefix + entry.name;
      if (entry.isDirectory()) await visit(join(path, entry.name), relativePath + '/');
      else
        result[relativePath] = createHash('sha256')
          .update(await readFile(join(path, entry.name)))
          .digest('hex');
    }
  };
  await visit(join(directory, 'dist'));
  return result;
}

async function eventually(condition: () => boolean, details: () => unknown, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`等待构建事件超时：${JSON.stringify(details())}`);
}

test('真实构建输出完整验证过的迁移资源，正常追加不被误锁', { timeout: 30000 }, async (t) => {
  const f = await fixture(t);
  await build(f.config());
  const manifest = await entries(f.directory);
  assert.deepEqual(
    (await readdir(join(f.directory, 'dist/database-migrations'))).sort(),
    ['manifest.json', ...manifest.map((item) => item.file)].sort(),
  );
  for (const item of manifest)
    assert.equal(
      digest(await readFile(join(f.directory, 'dist/database-migrations', item.file), 'utf8')),
      item.sha256,
    );
  const id = await append(f.directory);
  await build(f.config());
  assert.equal(
    await readFile(join(f.directory, 'dist/database-migrations', `${id}.sql`), 'utf8'),
    await readFile(join(f.directory, relative, `${id}.sql`), 'utf8'),
  );
});

test('真实热更新拒绝已经执行但未提交的改写，并保留先前构建产物', { timeout: 40000 }, async (t) => {
  const f = await fixture(t);
  const id = await append(f.directory);
  const dataDirectory = join(f.directory, 'profile/storage');
  await mkdir(dataDirectory, { recursive: true });
  const db = new DatabaseSync(join(dataDirectory, 'limea.sqlite'));
  try {
    await migrateDatabase(
      db,
      loadMigrations(join(f.directory, relative)),
      () => {},
      async () => {},
    );
  } finally {
    db.close();
  }
  const config = f.config();
  config.build!.watch = {};
  const watcher = await build(config);
  assert.ok(!Array.isArray(watcher) && 'on' in watcher);
  const events: { code: string; message?: string }[] = [];
  watcher.on('event', (event) => {
    events.push({
      code: event.code,
      ...('error' in event ? { message: String(event.error) } : {}),
    });
  });
  try {
    await eventually(
      () => events.some((event) => event.code === 'BUNDLE_END'),
      () => events,
    );
    const before = await outputSnapshot(f.directory);
    const previousEvents = events.length;
    await rewrite(f.directory, id);
    await eventually(
      () => events.slice(previousEvents).some((event) => event.code === 'ERROR'),
      () => events,
    );
    assert.deepEqual(await outputSnapshot(f.directory), before);
    const failures = events.slice(previousEvents).filter((event) => event.code === 'ERROR');
    assert.ok(
      failures.some((event) => event.message?.includes(id)),
      JSON.stringify(failures),
    );
  } finally {
    await watcher.close();
  }
});

test('构建中途改写未执行候选迁移也拒绝混合快照，旧产物保持完整', { timeout: 30000 }, async (t) => {
  const f = await fixture(t);
  const id = await append(f.directory);
  await build(f.config());
  const before = await outputSnapshot(f.directory);
  let mutated = false;
  const changeDuringBuild: Plugin = {
    name: 'test-migration-mutation',
    async transform(_code, path) {
      if (!mutated && resolve(path) === f.entry) {
        mutated = true;
        await rewrite(f.directory, id);
      }
      return null;
    },
  };
  await assert.rejects(build(f.config([changeDuringBuild])));
  assert.equal(mutated, true, '变更必须发生在实际模块转换阶段');
  assert.deepEqual(await outputSnapshot(f.directory), before);
});

test('生成阶段迟到改写仍拒绝发出混合迁移资源', { timeout: 20000 }, async (t) => {
  const f = await fixture(t);
  const id = await append(f.directory);
  let mutated = false;
  const changeDuringRendering: Plugin = {
    name: 'test-late-migration-mutation',
    async renderChunk() {
      if (!mutated) {
        mutated = true;
        await rewrite(f.directory, id);
      }
      return null;
    },
  };
  await assert.rejects(build(f.config([changeDuringRendering])));
  assert.equal(mutated, true, '变更必须发生在实际渲染阶段');
  const output = await readdir(join(f.directory, 'dist')).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  assert.deepEqual(output, []);
});
