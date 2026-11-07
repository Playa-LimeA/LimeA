import assert from 'node:assert/strict';
import test from 'node:test';
import { isAllowedWorkspace, normalizeWorkspaceRoot } from './git-workspace.ts';

const roots = ['E:/git-test'];

test('精确匹配允许读和写', () => {
  assert.equal(isAllowedWorkspace(roots, 'E:/git-test', 'read', 'win32'), true);
  assert.equal(isAllowedWorkspace(roots, 'E:/git-test', 'write', 'win32'), true);
});

test('读允许子目录，写不允许', () => {
  assert.equal(isAllowedWorkspace(roots, 'E:/git-test/src', 'read', 'win32'), true);
  assert.equal(isAllowedWorkspace(roots, 'E:/git-test/src', 'write', 'win32'), false);
});

test('.. 不能逃出工作区', () => {
  assert.equal(isAllowedWorkspace(roots, 'E:/git-test/../secret-repo', 'read', 'win32'), false);
  assert.equal(isAllowedWorkspace(roots, 'E:/git-test/..', 'read', 'win32'), false);
  assert.equal(isAllowedWorkspace(roots, 'E:/git-test/../git-test', 'read', 'win32'), true);
});

test('前缀相同的兄弟目录不算命中', () => {
  assert.equal(isAllowedWorkspace(roots, 'E:/git-test2', 'read', 'win32'), false);
});

test('反斜杠与多余分隔符等价', { skip: process.platform !== 'win32' }, () => {
  assert.equal(isAllowedWorkspace(roots, 'E:\\git-test\\src\\', 'read', 'win32'), true);
  assert.equal(normalizeWorkspaceRoot('E:\\git-test\\\\src\\', 'win32'), 'e:/git-test/src');
});

test('只有 Windows 忽略大小写', () => {
  assert.equal(isAllowedWorkspace(['E:/Repo'], 'e:/repo', 'read', 'win32'), true);
  assert.equal(isAllowedWorkspace(['/home/User/Repo'], '/home/user/repo', 'read', 'linux'), false);
});

test('空输入不放行', () => {
  assert.equal(isAllowedWorkspace(roots, '   ', 'read', 'win32'), false);
  assert.equal(isAllowedWorkspace([''], 'E:/git-test', 'read', 'win32'), false);
});
