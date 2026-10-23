import type {
  GitActionResult,
  GitBranchList,
  GitSwitchBranchInput,
} from '../../shared/contracts/git.ts';
import { GIT_ACTION_TIMEOUT_MS, failureMessage, resolveRepoRoot, runGit } from './git-command.ts';
import { resolveGitBinary } from './git-environment.ts';
import { readGitStatus } from './git-status.ts';

/**
 * 本地分支的列举与检出。
 *
 * 只列本地分支：远端分支要先 fetch，且在没配 upstream 的情况下切过去会进 detached，
 * 这些都属于“分支管理”的范畴，不是状态面板要解决的问题。
 */

export async function listBranches(workspaceRoot: string): Promise<GitBranchList> {
  const binary = await resolveGitBinary();
  if (!binary) return { branches: [], current: null, errorCode: null };

  const root = await resolveRepoRoot(binary, workspaceRoot);
  if (!root) return { branches: [], current: null, errorCode: null };

  // %(HEAD) 对当前分支输出 '*'，对其它分支输出空格。
  const result = await runGit(
    binary,
    ['for-each-ref', '--format=%(HEAD)%(refname:short)', 'refs/heads'],
    root,
  );
  if (!result.ok) return { branches: [], current: null, errorCode: null };

  const branches: string[] = [];
  let current: string | null = null;
  for (const line of result.stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('*')) {
      current = trimmed.slice(1).trim();
      branches.push(current);
      continue;
    }
    branches.push(trimmed);
  }

  return { branches, current, errorCode: null };
}

export async function switchBranch(input: GitSwitchBranchInput): Promise<GitActionResult> {
  const fail = async (
    errorCode: GitActionResult['errorCode'],
    error: string | null,
  ): Promise<GitActionResult> => ({
    ok: false,
    errorCode,
    error,
    status: await readGitStatus(input.workspaceRoot),
  });

  const binary = await resolveGitBinary();
  if (!binary) return fail('git-unavailable', null);

  const root = await resolveRepoRoot(binary, input.workspaceRoot);
  if (!root) return fail('not-a-repository', null);

  if (input.create) {
    const valid = await runGit(binary, ['check-ref-format', '--branch', input.branch], root);
    if (!valid.ok) return fail('command-failed', failureMessage(valid));
  }

  const result = await runGit(
    binary,
    input.create ? ['switch', '-c', input.branch] : ['switch', input.branch],
    root,
    GIT_ACTION_TIMEOUT_MS,
  );
  if (!result.ok) return fail('command-failed', failureMessage(result));

  return {
    ok: true,
    errorCode: null,
    error: null,
    status: await readGitStatus(input.workspaceRoot),
  };
}
