import assert from 'node:assert/strict';
import test from 'node:test';
import type { GitChangedFile } from '../../shared/contracts/git.ts';
import { MAX_SELECTED_PATHS, selectStagingPaths } from './git-stage-select.ts';

function file(path: string, overrides: Partial<GitChangedFile> = {}): GitChangedFile {
  return {
    path,
    added: 1,
    removed: 0,
    indexStatus: '.',
    worktreeStatus: 'M',
    untracked: false,
    conflicted: false,
    ...overrides,
  };
}

const files: GitChangedFile[] = [
  file('src/a.ts'),
  file('src/b.ts', { indexStatus: 'M', worktreeStatus: '.' }),
  file('src/gone.ts', { indexStatus: 'D', worktreeStatus: '.' }),
  file('.env', { indexStatus: '?', worktreeStatus: '?', untracked: true }),
  file('.env.example', { indexStatus: '?', worktreeStatus: '?', untracked: true }),
];

test('不给白名单时提交全部已跟踪改动', () => {
  assert.deepEqual(selectStagingPaths(files, { includeUnstaged: true }), ['src/a.ts', 'src/b.ts']);
});

test('已经进索引的删除不再 add，否则整次提交会被 pathspec 打断', () => {
  const paths = selectStagingPaths(files, { includeUnstaged: true });
  assert.ok(!paths.includes('src/gone.ts'));
});

test('未跟踪文件默认不进提交，即使它不是新文件', () => {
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
