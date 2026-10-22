/** 单个改动文件的行数统计。未跟踪文件、二进制文件没有可用行数，记为 0。 */
export interface GitChangedFile {
  path: string;
  added: number;
  removed: number;
  /** porcelain v2 的状态码：第一位是暂存区，第二位是工作区。 */
  indexStatus: string;
  worktreeStatus: string;
  untracked: boolean;
}

/**
 * 工作区的 git 快照。
 *
 * 三个布尔表达了四种状态，渲染侧要区分开：
 *   gitAvailable=false            -> 环境里没有可用的 git
 *   gitAvailable=true  isRepository=false -> 目录不在仓库里
 *   其余                          -> 正常
 */
export interface GitStatusSummary {
  gitAvailable: boolean;
  isRepository: boolean;
  /** detached HEAD 时为 null。 */
  branch: string | null;
  ahead: number;
  behind: number;
  dirty: boolean;
  files: GitChangedFile[];
  added: number;
  removed: number;
}

export interface GitApi {
  /** 读取指定工作区的 git 快照；路径不存在或无权限时按“非仓库”返回，不抛错。 */
  getGitStatus(workspaceRoot: string): Promise<GitStatusSummary>;
}
