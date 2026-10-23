import type { GitChangedFile, GitStatusSummary } from '../../shared/contracts/git';
import { resolveRepoRoot, runGit } from './git-command';
import { resolveGitBinary } from './git-environment';
import { parseNumstat, parseStatus } from './git-parse';

/**
 * 读取工作区的 git 快照。
 *
 * 这里的判定原则和 ZCode 一致：git 缺失、目录不是仓库都不是错误，
 * 一律返回结构完整的 summary（两个布尔为假），上层不需要 try/catch。
 */

export function emptyGitStatus(
  gitAvailable: boolean,
  errorCode: GitStatusSummary['errorCode'] = null,
): GitStatusSummary {
  return {
    gitAvailable,
    isRepository: false,
    branch: null,
    ahead: 0,
    behind: 0,
    dirty: false,
    files: [],
    added: 0,
    removed: 0,
    errorCode,
  };
}

export async function readGitStatus(workspaceRoot: string): Promise<GitStatusSummary> {
  const binary = await resolveGitBinary();
  if (!binary) return emptyGitStatus(false);

  const repoRoot = await resolveRepoRoot(binary, workspaceRoot);
  if (!repoRoot) return emptyGitStatus(true);

  const [status, unstaged, staged] = await Promise.all([
    runGit(
      binary,
      ['status', '--porcelain=v2', '--branch', '--untracked-files=all', '-z'],
      repoRoot,
    ),
    runGit(binary, ['diff', '--numstat', '-z', '--find-renames'], repoRoot),
    runGit(binary, ['diff', '--cached', '--numstat', '-z', '--find-renames'], repoRoot),
  ]);

  // status 失败不代表“不是仓库”：超时、输出超限、权限问题都会走到这里，
  // 说成“不是仓库”会把用户引向完全错误的排查方向。
  if (!status.ok)
    return emptyGitStatus(true, status.timedOut ? 'command-timeout' : 'command-failed');
  // numstat 失败时如果照旧解析，会拿着被截断的输出给出偏小的增删行数，这里直接判失败。
  if (!unstaged.ok || !staged.ok) {
    const failed = !unstaged.ok ? unstaged : staged;
    return emptyGitStatus(true, failed.timedOut ? 'command-timeout' : 'command-failed');
  }

  const parsed = parseStatus(status.stdout);
  const stats = new Map(parseNumstat(unstaged.stdout));
  for (const [path, value] of parseNumstat(staged.stdout)) {
    const existing = stats.get(path);
    stats.set(path, {
      added: (existing?.added ?? 0) + value.added,
      removed: (existing?.removed ?? 0) + value.removed,
    });
  }

  const files: GitChangedFile[] = parsed.entries.map((entry) => {
    const stat = stats.get(entry.path);
    return {
      path: entry.path,
      added: stat?.added ?? 0,
      removed: stat?.removed ?? 0,
      indexStatus: entry.indexStatus,
      worktreeStatus: entry.worktreeStatus,
      untracked: entry.untracked,
      conflicted: entry.conflicted,
    };
  });

  return {
    gitAvailable: true,
    isRepository: true,
    branch: parsed.branch,
    ahead: parsed.ahead,
    behind: parsed.behind,
    dirty: files.length > 0,
    files,
    added: files.reduce((total, file) => total + file.added, 0),
    removed: files.reduce((total, file) => total + file.removed, 0),
    errorCode: null,
  };
}
