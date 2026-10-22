import { execFile } from 'node:child_process';
import { join } from 'node:path';

/**
 * git 可执行文件的探测。
 *
 * 只认实际能跑起来的二进制：每个候选都执行一次 `git --version`，
 * 退出码为 0 才算可用。结果在进程内缓存，避免每次状态查询都跑一遍探测。
 */

const PROBE_TIMEOUT_MS = 3000;

/** 候选顺序即优先级：显式覆盖 -> PATH -> 常见安装位置。 */
function listCandidates(): string[] {
  const candidates: string[] = [];
  const override = process.env.LIMEA_GIT_BINARY?.trim();
  if (override) candidates.push(override);

  candidates.push('git');

  if (process.platform === 'win32') {
    for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) {
      if (!base) continue;
      candidates.push(join(base, 'Git', 'cmd', 'git.exe'));
      candidates.push(join(base, 'Git', 'bin', 'git.exe'));
    }
  } else {
    // GUI 启动的进程 PATH 往往很短，Homebrew / 手工安装的位置要显式兜一下。
    candidates.push('/opt/homebrew/bin/git', '/usr/local/bin/git', '/usr/bin/git');
  }

  return [...new Set(candidates)];
}

function probe(candidate: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(candidate, ['--version'], { timeout: PROBE_TIMEOUT_MS, windowsHide: true }, (error) =>
      resolve(!error),
    );
  });
}

let cached: Promise<string | null> | null = null;

/** 返回可用的 git 可执行文件；环境里没有 git 时返回 null。 */
export function resolveGitBinary(): Promise<string | null> {
  cached ??= (async () => {
    for (const candidate of listCandidates()) {
      if (await probe(candidate)) return candidate;
    }
    return null;
  })();
  return cached;
}

/** 清掉探测缓存。用户装完 git 后不必重启应用。 */
export function resetGitBinaryCache(): void {
  cached = null;
}
