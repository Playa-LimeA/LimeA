import type { GitChangedFile, GitStatusSummary } from '../../shared/contracts/git.ts';
import { resolveRepoRoot, runGit } from './git-command.ts';
import { resolveGitBinary } from './git-environment.ts';
import { parseNumstat, parseStatus } from './git-parse.ts';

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
  // 两份 numstat 分开留：相加得到「工作区 vs HEAD」的总量，单留
  // 索引那份才能说清「这次提交会带走多少行」。
  const unstagedStats = new Map(parseNumstat(unstaged.stdout));
  const stagedStats = new Map(parseNumstat(staged.stdout));

  const files: GitChangedFile[] = parsed.entries.map((entry) => {
    const worktree = unstagedStats.get(entry.path);
    const index = stagedStats.get(entry.path);
    return {
      path: entry.path,
      added: (index?.added ?? 0) + (worktree?.added ?? 0),
      removed: (index?.removed ?? 0) + (worktree?.removed ?? 0),
      stagedAdded: index?.added ?? 0,
      stagedRemoved: index?.removed ?? 0,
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
