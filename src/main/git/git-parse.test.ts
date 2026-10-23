import assert from 'node:assert/strict';
import test from 'node:test';
import { parseGraph, parseNumstat, parseStatus } from './git-parse.ts';

const join = (records: string[]) => records.join('\0') + '\0';

test('porcelain v2：分支、ahead/behind、重命名吃掉原路径、未跟踪、冲突', () => {
  const stdout = join([
    '# branch.oid 0123456',
    '# branch.head main',
    '# branch.upstream origin/main',
    '# branch.ab +2 -1',
    '1 .M N... 100644 100644 100644 aaa bbb src/app.ts',
    '2 R. N... 100644 100644 100644 aaa bbb R100 src/new.ts',
    'src/old.ts',
    '? docs/draft.md',
    'u UU N... 100644 100644 100644 100644 aaa bbb ccc conflict.txt',
  ]);

  const parsed = parseStatus(stdout);
  assert.equal(parsed.branch, 'main');
  assert.equal(parsed.ahead, 2);
  assert.equal(parsed.behind, 1);
  assert.deepEqual(
    parsed.entries.map((entry) => [entry.path, entry.indexStatus, entry.worktreeStatus]),
    [
      ['src/app.ts', '.', 'M'],
      ['src/new.ts', 'R', '.'],
      ['docs/draft.md', '?', '?'],
      ['conflict.txt', 'U', 'U'],
    ],
  );
  // 重命名后的原路径不能被当成一条独立条目。
  assert.equal(
    parsed.entries.some((entry) => entry.path === 'src/old.ts'),
    false,
  );
  assert.equal(parsed.entries.find((entry) => entry.path === 'src/new.ts')?.conflicted, false);
  assert.equal(parsed.entries.find((entry) => entry.path === 'conflict.txt')?.conflicted, true);
  assert.equal(parsed.entries.find((entry) => entry.path === 'docs/draft.md')?.untracked, true);
});

test('porcelain v2：detached HEAD 与无 upstream', () => {
  const parsed = parseStatus(join(['# branch.head (detached)']));
  assert.equal(parsed.branch, null);
  assert.equal(parsed.ahead, 0);
  assert.deepEqual(parsed.entries, []);
});

test('porcelain v2：路径含空格不被截断', () => {
  const parsed = parseStatus(join(['1 .M N... 100644 100644 100644 aaa bbb docs/my notes.md']));
  assert.equal(parsed.entries[0]?.path, 'docs/my notes.md');
});

test('numstat：普通、二进制、重命名、混排', () => {
  const stats = parseNumstat(
    join(['3\t1\tsrc/app.ts', '-\t-\tassets/logo.bin', '5\t2\t', 'src/old.ts', 'src/new.ts']),
  );

  assert.deepEqual(stats.get('src/app.ts'), { added: 3, removed: 1 });
  assert.deepEqual(stats.get('assets/logo.bin'), { added: 0, removed: 0 });
  assert.deepEqual(stats.get('src/new.ts'), { added: 5, removed: 2 });
  assert.equal(stats.has('src/old.ts'), false);
});

test('numstat：空输出返回空表', () => {
  assert.equal(parseNumstat('').size, 0);
});

test('graph：七个字段、引用前缀剥离、多父提交', () => {
  const record = (fields: string[]) => fields.join('\x1f');
  const stdout = [
    record([
      'aaa',
      'aaa1234',
      'Alice',
      '1700000000',
      'feat: 主干',
      'bbb ccc',
      'HEAD -> main, origin/main, tag: v1',
    ]),
    record(['bbb', 'bbb1234', 'Bob', '1699999999', 'fix: 分支', 'ccc', 'feature/x']),
  ].join('\x1e');

  const commits = parseGraph(stdout);
  assert.equal(commits.length, 2);
  assert.deepEqual(commits[0]?.refs, ['main', 'origin/main', 'v1']);
  assert.deepEqual(commits[0]?.parents, ['bbb', 'ccc']);
  assert.equal(commits[0]?.timestamp, 1700000000);
  assert.deepEqual(commits[1]?.refs, ['feature/x']);
});

test('graph：字段不足的记录被跳过', () => {
  const stdout = ['only\x1ftwo'].join('\x1e');
  assert.deepEqual(parseGraph(stdout), []);
});
