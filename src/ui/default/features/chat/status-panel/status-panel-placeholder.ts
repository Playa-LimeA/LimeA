/**
 * 会话状态面板的占位数据。
 *
 * 面板目前只做 UI：所有数值、条目都来自这里，没有任何真实数据源，
 * 点按行、按钮也不会产生副作用。接入真实数据时删掉本文件，
 * 把 `SessionStatusData` 换成会话投影结果即可。
 *
 * 想验证“分区没有内容就整块不出现”，改这里就行：
 *   终端没有正在跑的任务 -> terminals: []
 *   当前不在 git 仓库里  -> git: null
 *   没有子智能体        -> subagents: []
 *   右侧没有打开页面    -> browser: null
 */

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
  /** 已进入暂存区的文件数，决定不勾选「包含未暂存的更改」时能否提交。 */
  stagedFiles: number;
  /** 已跟踪文件的改动数；未跟踪文件默认不进提交，计数用它。 */
  trackedFiles: number;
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
  state: 'running' | 'done';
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
    stagedFiles: 2,
    trackedFiles: 5,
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
  subagents: [
    {
      id: 'agent-1',
      name: '探索面板相关代码',
      detail: 'src/ui/default/features/chat',
      state: 'running',
    },
    {
      id: 'agent-2',
      name: '整理 i18n 文案',
      detail: 'src/shared/i18n/locales',
      state: 'done',
    },
  ],
  todos: [
    { id: 'todo-1', label: '梳理面板分区与占位数据', state: 'done' },
    { id: 'todo-2', label: '实现分区骨架与折叠交互', state: 'active' },
    { id: 'todo-3', label: '接入真实数据源', state: 'pending' },
  ],
  browser: { title: 'LimeA 本地预览', url: 'localhost:5173' },
};
