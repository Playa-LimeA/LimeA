import type { GitStatusSummary } from '../../../../../shared/contracts/git';
import type { StatusGitInfo } from './status-panel-placeholder';

/**
 * git 快照 → 面板数据的映射。
 *
 * 单独成文件是为了能直接单测（只依赖 type import，Node 的类型擦除可以跑）。
 * 判断顺序有坑：被拒绝/查询失败时 `isRepository` 也是 false，
 * 先判 `isRepository` 会让错误分支永远走不到。
 */
export function toStatusGitInfo(status: GitStatusSummary | null): StatusGitInfo | null {
  if (!status || !status.gitAvailable) return null;

  // errorCode 必须先判：被拒绝或查询失败时 isRepository 同样是 false，
  // 先判 isRepository 会让错误分支永远走不到，面板又变回“分区凭空消失”。
  if (status.errorCode) {
    return {
      branch: '',
      ahead: 0,
      behind: 0,
      dirty: false,
      changes: null,
      files: 0,
      stagedFiles: 0,
      trackedFiles: 0,
      changedFiles: [],
      error: status.errorCode,
    };
  }

  if (!status.isRepository) return null;

  const fileCount = status.files.length;
  return {
    branch: status.branch ?? '',
    ahead: status.ahead,
    behind: status.behind,
    dirty: status.dirty,
    changes:
      fileCount > 0 ? { added: status.added, removed: status.removed, files: fileCount } : null,
    files: fileCount,
    stagedFiles: status.files.filter((file) => file.indexStatus !== '.' && file.indexStatus !== '?')
      .length,
    trackedFiles: status.files.filter((file) => !file.untracked).length,
    changedFiles: status.files.map((file) => ({
      path: file.path,
      added: file.added,
      removed: file.removed,
      status: `${file.indexStatus}${file.worktreeStatus}`,
      staged: file.indexStatus !== '.' && file.indexStatus !== '?',
      untracked: file.untracked,
    })),
    error: null,
  };
}
