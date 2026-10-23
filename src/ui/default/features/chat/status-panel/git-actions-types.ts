import type {
  GitActionResult,
  GitBranchList,
  GitCommitInput,
  GitGraph,
  GitPushInput,
  GitStatusSummary,
  GitSwitchBranchInput,
} from '../../../../../shared/contracts/git';

/**
 * 面板里 git 动作的回调契约。
 *
 * 单独放在这里，避免「浮层组件 ↔ 弹窗组件」为了一个类型互相 import 成环。
 * `onStatus` 统一接收动作之后的最新快照，面板据此刷新，不再多发一次查询。
 */
export interface GitCommitActions {
  commit(input: GitCommitInput): Promise<GitActionResult>;
  push(input: GitPushInput): Promise<GitActionResult>;
  onStatus(status: GitStatusSummary): void;
}

export interface GitBranchActions {
  list(workspaceRoot: string): Promise<GitBranchList>;
  switch(input: GitSwitchBranchInput): Promise<GitActionResult>;
  onStatus(status: GitStatusSummary): void;
}

export interface GitGraphActions {
  graph(workspaceRoot: string): Promise<GitGraph>;
}
