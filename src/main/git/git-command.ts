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
    const child = execFile(
      binary,
      args,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: MAX_OUTPUT_BYTES,
        windowsHide: true,
        encoding: 'utf8',
        env: {
          ...process.env,
          // 需要凭据时立刻失败，而不是停下来等用户输入。
          GIT_TERMINAL_PROMPT: '0',
        },
      },
      (error, stdout, stderr) =>
        resolve({
          ok: !error,
          stdout: typeof stdout === 'string' ? stdout : '',
          stderr: typeof stderr === 'string' ? stderr : '',
          timedOut: Boolean(error && (error as { killed?: boolean }).killed),
        }),
    );
    // execFile 默认给子进程一个**永远不会被关闭**的 stdin 管道：
    // git / ssh / askpass 读它会一直等数据（不是 EOF），表现就是「点了提交或推送之后
    // 一直转圈」，用户只能等 120 秒超时。这里立刻关掉，等于给了一个 EOF。
    child.stdin?.end();
  });
}

/** git 在拿不到凭据时的几种说法，命中就说明该去终端认证，不是仓库有问题。 */
const AUTH_FAILURE_PATTERN =
  /could not read (username|password)|authentication failed|terminal prompts disabled|permission denied \(publickey|http basic: access denied|invalid username or password/i;

export function isAuthFailure(result: GitRunResult): boolean {
  return AUTH_FAILURE_PATTERN.test(`${result.stderr}\n${result.stdout}`);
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
