/** 会话状态面板的共享展示类型。子代理、待办与 Git 已接真实数据，其余占位由调用方提供。 */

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

export interface StatusTerminalTask {
  id: string;
  command: string;
  elapsed: string;
}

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
  title: string;
  url: string;
}

export interface SessionStatusData {
  git: StatusGitInfo | null;
  terminals: StatusTerminalTask[];
  subagents: StatusSubagent[];
  todos: StatusTodo[];
  browser: StatusBrowserPage | null;
}

export const placeholderSessionStatus: SessionStatusData = {
  git: {
    branch: 'workbuddy/status-panel',
    ahead: 2,
    behind: 0,
    dirty: true,
    changes: { added: 128, removed: 34, files: 6 },
    files: 6,
    changedFiles: [
      {
        path: 'src/ui/chat/status-panel.tsx',
        added: 96,
        removed: 12,
        status: 'M.',
        staged: true,
        untracked: false,
      },
      {
        path: 'src/ui/chat/status-panel.css',
        added: 24,
        removed: 6,
        status: 'M.',
        staged: true,
        untracked: false,
      },
      {
        path: 'src/main/git/git-actions.ts',
        added: 8,
        removed: 16,
        status: '.M',
        staged: false,
        untracked: false,
      },
      { path: '.env', added: 3, removed: 0, status: '??', staged: false, untracked: true },
    ],
    error: null,
  },
  terminals: [
    { id: 'job-1', command: 'npm run dev', elapsed: '12分04秒' },
    { id: 'job-2', command: 'vite build --watch', elapsed: '3分18秒' },
  ],
  subagents: [],
  todos: [],
  browser: { title: 'LimeA 本地预览', url: 'localhost:5173' },
};
