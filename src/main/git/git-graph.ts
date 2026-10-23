import type { GitGraph, GitGraphCommit } from '../../shared/contracts/git';
import { resolveRepoRoot, runGit } from './git-command';
import { resolveGitBinary } from './git-environment';

/**
 * 提交图谱的数据源。
 *
 * 只取「谁是谁的父」这类纯数据，连线怎么画交给渲染侧的布局函数：
 * 主进程里算坐标既难测，也不该跟着视图一起变。
 */

const DEFAULT_LIMIT = 300;
const FIELD = '\x1f';
const RECORD = '\x1e';

function cleanRefs(raw: string): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((item) => item.trim())
    .map((item) => item.replace(/^HEAD ->\s*/, ''))
    .map((item) => item.replace(/^tag:\s*/, ''))
    .filter((item) => item.length > 0 && item !== 'HEAD');
}

export function parseGraph(stdout: string): GitGraphCommit[] {
  const commits: GitGraphCommit[] = [];
  for (const record of stdout.split(RECORD)) {
    const line = record.trim();
    if (!line) continue;
    const fields = line.split(FIELD);
    if (fields.length < 7) continue;
    const [hash, shortHash, author, timestamp, subject, parents, refs] = fields;
    if (!hash) continue;
    const seconds = Number.parseInt(timestamp ?? '0', 10);
    commits.push({
      hash,
      shortHash: shortHash ?? hash.slice(0, 7),
      subject: subject ?? '',
      author: author ?? '',
      timestamp: Number.isNaN(seconds) ? 0 : seconds,
      parents: (parents ?? '').split(' ').filter((item) => item.length > 0),
      refs: cleanRefs(refs ?? ''),
    });
  }
  return commits;
}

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
