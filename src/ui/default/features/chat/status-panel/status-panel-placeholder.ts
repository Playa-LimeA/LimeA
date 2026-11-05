/** 会话状态面板的共享展示类型。所有分区使用真实数据。 */

import type { GitErrorCode } from '../../../../../shared/contracts/git';

export interface StatusChangeSummary {
  added: number;
  removed: number;
  files: number;
}

/** 提交弹窗里一行文件。只留渲染需要的字段，不把整个 git 结构透出去。 */
export interface StatusGitFile {
  path: string;
  added: number;
  removed: number;
  /** porcelain v2 的两位状态码，展示时取第一个非 `.` 的字母。 */
  status: string;
  /** 已进入暂存区。 */
  staged: boolean;
  untracked: boolean;
}

export interface StatusGitInfo {
  branch: string;
  ahead: number;
  behind: number;
  /** 工作区是否有未提交改动，决定「提交或推送」的主操作。 */
  dirty: boolean;
  /** 没有改动时为 null，面板不渲染「更改」行。 */
  changes: StatusChangeSummary | null;
  /** 改动文件总数，提交弹窗里显示「N 个文件」。 */
  files: number;
  /** 提交弹窗的文件清单。 */
  changedFiles: StatusGitFile[];
  /** 读取失败（如工作区未登记）；面板只显示这一行原因，不显示其它行。 */
  error: GitErrorCode | null;
}

export type StatusTerminalTask = import('../../../../../shared/contracts/terminal').UserTerminal;

export interface StatusSubagent {
  id: string;
  name: string;
  detail: string;
  state:
    | import('../../../../../shared/contracts/subagents').AgentTask['status']
    | Exclude<import('../../../../../shared/contracts/subagents').AgentTask['phase'], undefined>;
}

export interface StatusTodo {
  id: string;
  label: string;
  state: 'done' | 'active' | 'pending';
}

export interface StatusBrowserPage {
  pageId: string;
  controlled: boolean;
  title: string;
  url: string;
}

export interface SessionStatusData {
  git: StatusGitInfo | null;
  terminals: StatusTerminalTask[];
  jobs: import('../../../../../shared/contracts/commands').CommandRecord[];
  subagents: StatusSubagent[];
  todos: StatusTodo[];
  browser: StatusBrowserPage | null;
}

export const placeholderSessionStatus: SessionStatusData = {
  git: null,
  terminals: [],
  jobs: [],
  subagents: [],
  todos: [],
  browser: null,
};
