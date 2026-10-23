import type { GitActionResult, GitCommitInput, GitPushInput } from '../../shared/contracts/git';
import { GIT_ACTION_TIMEOUT_MS, failureMessage, resolveRepoRoot, runGit } from './git-command';
import { resolveGitBinary } from './git-environment';
import { readGitStatus } from './git-status';

/**
 * 提交与推送。
 *
 * 失败不走异常：git 的错误信息要原样带回渲染侧展示（比如“没有可提交的内容”、
 * “远端有新提交”），所以统一返回 { ok, error, status }，status 是动作之后的最新快照。
 */

async function fail(workspaceRoot: string, error: string): Promise<GitActionResult> {
  return { ok: false, error, status: await readGitStatus(workspaceRoot) };
}

export async function commitChanges(input: GitCommitInput): Promise<GitActionResult> {
  const binary = await resolveGitBinary();
  if (!binary) return fail(input.workspaceRoot, 'git is not available');

  const root = await resolveRepoRoot(binary, input.workspaceRoot);
  if (!root) return fail(input.workspaceRoot, 'not a git repository');

  if (input.includeUnstaged) {
    const add = await runGit(binary, ['add', '-A'], root, GIT_ACTION_TIMEOUT_MS);
    if (!add.ok) return fail(input.workspaceRoot, failureMessage(add));
  }

  const commit = await runGit(binary, ['commit', '-m', input.message], root, GIT_ACTION_TIMEOUT_MS);
  if (!commit.ok) return fail(input.workspaceRoot, failureMessage(commit));

  return { ok: true, error: null, status: await readGitStatus(input.workspaceRoot) };
}

export async function pushChanges(input: GitPushInput): Promise<GitActionResult> {
  const binary = await resolveGitBinary();
  if (!binary) return fail(input.workspaceRoot, 'git is not available');

  const root = await resolveRepoRoot(binary, input.workspaceRoot);
  if (!root) return fail(input.workspaceRoot, 'not a git repository');

  let push = await runGit(binary, ['push'], root, GIT_ACTION_TIMEOUT_MS);
  // 首次推送的分支没有 upstream，补一次 -u，不然用户得自己去终端设跟踪分支。
  if (!push.ok && /no upstream|--set-upstream|set-upstream/i.test(push.stderr)) {
    push = await runGit(binary, ['push', '-u', 'origin', 'HEAD'], root, GIT_ACTION_TIMEOUT_MS);
  }
  if (!push.ok) return fail(input.workspaceRoot, failureMessage(push));

  return { ok: true, error: null, status: await readGitStatus(input.workspaceRoot) };
}
