import assert from 'node:assert/strict';
import test from 'node:test';
import { isFileChecked, rowState, selectedPaths } from './commit-selection.ts';
import type { StatusGitFile } from './status-panel-placeholder.ts';

function file(path: string, overrides: Partial<StatusGitFile> = {}): StatusGitFile {
  return {
    path,
    added: 1,
    removed: 0,
    status: '.M',
    staged: false,
    untracked: false,
    ...overrides,
  };
}

const staged = file('src/staged.ts', { status: 'M.', staged: true });
const loose = file('src/loose.ts');
const untracked = file('.env', { status: '??', untracked: true });

const both = { includeUnstaged: true, includeUntracked: true };
const noUnstaged = { includeUnstaged: false, includeUntracked: true };

test('已暂存的文件永远是 locked', () => {
  assert.equal(rowState(staged, both), 'locked');
});

test('已暂存的文件在关掉「包含未暂存的更改」时仍是 locked，不是 excluded', () => {
  // 这条顺序被调换会让人彻底无法提交：excluded 不勾选 → 计数 0 → 按钮禁用。
  assert.equal(rowState(staged, noUnstaged), 'locked');
  assert.equal(isFileChecked(staged, noUnstaged), true);
});

test('关掉「包含未暂存的更改」时，未暂存的文件一律 excluded', () => {
  assert.equal(rowState(loose, noUnstaged), 'excluded');
  assert.equal(isFileChecked(loose, noUnstaged), false);
});

test('未跟踪文件由分组开关决定可勾选，默认不勾', () => {
  const off = { includeUnstaged: true, includeUntracked: false };
  assert.equal(rowState(untracked, off), 'excluded');
  assert.equal(isFileChecked(untracked, off), false);

  assert.equal(rowState(untracked, both), 'selectable');
  assert.equal(isFileChecked(untracked, both), false);
  assert.equal(isFileChecked(untracked, { ...both, overrides: { '.env': true } }), true);
});

test('选中的路径集合 = 这次提交的内容：locked 恒在、excluded 恒不在', () => {
  assert.deepEqual(selectedPaths([loose, staged, untracked], both), [
    'src/loose.ts',
    'src/staged.ts',
  ]);
  // 用户取消了未暂存的 loose，只剩索引里的 staged。
  assert.deepEqual(
    selectedPaths([loose, staged, untracked], {
      ...both,
      overrides: { 'src/loose.ts': false },
    }),
    ['src/staged.ts'],
  );
  // 关掉「包含未暂存的更改」：路径白名单传什么都不影响结果。
  assert.deepEqual(selectedPaths([loose, staged, untracked], noUnstaged), ['src/staged.ts']);
});
