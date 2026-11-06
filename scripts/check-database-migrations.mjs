import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  APPLICATION_ID,
  checkLedger,
  loadMigrations,
} from '../src/infrastructure/database/migrations.ts';

const relative = 'src/infrastructure/database/migrations';
const functionsRelative = 'src/infrastructure/database/migration-functions';
const normalize = (text) => text.replace(/\r\n/g, '\n');
const digest = (text) => createHash('sha256').update(normalize(text)).digest('hex');
const frozenFunctions = [
  {
    file: '0055-utf16-length.ts',
    sha256: '7156026fdfdd474611d248a524c33b6e982f26617cb25a38b6c2f34fb858c9a6',
  },
];
// 合并前已核实的重编号，原文完全相同；仅用于源码历史，不放宽数据库账本。
const historicalRenames = {
  '0021_skills': [
    '0023_skills',
    'c4edbab567a26eada3aad43c6f2dd64d91c4b129953fde84ac1a812a13d7b480',
  ],
  '0025_file_change_checkpoints': [
    '0028_file_change_checkpoints',
    'e662b9243c3a09e529ca517d362c2ee697d341b4749f29efe62562eb796c6858',
  ],
};

function git(project, args, input) {
  return execFileSync('git', args, {
    cwd: project,
    input,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

// 复用 Git 批量读取，避免每次热更新为每份历史文件分别启动进程。
function gitFiles(project, refs) {
  const unique = [...new Set(refs)];
  const files = new Map();
  if (!unique.length) return files;
  const output = git(project, ['cat-file', '--batch'], unique.join('\n') + '\n');
  let offset = 0;
  for (const ref of unique) {
    const end = output.indexOf(10, offset);
    assert.ok(end >= offset, 'Git 对象响应不完整');
    const header = output.toString('utf8', offset, end);
    offset = end + 1;
    if (header.endsWith(' missing')) {
      files.set(ref, undefined);
      continue;
    }
    const [, type, length] = header.split(' ');
    const bytes = Number(length);
    assert.ok(type === 'blob' && Number.isSafeInteger(bytes) && bytes >= 0, 'Git 对象不是文件');
    assert.ok(offset + bytes < output.length, 'Git 对象内容不完整');
    files.set(ref, normalize(output.toString('utf8', offset, offset + bytes)));
    offset += bytes + 1;
  }
  return files;
}

function checkGitHistory(project, migrations, base) {
  try {
    assert.equal(
      git(project, ['rev-parse', '--show-prefix']).toString().trim(),
      '',
      '源码目录不是该 Git 仓库的根目录',
    );
  } catch (error) {
    if (base) throw error;
    return { history: 'none', historicalRevisions: 0 };
  }
  try {
    git(project, ['rev-parse', '--verify', 'HEAD']);
  } catch (error) {
    if (base) throw error;
    return { history: 'none', historicalRevisions: 0 };
  }
  const revisions = ['HEAD'];
  if (base) {
    git(project, ['rev-parse', '--verify', `${base}^{commit}`]);
    revisions.push(base);
  }
  const commits = git(project, [
    'rev-list',
    ...revisions,
    '--',
    `${relative}/manifest.json`,
    functionsRelative,
  ])
    .toString()
    .trim()
    .split('\n')
    .filter(Boolean);
  const functionPaths = [
    ...new Set(
      git(project, ['log', '--format=', '--name-only', ...revisions, '--', functionsRelative])
        .toString()
        .trim()
        .split('\n')
        .filter((file) => file.endsWith('.ts')),
    ),
  ];
  const refs = commits.flatMap((commit) => [
    `${commit}:${relative}/manifest.json`,
    ...functionPaths.map((file) => `${commit}:${file}`),
  ]);
  const files = gitFiles(project, refs);
  const byId = new Map(migrations.map((m, index) => [m.id, { ...m, index }]));
  const originals = new Map();
  for (const commit of commits) {
    const manifestText = files.get(`${commit}:${relative}/manifest.json`);
    assert.ok(manifestText, `历史迁移清单缺失：${commit}`);
    let last = -1;
    for (const entry of JSON.parse(manifestText)) {
      const renamed = historicalRenames[entry.id];
      const id = renamed?.[1] === entry.sha256 ? renamed[0] : entry.id;
      const current = byId.get(id);
      assert.ok(current, `历史迁移不能删除：${entry.id}（${commit.slice(0, 8)}）`);
      assert.equal(
        current.checksum,
        entry.sha256,
        `历史迁移不能修改：${entry.id}（${commit.slice(0, 8)}）`,
      );
      assert.ok(current.index > last, `历史迁移不能重排：${entry.id}`);
      last = current.index;
      const key = `${entry.id}:${entry.sha256}`;
      if (!originals.has(key))
        originals.set(key, { ref: `${commit}:${relative}/${entry.file}`, current });
    }
    for (const file of functionPaths) {
      const source = files.get(`${commit}:${file}`);
      if (source === undefined) continue;
      assert.ok(existsSync(join(project, file)), `历史迁移函数不能删除：${file}`);
      assert.equal(
        normalize(readFileSync(join(project, file), 'utf8')),
        source,
        `历史迁移函数不能修改：${file}`,
      );
    }
  }
  const originalFiles = gitFiles(
    project,
    [...originals.values()].map((entry) => entry.ref),
  );
  for (const { ref, current } of originals.values())
    assert.equal(originalFiles.get(ref), current.sql, `历史迁移原文不能修改：${current.id}`);
  return {
    history:
      git(project, ['rev-parse', '--is-shallow-repository']).toString().trim() === 'true'
        ? 'shallow'
        : 'complete',
    historicalRevisions: commits.length,
  };
}

function defaultDatabase({ userDataDirectory, env, platform, home }) {
  const custom = userDataDirectory ?? env.LIMEA_USER_DATA_DIR;
  if (custom !== undefined) {
    assert.ok(custom && isAbsolute(custom), 'LIMEA_USER_DATA_DIR / --user-data-dir 必须是绝对路径');
    return join(custom, 'storage', 'limea.sqlite');
  }
  const config =
    platform === 'win32'
      ? env.APPDATA || join(home, 'AppData', 'Roaming')
      : platform === 'darwin'
        ? join(home, 'Library', 'Application Support')
        : env.XDG_CONFIG_HOME || join(home, '.config');
  return join(config, 'LimeA', 'storage', 'limea.sqlite');
}

function checkDatabase(path, migrations) {
  let db;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1500');
    const applicationId = db.prepare('PRAGMA application_id').get().application_id;
    const tables = db
      .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all();
    if (applicationId === 0 && tables.length === 0) return;
    assert.equal(applicationId, APPLICATION_ID, '不是 LimeA 数据库');
    assert.ok(
      tables.some((table) => table.name === '_limea_migrations'),
      '数据库缺少迁移账本',
    );
    checkLedger(db, migrations);
  } catch (cause) {
    throw new Error(
      `已执行迁移预检失败：${path}\n${cause.message}\n请恢复已执行的原文并追加迁移；不要重写账本。`,
      { cause },
    );
  } finally {
    db?.close();
  }
}

/** Read-only preflight: never migrates or opens application repositories. */
export function checkDatabaseMigrations({
  project = resolve(dirname(fileURLToPath(import.meta.url)), '..'),
  base,
  databasePaths,
  userDataDirectory,
  env = process.env,
  platform = process.platform,
  home = homedir(),
} = {}) {
  project = resolve(project);
  const directory = join(project, relative);
  const migrations = loadMigrations(directory);
  const files = migrations.map((m) => ({ file: `${m.id}.sql`, source: m.sql }));
  files.push({
    file: 'manifest.json',
    source:
      JSON.stringify(
        migrations.map((m) => ({ id: m.id, file: `${m.id}.sql`, sha256: m.checksum })),
        null,
        2,
      ) + '\n',
  });
  assert.deepEqual(
    readdirSync(directory).sort(),
    files.map((f) => f.file).sort(),
    '迁移清单必须覆盖全部发布文件',
  );
  const functionDirectory = join(project, functionsRelative);
  assert.deepEqual(
    readdirSync(functionDirectory).sort(),
    frozenFunctions.map((f) => f.file).sort(),
    '迁移函数必须登记冻结摘要，不能删除保护或增加未登记文件',
  );
  for (const entry of frozenFunctions)
    assert.equal(
      digest(readFileSync(join(functionDirectory, entry.file), 'utf8')),
      entry.sha256,
      `迁移函数内容摘要不一致：${entry.file}`,
    );
  const history = checkGitHistory(project, migrations, base);
  const paths = databasePaths ?? [defaultDatabase({ userDataDirectory, env, platform, home })];
  let databases = 0;
  const missingDatabases = [];
  const checked = new Set();
  for (const path of paths) {
    assert.ok(isAbsolute(path), '数据库路径必须是绝对路径');
    if (existsSync(path)) checked.add(resolve(path));
    else if (databasePaths !== undefined) throw new Error(`指定数据库不存在：${path}`);
    else missingDatabases.push(path);
    const backups = join(dirname(path), 'backups');
    if (existsSync(backups))
      for (const file of readdirSync(backups)) {
        if (/^before-\d{4}_[a-z0-9_]+-to-\d{4}_[a-z0-9_]+-[a-f0-9-]{36}\.sqlite$/.test(file))
          checked.add(join(backups, file));
      }
  }
  for (const path of checked) {
    checkDatabase(path, migrations);
    databases++;
  }
  return {
    files,
    databases,
    missingDatabases,
    ...history,
    watchFiles: [
      directory,
      functionDirectory,
      ...files.map((f) => join(directory, f.file)),
      ...frozenFunctions.map((f) => join(functionDirectory, f.file)),
      fileURLToPath(import.meta.url),
      fileURLToPath(new URL('../src/infrastructure/database/migrations.ts', import.meta.url)),
      fileURLToPath(
        new URL('../src/infrastructure/database/migration-lineage.ts', import.meta.url),
      ),
    ],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const options = {};
    let snapshot = false;
    const args = process.argv.slice(2);
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--snapshot') snapshot = true;
      else if (arg === '--database' || arg === '--user-data-dir' || arg === '--project') {
        const value = args[++i];
        assert.ok(value && !value.startsWith('--'), `${arg} 缺少路径`);
        if (arg === '--database') (options.databasePaths ??= []).push(resolve(value));
        else if (arg === '--project') options.project = resolve(value);
        else options.userDataDirectory = value;
      } else if (!arg.startsWith('-') && !options.base) options.base = arg;
      else throw new Error(`未知参数：${arg}`);
    }
    assert.ok(
      !(options.databasePaths && options.userDataDirectory),
      '--database 与 --user-data-dir 不能同时指定',
    );
    const result = checkDatabaseMigrations(options);
    if (snapshot) console.log(JSON.stringify(result));
    else {
      console.log(
        `迁移冻结与已执行账本检查通过：${result.files.length - 1} 个版本，${result.historicalRevisions} 份历史，${result.databases} 个本机数据库/自动备份`,
      );
      if (result.history !== 'complete')
        console.log(
          `历史覆盖受限：${result.history === 'shallow' ? '浅克隆，只验证本地可达提交' : '无 Git 提交，未验证发布历史'}；发布检查应使用完整历史。`,
        );
      for (const path of result.missingDatabases)
        console.log(`目标数据库尚不存在：${path}（仍已检查源码历史）`);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
