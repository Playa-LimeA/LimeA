import assert from 'node:assert/strict';
import test from 'node:test';
import type { GitChangedFile } from '../../shared/contracts/git.ts';
import {
  MAX_SELECTED_PATHS,
  normalizeCommitPaths,
  selectStagingPaths,
} from './git-stage-select.ts';

function file(path: string, overrides: Partial<GitChangedFile> = {}): GitChangedFile {
  return {
    path,
    added: 1,
    removed: 0,
    stagedAdded: 0,
    stagedRemoved: 0,
    indexStatus: '.',
    worktreeStatus: 'M',
    untracked: false,
    conflicted: false,
    ...overrides,
  };
}

const files: GitChangedFile[] = [
  file('src/a.ts'),
  // 已暂存：索引里已有内容，再 add 会覆盖用户的部分暂存。
  file('src/b.ts', { indexStatus: 'M', worktreeStatus: '.', stagedAdded: 4 }),
  // 已进索引的删除：add 会报 pathspec did not match。
  file('src/gone.ts', { indexStatus: 'D', worktreeStatus: '.' }),
  file('.env', { indexStatus: '?', worktreeStatus: '?', untracked: true }),
  file('.env.example', { indexStatus: '?', worktreeStatus: '?', untracked: true }),
];

test('只 add 索引里还没有内容的文件', () => {
  assert.deepEqual(selectStagingPaths(files, { includeUnstaged: true }), ['src/a.ts']);
});

test('已暂存的文件不再 add，避免冲掉用户的部分暂存（F3）', () => {
  const paths = selectStagingPaths(files, { includeUnstaged: true });
  assert.ok(!paths.includes('src/b.ts'));
});

test('已经进索引的删除不再 add，否则整次提交会被 pathspec 打断', () => {
  const paths = selectStagingPaths(files, { includeUnstaged: true });
  assert.ok(!paths.includes('src/gone.ts'));
});

test('未跟踪文件默认不进提交', () => {
  const paths = selectStagingPaths(files, { includeUnstaged: true });
  assert.ok(!paths.includes('.env'));
  assert.ok(!paths.includes('.env.example'));
});

test('白名单之外的文件一个都不碰', () => {
  assert.deepEqual(selectStagingPaths(files, { includeUnstaged: true, paths: ['src/a.ts'] }), [
    'src/a.ts',
  ]);
});

test('白名单里的未跟踪文件仍需 includeUntracked 放行（两道门）', () => {
  assert.deepEqual(selectStagingPaths(files, { includeUnstaged: true, paths: ['.env'] }), []);
  assert.deepEqual(
    selectStagingPaths(files, { includeUnstaged: true, includeUntracked: true, paths: ['.env'] }),
    ['.env'],
  );
});

test('空白名单表示一个都不暂存，不能被当成“没传白名单”（F2）', () => {
  assert.deepEqual(selectStagingPaths(files, { includeUnstaged: true, paths: [] }), []);
});

test('白名单里的未知路径被忽略，不会变成 git 参数', () => {
  assert.deepEqual(
    selectStagingPaths(files, { includeUnstaged: true, paths: ['../../etc/passwd', 'src/a.ts'] }),
    ['src/a.ts'],
  );
});

test('只提交已暂存内容时一个文件都不 add', () => {
  assert.deepEqual(
    selectStagingPaths(files, {
      includeUnstaged: false,
      includeUntracked: true,
      paths: ['src/a.ts'],
    }),
    [],
  );
});

test('白名单长度有上限', () => {
  const many = Array.from({ length: MAX_SELECTED_PATHS + 20 }, (_, index) => file(`f${index}.ts`));
  const paths = selectStagingPaths(many, {
    includeUnstaged: true,
    paths: many.map((item) => item.path),
  });
  assert.equal(paths.length, MAX_SELECTED_PATHS);
});

test('IPC 白名单收口：没传返回 undefined，空数组仍是空数组（F2）', () => {
  assert.equal(normalizeCommitPaths(undefined), undefined);
  assert.equal(normalizeCommitPaths('src/a.ts'), undefined);
  assert.equal(normalizeCommitPaths(null), undefined);
  assert.deepEqual(normalizeCommitPaths([]), []);
  assert.deepEqual(normalizeCommitPaths(['src/a.ts', '', 3, 'src/b.ts']), ['src/a.ts', 'src/b.ts']);
});
