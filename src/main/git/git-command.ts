import { execFile } from 'node:child_process';

/** 查询类命令的默认超时。 */
export const GIT_QUERY_TIMEOUT_MS = 5000;
/** 提交、推送这类可能触发钩子或走网络的命令，给足时间但要能被打断。 */
export const GIT_ACTION_TIMEOUT_MS = 120_000;

const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

export interface GitRunResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  /** 被超时杀掉。这类失败 stdout/stderr 通常是空的，不能和普通失败混在一起。 */
  timedOut: boolean;
}

export function runGit(
  binary: string,
  args: string[],
  cwd: string,
  timeoutMs: number = GIT_QUERY_TIMEOUT_MS,
): Promise<GitRunResult> {
  return new Promise((resolve) => {
    execFile(
      binary,
      args,
      { cwd, timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true, encoding: 'utf8' },
      (error, stdout, stderr) =>
        resolve({
          ok: !error,
          stdout: typeof stdout === 'string' ? stdout : '',
          stderr: typeof stderr === 'string' ? stderr : '',
          timedOut: Boolean(error && (error as { killed?: boolean }).killed),
        }),
    );
  });
}

/**
 * 取给用户看的失败原因。
 *
 * 先看 stderr 再看 stdout：git 有些失败只写在 stdout（例如“nothing to commit”），
 * 只读 stderr 会得到一条没有信息量的默认文案。
 */
export function failureMessage(result: GitRunResult): string {
  const lines = `${result.stderr}\n${result.stdout}`
    .split('\n')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  // fatal/error 开头的行信息量最高；否则取最后一行（“nothing to commit”这类结论在末尾）。
  const fatal = lines.find((line) => /^(fatal|error):/i.test(line));
  return fatal ?? lines[lines.length - 1] ?? 'git command failed';
}

/** 工作区所在的仓库根目录；不在仓库里返回 null。 */
export async function resolveRepoRoot(
  binary: string,
  workspaceRoot: string,
): Promise<string | null> {
  const result = await runGit(binary, ['rev-parse', '--show-toplevel'], workspaceRoot);
  const root = result.ok ? result.stdout.trim() : '';
  return root || null;
}
