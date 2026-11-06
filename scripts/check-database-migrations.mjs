import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrationHistoryCandidates } from '../src/infrastructure/database/migration-lineage.ts';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const relative = 'src/infrastructure/database/migrations';
const directory = join(project, relative);
const manifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'));
const normalize = (text) => text.replace(/\r\n/g, '\n');
let previous = '';
for (const migration of manifest) {
  assert.match(migration.id, /^\d{4}_[a-z0-9_]+$/);
  assert.ok(migration.id > previous, '迁移必须唯一且按序追加');
  assert.equal(migration.file, `${migration.id}.sql`);
  const sql = normalize(readFileSync(join(directory, migration.file), 'utf8'));
  assert.equal(
    createHash('sha256').update(sql).digest('hex'),
    migration.sha256,
    `迁移内容摘要不一致：${migration.id}`,
  );
  previous = migration.id;
}
assert.ok(manifest.length > 0);
assert.deepEqual(
  readdirSync(directory).sort(),
  ['manifest.json', ...manifest.map((item) => item.file)].sort(),
  '迁移清单必须覆盖全部发布文件',
);

// 默认约束本次未提交改动；发布/持续集成可指定上一个发行版，防止已提交的历史被改。
const base = process.argv[2] ?? 'HEAD';
// SQL 调用的纯函数同样是迁移发布内容；不能通过改业务代码改变旧数据转换。
const frozenFunctions = [
  {
    file: 'src/infrastructure/database/migration-functions/0055-utf16-length.ts',
    sha256: '7156026fdfdd474611d248a524c33b6e982f26617cb25a38b6c2f34fb858c9a6',
  },
];
for (const entry of frozenFunctions) {
  const source = normalize(readFileSync(join(project, entry.file), 'utf8'));
  assert.equal(
    createHash('sha256').update(source).digest('hex'),
    entry.sha256,
    `迁移函数内容摘要不一致：${entry.file}`,
  );
  let old;
  try {
    old = execFileSync('git', ['show', `${base}:${entry.file}`], {
      cwd: project,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).toString();
  } catch {
    // 新增函数或无 Git 历史时仍检查上面的冻结摘要。
  }
  if (old !== undefined)
    assert.equal(source, normalize(old), `历史迁移函数不能修改：${entry.file}`);
}
let original;
try {
  original = execFileSync('git', ['show', `${base}:${relative}/manifest.json`], {
    cwd: project,
    stdio: ['ignore', 'pipe', 'ignore'],
  }).toString();
} catch (error) {
  if (process.argv[2]) throw error;
  // 首次引入或源码压缩包没有 Git 历史，仍执行完整内容校验。
}
if (original) {
  const history = JSON.parse(original);
  assert.ok(
    migrationHistoryCandidates(manifest, history.at(-1)?.id).some((candidate) => {
      try {
        assert.deepEqual(candidate.slice(0, history.length), history);
        return true;
      } catch {
        return false;
      }
    }),
    '已发布迁移清单不可改动、删除或重排',
  );
  for (const entry of history) {
    const old = execFileSync('git', ['show', `${base}:${relative}/${entry.file}`], {
      cwd: project,
    }).toString();
    assert.equal(
      normalize(readFileSync(join(directory, entry.file), 'utf8')),
      normalize(old),
      `历史迁移不能修改：${entry.id}`,
    );
  }
}
console.log(`迁移清单与冻结内容检查通过：${manifest.length} 个版本`);
