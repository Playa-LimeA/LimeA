import type { GitGraph } from '../../shared/contracts/git.ts';
import { resolveRepoRoot, runGit } from './git-command.ts';
import { resolveGitBinary } from './git-environment.ts';
import { FIELD, RECORD, parseGraph } from './git-parse.ts';

/**
 * 提交图谱的数据源。
 *
 * 只取「谁是谁的父」这类纯数据，连线怎么画交给渲染侧的布局函数：
 * 主进程里算坐标既难测，也不该跟着视图一起变。
 */

const DEFAULT_LIMIT = 300;
export async function readGitGraph(
  workspaceRoot: string,
  limit: number = DEFAULT_LIMIT,
): Promise<GitGraph> {
  const binary = await resolveGitBinary();
  if (!binary) return { commits: [], current: null, errorCode: null };

  const root = await resolveRepoRoot(binary, workspaceRoot);
  if (!root) return { commits: [], current: null, errorCode: null };

  const [log, head] = await Promise.all([
    runGit(
      binary,
      [
        'log',
        '--all',
        '--date-order',
        `--max-count=${Math.max(1, Math.min(limit, 1000))}`,
        `--pretty=format:%H${FIELD}%h${FIELD}%an${FIELD}%at${FIELD}%s${FIELD}%P${FIELD}%D${RECORD}`,
      ],
      root,
    ),
    runGit(binary, ['rev-parse', '--abbrev-ref', 'HEAD'], root),
  ]);

  if (!log.ok) return { commits: [], current: null, errorCode: null };

  const current = head.ok ? head.stdout.trim() : '';
  return {
    commits: parseGraph(log.stdout),
    current: current && current !== 'HEAD' ? current : null,
    errorCode: null,
  };
}
