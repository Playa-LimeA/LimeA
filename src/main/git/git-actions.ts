import type { GitActionResult, GitCommitInput, GitPushInput } from '../../shared/contracts/git';
import {
  GIT_ACTION_TIMEOUT_MS,
  failureMessage,
  resolveRepoRoot,
  runGit,
  type GitRunResult,
} from './git-command';
import { resolveGitBinary } from './git-environment';
import { readGitStatus } from './git-status';

/**
 * 提交与推送。
 *
 * 失败不走异常：git 的错误信息要原样带回渲染侧展示，所以统一返回
 * `{ ok, errorCode, error, status }`，status 是动作之后的最新快照。
 *
 * errorCode 是应用自己的分类，渲染侧据此本地化；git 原生报错放在 error 里，
 * 作为细节附在本地化文案后面。
 */

/** 一次 add 最多带多少个路径，避免命令行过长。 */
const STAGE_BATCH = 100;

/** 超时和普通失败要分开：超时的 stdout/stderr 是空的，文案不能说成“命令失败”。 */
function failureCode(result: GitRunResult): GitActionResult['errorCode'] {
  return result.timedOut ? 'command-timeout' : 'command-failed';
}

async function fail(
  workspaceRoot: string,
  errorCode: GitActionResult['errorCode'],
  error: string | null,
): Promise<GitActionResult> {
  return { ok: false, errorCode, error, status: await readGitStatus(workspaceRoot) };
}

async function resolvePushRemote(
  binary: string,
  root: string,
  branch: string,
): Promise<string | null> {
  const config = async (key: string): Promise<string> => {
    const result = await runGit(binary, ['config', '--get', key], root);
    return result.ok ? result.stdout.trim() : '';
  };

  // 优先用这个分支自己配的远端，其次 pushDefault，最后才在「只有一个远端」时兜底。
  // 绝不硬编码 origin：fork 流里 origin 是用户自己的 fork，猜错就是推错地方。
  const configured = branch ? await config(`branch.${branch}.remote`) : '';
  if (configured) return configured;

  const pushDefault = await config('remote.pushDefault');
  if (pushDefault) return pushDefault;

  const remotes = (await runGit(binary, ['remote'], root)).stdout
    .split('\n')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return remotes.length === 1 ? (remotes[0] ?? null) : null;
}

export async function commitChanges(input: GitCommitInput): Promise<GitActionResult> {
  const binary = await resolveGitBinary();
  if (!binary) return fail(input.workspaceRoot, 'git-unavailable', null);

  const root = await resolveRepoRoot(binary, input.workspaceRoot);
  if (!root) return fail(input.workspaceRoot, 'not-a-repository', null);

  const before = await readGitStatus(input.workspaceRoot);
  const conflicted = before.files.filter((file) => file.conflicted).map((file) => file.path);
  // `git add -A` 会把带冲突标记的文件当作「已解决」暂存，提交后标记直接进仓库。
  // 提前拒绝，让用户先把冲突解决掉。
  if (conflicted.length > 0)
    return fail(input.workspaceRoot, 'unresolved-conflicts', conflicted.slice(0, 20).join(', '));

  if (input.includeUnstaged) {
    const paths = before.files
      // 删除已经进索引（indexStatus='D' 且工作区已无该文件）的条目再 add 会报
      // "pathspec did not match any files" 并中断整次提交，必须跳过。
      .filter((file) => !(file.indexStatus === 'D' && file.worktreeStatus === '.'))
      // 未跟踪文件默认不提交：.env / 凭据 / 构建产物最容易藏在这里。
      .filter((file) => input.includeUntracked === true || !file.untracked)
      // ':(literal)' 关掉 pathspec 通配，否则 report[2024].txt 会把 report2.txt 也扫进来。
      .map((file) => `:(literal)${file.path}`);

    for (let index = 0; index < paths.length; index += STAGE_BATCH) {
      const batch = paths.slice(index, index + STAGE_BATCH);
      const add = await runGit(binary, ['add', '-A', '--', ...batch], root, GIT_ACTION_TIMEOUT_MS);
      if (!add.ok) return fail(input.workspaceRoot, failureCode(add), failureMessage(add));
    }
  }

  const commit = await runGit(binary, ['commit', '-m', input.message], root, GIT_ACTION_TIMEOUT_MS);
  if (!commit.ok) return fail(input.workspaceRoot, failureCode(commit), failureMessage(commit));

  return {
    ok: true,
    errorCode: null,
    error: null,
    status: await readGitStatus(input.workspaceRoot),
  };
}

export async function pushChanges(input: GitPushInput): Promise<GitActionResult> {
  const binary = await resolveGitBinary();
  if (!binary) return fail(input.workspaceRoot, 'git-unavailable', null);

  const root = await resolveRepoRoot(binary, input.workspaceRoot);
  if (!root) return fail(input.workspaceRoot, 'not-a-repository', null);

  let push = await runGit(binary, ['push'], root, GIT_ACTION_TIMEOUT_MS);

  if (!push.ok && /no upstream|set-upstream/i.test(push.stderr)) {
    const branchResult = await runGit(binary, ['rev-parse', '--abbrev-ref', 'HEAD'], root);
    const branch = branchResult.ok ? branchResult.stdout.trim() : '';
    const remote = await resolvePushRemote(binary, root, branch);
    if (!remote) {
      const remotes = (await runGit(binary, ['remote'], root)).stdout
        .split('\n')
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
      // 有多个远端且没有配置默认值时不猜，交给用户去配。
      return fail(input.workspaceRoot, 'no-push-remote', remotes.join(', '));
    }
    push = await runGit(binary, ['push', '-u', remote, 'HEAD'], root, GIT_ACTION_TIMEOUT_MS);
  }

  if (!push.ok) return fail(input.workspaceRoot, failureCode(push), failureMessage(push));

  return {
    ok: true,
    errorCode: null,
    error: null,
    status: await readGitStatus(input.workspaceRoot),
  };
}
