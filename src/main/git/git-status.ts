import { execFile } from 'node:child_process';
import type { GitChangedFile, GitStatusSummary } from '../../shared/contracts/git';
import { resolveGitBinary } from './git-environment';

/**
 * 读取工作区的 git 快照。
 *
 * 这里的判定原则和 ZCode 一致：git 缺失、目录不是仓库都不是错误，
 * 一律返回结构完整的 summary（两个布尔为假），上层不需要 try/catch。
 */

const COMMAND_TIMEOUT_MS = 5000;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

interface RunResult {
  ok: boolean;
  stdout: string;
}

function runGit(binary: string, args: string[], cwd: string): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(
      binary,
      args,
      {
        cwd,
        timeout: COMMAND_TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT_BYTES,
        windowsHide: true,
        encoding: 'utf8',
      },
      (error, stdout) => resolve({ ok: !error, stdout: typeof stdout === 'string' ? stdout : '' }),
    );
  });
}

interface StatusEntry {
  path: string;
  indexStatus: string;
  worktreeStatus: string;
  untracked: boolean;
}

export interface ParsedStatus {
  branch: string | null;
  ahead: number;
  behind: number;
  entries: StatusEntry[];
}

function parseAheadBehind(value: string): { ahead: number; behind: number } {
  const ahead = /\+(\d+)/.exec(value);
  const behind = /-(\d+)/.exec(value);
  return {
    ahead: ahead ? Number.parseInt(ahead[1] ?? '0', 10) : 0,
    behind: behind ? Number.parseInt(behind[1] ?? '0', 10) : 0,
  };
}

/**
 * 解析 `git status --porcelain=v2 --branch -z`。
 *
 * 用 -z 是因为它不做路径转义，也不用担心本地化；代价是重命名条目会多出一条
 * 记录（原路径），遍历时要吃掉它，否则后面的条目全部错位。
 */
export function parseStatus(stdout: string): ParsedStatus {
  const records = stdout.split('\0').filter((record) => record.length > 0);
  const entries: StatusEntry[] = [];
  let branch: string | null = null;
  let ahead = 0;
  let behind = 0;

  for (let index = 0; index < records.length; index += 1) {
    const record = records[index] ?? '';

    if (record.startsWith('# ')) {
      if (record.startsWith('# branch.head ')) {
        const head = record.slice('# branch.head '.length);
        branch = head === '(detached)' ? null : head;
      } else if (record.startsWith('# branch.ab ')) {
        const parsed = parseAheadBehind(record.slice('# branch.ab '.length));
        ahead = parsed.ahead;
        behind = parsed.behind;
      }
      continue;
    }

    if (record.startsWith('? ')) {
      entries.push({
        path: record.slice(2),
        indexStatus: '?',
        worktreeStatus: '?',
        untracked: true,
      });
      continue;
    }

    if (record.startsWith('2 ')) {
      // 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>
      const parts = record.split(' ');
      const status = parts[1] ?? '..';
      const path = parts.slice(9).join(' ');
      if (path) {
        entries.push({
          path,
          indexStatus: status[0] ?? '.',
          worktreeStatus: status[1] ?? '.',
          untracked: false,
        });
      }
      // 下一条记录是重命名前的原路径，跳过。
      index += 1;
      continue;
    }

    if (record.startsWith('1 ')) {
      // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
      const parts = record.split(' ');
      const status = parts[1] ?? '..';
      const path = parts.slice(8).join(' ');
      if (path) {
        entries.push({
          path,
          indexStatus: status[0] ?? '.',
          worktreeStatus: status[1] ?? '.',
          untracked: false,
        });
      }
      continue;
    }

    if (record.startsWith('u ')) {
      // u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
      const parts = record.split(' ');
      const status = parts[1] ?? '..';
      const path = parts.slice(10).join(' ');
      if (path) {
        entries.push({
          path,
          indexStatus: status[0] ?? '.',
          worktreeStatus: status[1] ?? '.',
          untracked: false,
        });
      }
    }
  }

  return { branch, ahead, behind, entries };
}

/**
 * 解析 `git diff --numstat -z`。
 *
 * 二进制文件的两列是 `-`，按 0 处理；重命名条目在 -z 下第三段为空，
 * 后面跟两条路径记录（旧、新），统计只记新路径。
 */
export function parseNumstat(stdout: string): Map<string, { added: number; removed: number }> {
  const stats = new Map<string, { added: number; removed: number }>();
  const records = stdout.split('\0');

  const toCount = (value: string): number => {
    if (value === '-') return 0;
    const parsed = Number.parseInt(value, 10);
    return Number.isNaN(parsed) ? 0 : parsed;
  };

  for (let index = 0; index < records.length; index += 1) {
    const record = records[index] ?? '';
    if (!record) continue;
    const parts = record.split('\t');
    if (parts.length < 2) continue;
    const added = toCount(parts[0] ?? '');
    const removed = toCount(parts[1] ?? '');
    if (parts.length >= 3 && parts[2]) {
      stats.set(parts[2], { added, removed });
      continue;
    }
    // 重命名：本条只有两列，后面两条记录依次是旧路径、新路径。
    const nextPath = records[index + 2] ?? '';
    index += 2;
    if (nextPath) stats.set(nextPath, { added, removed });
  }

  return stats;
}

function emptySummary(gitAvailable: boolean): GitStatusSummary {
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
  };
}

export async function readGitStatus(workspaceRoot: string): Promise<GitStatusSummary> {
  const binary = await resolveGitBinary();
  if (!binary) return emptySummary(false);

  const root = await runGit(binary, ['rev-parse', '--show-toplevel'], workspaceRoot);
  const repoRoot = root.ok ? root.stdout.trim() : '';
  if (!repoRoot) return emptySummary(true);

  const [status, unstaged, staged] = await Promise.all([
    runGit(
      binary,
      ['status', '--porcelain=v2', '--branch', '--untracked-files=all', '-z'],
      repoRoot,
    ),
    runGit(binary, ['diff', '--numstat', '-z', '--find-renames'], repoRoot),
    runGit(binary, ['diff', '--cached', '--numstat', '-z', '--find-renames'], repoRoot),
  ]);

  if (!status.ok) return emptySummary(true);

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
  };
}
