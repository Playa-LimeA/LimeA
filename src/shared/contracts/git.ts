/** 单个改动文件的行数统计。未跟踪文件、二进制文件没有可用行数，记为 0。 */
export interface GitChangedFile {
  path: string;
  /**
   * 工作区相对 HEAD 的总增删行数（已暂存 + 未暂存）。
   *
   * 面板上「这份改动有多大」用它；但**提交实际会带走的**是 `stagedAdded`/`stagedRemoved`
   * 那一份——已进索引的文件不会再 add，未暂存的部分留在工作区。
   */
  added: number;
  removed: number;
  /** 索引里的增删行数；没进索引时为 0。 */
  stagedAdded: number;
  stagedRemoved: number;
  /** porcelain v2 的状态码：第一位是暂存区，第二位是工作区。 */
  indexStatus: string;
  worktreeStatus: string;
  untracked: boolean;
  /** 合并冲突未解决。这类文件不能被自动暂存，否则冲突标记会被提交进仓库。 */
  conflicted: boolean;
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
  /** 读取失败的原因（如工作区未登记）；正常时为 null。 */
  errorCode: GitErrorCode | null;
}

export interface GitCommitInput {
  workspaceRoot: string;
  sessionId?: string;
  /** 提交信息。渲染侧负责在留空时生成一条，主进程只接受非空值。 */
  message: string;
  /**
   * 是否把未暂存的改动一并加入本次提交。
   *
   * false 表示只提交索引里已有的内容，一个文件都不 add（`paths` 也就失去意义）。
   */
  includeUnstaged: boolean;
  /**
   * 是否把未跟踪文件一并提交，默认 false。
   *
   * 未跟踪文件里最容易混进 .env / 凭据 / 构建产物，而它们是否被 ignore
   * 取决于项目自己的配置；默认不提交，需要时显式打开。
   * 即使某个未跟踪文件出现在 `paths` 里，也要靠这个开关放行。
   */
  includeUntracked?: boolean;
  /**
   * 本次要提交的文件白名单。不给就按上面两个开关推导全部改动。
   *
   * 主进程只认当前快照里存在的路径，其余静默忽略：渲染侧不能靠这个字段
   * 把工作区里任意文件塞进提交。
   */
  paths?: string[];
}

export interface GitPushInput {
  workspaceRoot: string;
  sessionId?: string;
}

/** 应用自己产生的失败原因，渲染侧据此本地化；git 原生报错走 detail。 */
export type GitErrorCode =
  | 'git-unavailable'
  | 'not-a-repository'
  | 'unresolved-conflicts'
  | 'no-push-remote'
  | 'nothing-to-commit'
  | 'auth-failed'
  | 'command-failed'
  | 'command-timeout'
  | 'workspace-denied';

export interface GitActionResult {
  ok: boolean;
  /** 失败明细：git 原生 stderr，或列出冲突文件；成功时为 null。 */
  error: string | null;
  /** 失败分类；成功时为 null。 */
  errorCode: GitErrorCode | null;
  /** 动作执行后重新读取的快照，渲染侧直接拿来刷新，不必再请求一次。 */
  status: GitStatusSummary;
}

export interface GitBranchList {
  /** 本地分支名，按 git 的默认顺序（字典序）返回。 */
  branches: string[];
  current: string | null;
  errorCode: GitErrorCode | null;
}

export interface GitSwitchBranchInput {
  workspaceRoot: string;
  sessionId?: string;
  branch: string;
  /** true 表示新建并检出。 */
  create: boolean;
}

export interface GitGraphCommit {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  /** 提交时间的 Unix 秒。 */
  timestamp: number;
  parents: string[];
  /** 指向该提交的引用，已去掉 `HEAD -> ` 前缀与 `tag: ` 前缀。 */
  refs: string[];
}

export interface GitGraph {
  /** 按 git 的 date-order 从新到旧。 */
  commits: GitGraphCommit[];
  current: string | null;
  errorCode: GitErrorCode | null;
}

export interface GitApi {
  /** 读取指定工作区的 git 快照；路径不存在或无权限时按“非仓库”返回，不抛错。 */
  getGitStatus(workspaceRoot: string, sessionId?: string): Promise<GitStatusSummary>;
  commitChanges(input: GitCommitInput): Promise<GitActionResult>;
  pushChanges(input: GitPushInput): Promise<GitActionResult>;
  getGraph(workspaceRoot: string, sessionId?: string): Promise<GitGraph>;
  listBranches(workspaceRoot: string, sessionId?: string): Promise<GitBranchList>;
  switchBranch(input: GitSwitchBranchInput): Promise<GitActionResult>;
}
