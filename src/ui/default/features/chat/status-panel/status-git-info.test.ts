import assert from 'node:assert/strict';
import test from 'node:test';
import type { GitStatusSummary } from '../../../../../shared/contracts/git.ts';
import { toStatusGitInfo } from './status-git-info.ts';

function summary(patch: Partial<GitStatusSummary>): GitStatusSummary {
  return {
    gitAvailable: true,
    isRepository: true,
    branch: 'main',
    ahead: 1,
    behind: 0,
    dirty: false,
    files: [],
    added: 0,
    removed: 0,
    errorCode: null,
    ...patch,
  };
}

test('没有 git：不渲染 Git 分区', () => {
  assert.equal(toStatusGitInfo(summary({ gitAvailable: false, isRepository: false })), null);
  assert.equal(toStatusGitInfo(null), null);
});

test('不是仓库：不渲染 Git 分区', () => {
  assert.equal(toStatusGitInfo(summary({ isRepository: false })), null);
});

test('工作区被拒绝：必须返回带 error 的对象（否则错误行渲染不到）', () => {
  // 被拒绝时 isRepository 同样是 false，这里锁住判断顺序。
  const info = toStatusGitInfo(summary({ isRepository: false, errorCode: 'workspace-denied' }));
  assert.notEqual(info, null);
  assert.equal(info?.error, 'workspace-denied');
  assert.equal(info?.files, 0);
  assert.equal(info?.changes, null);
});

test('查询失败：错误码透传，不被当成“不是仓库”', () => {
  const info = toStatusGitInfo(summary({ isRepository: false, errorCode: 'command-timeout' }));
  assert.equal(info?.error, 'command-timeout');
});

test('正常工作区：映射分支、增删与文件计数', () => {
  const info = toStatusGitInfo(
    summary({
      files: [
        {
          path: 'src/a.ts',
          added: 3,
          removed: 1,
          stagedAdded: 0,
          stagedRemoved: 0,
          indexStatus: '.',
          worktreeStatus: 'M',
          untracked: false,
          conflicted: false,
        },
        {
          path: '.env',
          added: 0,
          removed: 0,
          stagedAdded: 0,
          stagedRemoved: 0,
          indexStatus: '?',
          worktreeStatus: '?',
          untracked: true,
          conflicted: false,
        },
      ],
      added: 3,
      removed: 1,
      dirty: true,
    }),
  );

  assert.equal(info?.branch, 'main');
  assert.equal(info?.ahead, 1);
  assert.deepEqual(info?.changes, { added: 3, removed: 1, files: 2 });
  assert.equal(info?.files, 2);
  // 未跟踪文件在清单里默认不勾，但仍然是清单的一行。
  assert.deepEqual(
    info?.changedFiles.map((file) => file.untracked),
    [false, true],
  );
  assert.equal(info?.error, null);
});

test('干净工作区：没有改动，但仍保留分区', () => {
  const info = toStatusGitInfo(summary({}));
  assert.notEqual(info, null);
  assert.equal(info?.changes, null);
  assert.equal(info?.dirty, false);
});

test('每个文件的数字等于这次提交会带走的改动（S5）', () => {
  const info = toStatusGitInfo(
    summary({
      files: [
        {
          // 部分暂存：索引里 +2，工作区还有 +5 没暂存。
          path: 'src/partial.ts',
          added: 7,
          removed: 0,
          stagedAdded: 2,
          stagedRemoved: 0,
          indexStatus: 'M',
          worktreeStatus: 'M',
          untracked: false,
          conflicted: false,
        },
        {
          // 完全未暂存：整个工作区改动都会进这次提交。
          path: 'src/loose.ts',
          added: 5,
          removed: 0,
          stagedAdded: 0,
          stagedRemoved: 0,
          indexStatus: '.',
          worktreeStatus: 'M',
          untracked: false,
          conflicted: false,
        },
      ],
      added: 12,
      removed: 0,
      dirty: true,
    }),
  );

  const partial = info?.changedFiles.find((file) => file.path === 'src/partial.ts');
  assert.deepEqual(
    { added: partial?.added, removed: partial?.removed, staged: partial?.staged },
    {
      added: 2,
      removed: 0,
      staged: true,
    },
  );

  const loose = info?.changedFiles.find((file) => file.path === 'src/loose.ts');
  assert.deepEqual({ added: loose?.added, staged: loose?.staged }, { added: 5, staged: false });

  // 面板总览仍然是「工作区有多脏」，两者口径不同，不能混。
  assert.deepEqual(info?.changes, { added: 12, removed: 0, files: 2 });
});
